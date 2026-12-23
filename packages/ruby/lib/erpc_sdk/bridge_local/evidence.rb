# frozen_string_literal: true

# Reads what a local build needs from the source chain, over the caller's RPC.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def rpc_endpoint(client, route)
      config = local_build_config(client)
      key, camel = if route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID
                     [:ethereum_rpc, "ethereumRpc"]
                   else
                     [:solana_rpc, "solanaRpc"]
                   end
      value = config_value(config, key.to_s, camel)
      fail_local(BridgeErrorCode::LOCAL_RPC_REQUIRED) if value == :__bridge_missing__ || value.nil?
      return value if value.is_a?(RpcEndpointConfig)
      local_invalid! unless value.is_a?(Hash)
      local_invalid! unless value.keys.all? { |item| item.is_a?(String) || item.is_a?(Symbol) }
      allowed = %w[http_url httpUrl headers]
      local_invalid! unless value.keys.all? { |item| allowed.include?(item.to_s) }
      http_url = config_value(value, "http_url", "httpUrl")
      local_invalid! if http_url == :__bridge_missing__
      headers = config_value(value, "headers")
      headers = {} if headers == :__bridge_missing__
      local_invalid! unless headers.is_a?(Hash)
      RpcEndpointConfig.new(http_url: http_url, headers: headers)
    rescue ConfigError, URI::InvalidURIError, ArgumentError, TypeError
      local_invalid!
    end

    def rpc_body(method, params)
      JSON.generate("jsonrpc" => "2.0", "id" => 1, "method" => method, "params" => params)
    end

    def rpc_request(client, endpoint, method, params, options)
      check_aborted(client, options)
      body = rpc_body(method, params)
      headers = endpoint.headers.each_with_object({}) { |(name, value), result| result[name.to_s] = value }
      headers["accept"] = "application/json"
      headers["content-type"] = "application/json"
      deadline = local_deadline(client.config.timeout)
      response = nil
      begin
        response = perform_local_adapter_request(
          client, options, deadline,
          method: :post,
          url: endpoint.http_url,
          headers: headers,
          body: body,
          timeout: local_remaining(deadline)
        )
        check_aborted(client, options)
        status = response_status(response)
        fail_local(BridgeErrorCode::SOURCE_RPC_TRANSPORT) unless status.is_a?(Integer) && status.between?(200, 299)
        fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE) if response_declared_size(response).to_i > MAX_RESPONSE_BYTES
        text = local_with_deadline(deadline) do
          read_local_response_body(response, client, options, deadline)
        end
        root = begin
          StrictJsonParser.new(text).parse
        rescue BridgeError
          fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE)
        end
        local_invalid! unless root.object_entries && root.value.is_a?(Hash)
        version = node_value(root, "jsonrpc")
        local_invalid! unless version == "2.0"
        local_invalid! if root.object_entries.key?("version")
        identifier = node_value(root, "id")
        local_invalid! unless identifier.is_a?(Integer) && identifier == 1
        local_invalid! if root.object_entries.key?("error") || !root.object_entries.key?("result")
        node_value(root, "result")
      rescue BridgeError
        dispose_local_response(response)
        raise
      rescue MayanBridgeBodyTooLarge
        dispose_local_response(response)
        fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE)
      rescue TimeoutError, Timeout::Error
        dispose_local_response(response)
        fail_local(BridgeErrorCode::TIMEOUT)
      rescue LocalValidationError, LocalResponseTooLarge, LocalResponseInvalidEncoding
        dispose_local_response(response)
        fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE)
      rescue StandardError
        dispose_local_response(response)
        check_aborted(client, options)
        fail_local(BridgeErrorCode::SOURCE_RPC_TRANSPORT)
      end
    end

    def parse_rpc_account(value)
      local_invalid! unless value.is_a?(Hash)
      data = value["data"]
      owner = value["owner"]
      local_invalid! unless value["executable"] == false && data.is_a?(Array) && data.length == 2 && data[0].is_a?(String) && data[1] == "base64" && owner.is_a?(String)
      [base64_decode(data[0], 16_384), canonical_solana_address(owner)]
    end

    def decode_lookup_table(address, data, owner, account_context_slot)
      local_invalid! unless owner == SOLANA_ADDRESS_LOOKUP_TABLE_OWNER && data.bytesize >= 56 && ((data.bytesize - 56) % 32).zero?
      local_invalid! unless data.byteslice(0, 4) == "\x01\x00\x00\x00".b
      local_invalid! unless data.byteslice(4, 8).unpack1("Q<") == UINT64_MAX
      last_extended_slot = data.byteslice(12, 8).unpack1("Q<")
      last_extended_start_index = data.getbyte(20)
      authority_option = data.getbyte(21)
      address_count = (data.bytesize - 56) / 32
      local_invalid! if authority_option > 1 || data.byteslice(54, 2) != "\0\0".b
      local_invalid! if authority_option.zero? && data.byteslice(22, 32) != "\0" * 32
      local_invalid! if address_count > MAX_LOOKUP_TABLE_ADDRESSES || last_extended_slot > account_context_slot || last_extended_start_index > address_count
      active_count = last_extended_slot == account_context_slot ? last_extended_start_index : address_count
      addresses = (56...(56 + active_count * 32)).step(32).map { |offset| base58_encode(data.byteslice(offset, 32)) }
      LookupTable.new(address: address, addresses: addresses, data: data)
    end

    def fetch_source_rpc(client, route, plan, options)
      begin
        endpoint = rpc_endpoint(client, route)
        if route.source_chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID
          chain_id = rpc_request(client, endpoint, "eth_chainId", [], options)
          local_invalid! unless chain_id.is_a?(String) && chain_id.downcase == "0x1"
          addresses = [MayanSwiftV2BridgeClient::ETHEREUM_FORWARDER, route.swift_contract]
          source_swap = plan.fetch("sourceSwap")
          addresses << source_swap["routerAddress"] if source_swap.is_a?(Hash) && source_swap["kind"] == "evm-router"
          code = addresses.map do |address|
            bytecode = rpc_request(client, endpoint, "eth_getCode", [address, "latest"], options)
            local_invalid! unless bytecode.is_a?(String) && HEX_BYTES.match?(bytecode) && bytecode != "0x"
            { "address" => normalize_evm_address(address), "keccak256" => "0x#{keccak_hex(hex_to_bytes(bytecode))}" }
          end
          return SourceRpcResult.new(evidence: { "kind" => "evm", "rpcChainId" => "0x1", "code" => code }, lookup_tables: [], recent_blockhash: nil)
        end

        genesis_hash = rpc_request(client, endpoint, "getGenesisHash", [], options)
        local_invalid! unless genesis_hash == SOLANA_MAINNET_GENESIS_HASH
        blockhash_result = rpc_request(client, endpoint, "getLatestBlockhash", [{ "commitment" => "confirmed" }], options)
        local_invalid! unless blockhash_result.is_a?(Hash)
        blockhash_context = blockhash_result["context"]
        blockhash_value = blockhash_result["value"]
        local_invalid! unless blockhash_context.is_a?(Hash) && blockhash_value.is_a?(Hash)
        blockhash_slot = blockhash_context["slot"]
        recent_blockhash = blockhash_value["blockhash"]
        last_valid = blockhash_value["lastValidBlockHeight"]
        local_invalid! unless blockhash_slot.is_a?(Integer) && blockhash_slot >= 0 && blockhash_slot <= MAX_SAFE_INTEGER &&
          recent_blockhash.is_a?(String) && last_valid.is_a?(Integer) && last_valid >= 0 && last_valid <= MAX_SAFE_INTEGER
        canonical_solana_address(recent_blockhash)
        source_swap = plan.fetch("sourceSwap")
        provider_alts = source_swap.is_a?(Hash) && source_swap["kind"] == "solana-jupiter-v6" ? source_swap.fetch("addressLookupTableAddresses") : []
        alt_addresses = [SOLANA_MAYAN_LOOKUP_TABLE, *provider_alts].each_with_object([]) { |address, out| out << address unless out.include?(address) }
        local_invalid! if alt_addresses.length > MAX_LOOKUP_TABLES
        accounts_result = rpc_request(client, endpoint, "getMultipleAccounts", [alt_addresses, { "encoding" => "base64", "commitment" => "confirmed", "minContextSlot" => blockhash_slot }], options)
        local_invalid! unless accounts_result.is_a?(Hash)
        account_context = accounts_result["context"]
        account_values = accounts_result["value"]
        local_invalid! unless account_context.is_a?(Hash) && account_values.is_a?(Array) && account_context["slot"].is_a?(Integer) &&
          account_context["slot"] >= blockhash_slot && account_context["slot"] <= MAX_SAFE_INTEGER && account_values.length == alt_addresses.length
        lookup_tables = alt_addresses.each_with_index.map do |address, index|
          data, owner = parse_rpc_account(account_values[index])
          decode_lookup_table(address, data, owner, account_context["slot"])
        end
        SourceRpcResult.new(
          evidence: {
            "kind" => "solana", "genesisHash" => genesis_hash,
            "blockhashContextSlot" => blockhash_slot.to_s, "accountContextSlot" => account_context["slot"].to_s,
            "recentBlockhash" => recent_blockhash, "lastValidBlockHeight" => last_valid.to_s,
            "lookupTables" => lookup_tables.map { |table| { "address" => table.address, "dataSha256" => sha256_hex(table.data) } }
          }, lookup_tables: lookup_tables, recent_blockhash: recent_blockhash
        )
      rescue BridgeError
        raise
      rescue LocalValidationError
        fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE)
      rescue StandardError
        fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE)
      end
    end
  end
end
