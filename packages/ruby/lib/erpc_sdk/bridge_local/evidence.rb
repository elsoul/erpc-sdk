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
      headers = RequestHeaders.merge(
        endpoint.headers, "accept" => "application/json", "content-type" => "application/json"
      )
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
        identifier = node_value(root, "id")
        local_invalid! unless identifier.is_a?(Integer) && identifier == 1
        local_invalid! unless root.object_entries["error"]&.value.nil? && root.object_entries.key?("result")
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

    # The slot that the values of `getMultipleAccounts` are from, and one value for each address.
    def account_values(result, addresses, minimum_slot)
      local_invalid! unless result.is_a?(Hash)
      context, values = result.values_at("context", "value")
      local_invalid! unless context.is_a?(Hash) && context["slot"].is_a?(Integer) &&
        context["slot"].between?(minimum_slot, MAX_SAFE_INTEGER) && values.is_a?(Array) && values.length == addresses.length
      [context["slot"], values]
    end

    # Reads the accounts of a swap: what the wallet holds before it, and the price if it is asked for.
    def fetch_wallet_and_price(client, endpoint, route, plan, amount_in, with_price, minimum_slot, options)
      wallet = plan.fetch("swapperAddress")
      addresses = swap_read_addresses(route, wallet, plan.fetch("sourceSwap").fetch("instructions").last)
      result = rpc_request(client, endpoint, "getMultipleAccounts", [addresses, {
        "encoding" => "base64", "commitment" => "confirmed",
        "dataSlice" => { "offset" => 0, "length" => SOLANA_ACCOUNT_READ_BYTES }, "minContextSlot" => minimum_slot
      }], options)
      _slot, values = account_values(result, addresses, minimum_slot)
      accounts = addresses.zip(values.map { |value| read_account_start(value) }).to_h
      before = read_wallet(route, wallet, amount_in, accounts)
      [before, with_price ? read_pyth_price(accounts, now_seconds(client)) : nil]
    end

    # When the build starts with a swap, `amount_in` asks for what the wallet holds on Solana, and
    # `with_price` for the US dollars for one EURC.
    def fetch_source_rpc(client, route, plan, options, amount_in = nil, with_price = false)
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
          if with_price && !route.is_usdc
            answer = rpc_request(client, endpoint, "eth_call", [{ "to" => ETHEREUM_EURO_PRICE_FEED, "data" => "0xfeaf968c" }, "latest"], options)
            price = read_chainlink_price(answer, now_seconds(client))
          end
          return SourceRpcResult.new(evidence: { "kind" => "evm", "rpcChainId" => "0x1", "code" => code }, lookup_tables: [], price: price)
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
        account_slot, table_accounts = account_values(accounts_result, alt_addresses, blockhash_slot)
        lookup_tables = alt_addresses.each_with_index.map do |address, index|
          data, owner = parse_rpc_account(table_accounts[index])
          decode_lookup_table(address, data, owner, account_slot)
        end
        wallet, price = fetch_wallet_and_price(client, endpoint, route, plan, amount_in, with_price, blockhash_slot, options) unless route.is_usdc || amount_in.nil?
        SourceRpcResult.new(
          evidence: {
            "kind" => "solana", "genesisHash" => genesis_hash,
            "blockhashContextSlot" => blockhash_slot.to_s, "accountContextSlot" => account_slot.to_s,
            "recentBlockhash" => recent_blockhash, "lastValidBlockHeight" => last_valid.to_s,
            "lookupTables" => lookup_tables.map { |table| { "address" => table.address, "dataSha256" => sha256_hex(table.data) } }
          }, lookup_tables: lookup_tables, recent_blockhash: recent_blockhash, price: price, wallet: wallet
        )
      rescue BridgeError
        raise
      rescue Refusal => error
        fail_step(error, BridgeErrorCode::LOCAL_BUILD_INVALID)
      rescue StandardError
        fail_local(BridgeErrorCode::SOURCE_RPC_INVALID_RESPONSE)
      end
    end

    private_class_method :account_values, :fetch_wallet_and_price
  end
end
