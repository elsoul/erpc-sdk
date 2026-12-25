# frozen_string_literal: true

# Builds the Solana instructions of an order, and compiles the v0 message.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def wrap_in_cpi_proxy(instruction)
      {
        "programId" => SOLANA_CPI_PROXY_PROGRAM,
        "accounts" => [{ "pubkey" => instruction["programId"], "isSigner" => false, "isWritable" => false }, *instruction["accounts"]],
        "dataBase64" => instruction["dataBase64"]
      }
    end

    def make_ata_instruction(swapper_address, owner, mint, allow_owner_off_curve)
      {
        "programId" => SOLANA_ASSOCIATED_TOKEN_PROGRAM,
        "accounts" => [
          { "pubkey" => swapper_address, "isSigner" => true, "isWritable" => true },
          { "pubkey" => associated_token_address(owner, mint, allow_owner_off_curve), "isSigner" => false, "isWritable" => true },
          { "pubkey" => owner, "isSigner" => false, "isWritable" => false },
          { "pubkey" => mint, "isSigner" => false, "isWritable" => false },
          { "pubkey" => SOLANA_SYSTEM_PROGRAM, "isSigner" => false, "isWritable" => false },
          { "pubkey" => SOLANA_TOKEN_PROGRAM, "isSigner" => false, "isWritable" => false },
          { "pubkey" => SOLANA_SYSVAR_RENT, "isSigner" => false, "isWritable" => false }
        ],
        "dataBase64" => "AQ=="
      }
    end

    def make_spl_transfer_instruction(source, destination, owner, amount)
      data = [3].pack("C") + write_uint64_le(amount)
      {
        "programId" => SOLANA_TOKEN_PROGRAM,
        "accounts" => [
          { "pubkey" => source, "isSigner" => false, "isWritable" => true },
          { "pubkey" => destination, "isSigner" => false, "isWritable" => true },
          { "pubkey" => owner, "isSigner" => true, "isWritable" => false }
        ],
        "dataBase64" => Base64.strict_encode64(data)
      }
    end

    def make_compute_unit_price_instruction(micro_lamports)
      data = [3].pack("C") + write_uint64_le(micro_lamports)
      { "programId" => SOLANA_COMPUTE_BUDGET_PROGRAM, "accounts" => [], "dataBase64" => Base64.strict_encode64(data) }
    end

    def make_swift_init_instruction(quote, route, swapper_address, destination_address, state_address, state_token_account, minimum_intermediate_amount, cancel_fee, refund_fee, submit_fee, mode, order_nonce)
      relayer_account = associated_token_address(swapper_address, route.source_usdc_address, false)
      data = "\0".b * 198
      data[0, 8] = hex_to_bytes("0x#{SOLANA_INIT_ORDER_DISCRIMINATOR}")
      data[8, 8] = write_uint64_le(uint64(minimum_intermediate_amount, positive: true))
      data.setbyte(16, 0)
      data[17, 8] = write_uint64_le(submit_fee)
      data[25, 32] = native_address_bytes(destination_address, route.destination_chain_id)
      data[57, 2] = write_uint16_le(route.destination_wormhole_chain_id)
      data[59, 32] = native_address_bytes(route.destination_token_address, route.destination_chain_id)
      data[91, 8] = write_uint64_le(uint64(quote.fetch("minimumAmountOut"), positive: true))
      data[99, 8] = write_uint64_le(0)
      data[107, 8] = write_uint64_le(cancel_fee)
      data[115, 8] = write_uint64_le(refund_fee)
      data[123, 8] = write_uint64_le(uint64(quote.fetch("deadline"), positive: true))
      data[131, 32] = zero32
      data.setbyte(163, 0)
      data.setbyte(164, 0)
      data.setbyte(165, mode)
      data[166, 32] = swift_random(quote.fetch("quoteId"), order_nonce)
      {
        "programId" => SOLANA_SWIFT_PROGRAM,
        "accounts" => [
          { "pubkey" => swapper_address, "isSigner" => false, "isWritable" => false },
          { "pubkey" => swapper_address, "isSigner" => true, "isWritable" => true },
          { "pubkey" => state_address, "isSigner" => false, "isWritable" => true },
          { "pubkey" => state_token_account, "isSigner" => false, "isWritable" => true },
          { "pubkey" => relayer_account, "isSigner" => false, "isWritable" => true },
          { "pubkey" => SOLANA_SWIFT_PROGRAM, "isSigner" => false, "isWritable" => false },
          { "pubkey" => route.source_usdc_address, "isSigner" => false, "isWritable" => false },
          { "pubkey" => SOLANA_FEE_MANAGER_PROGRAM, "isSigner" => false, "isWritable" => false },
          { "pubkey" => SOLANA_TOKEN_PROGRAM, "isSigner" => false, "isWritable" => false },
          { "pubkey" => SOLANA_SYSTEM_PROGRAM, "isSigner" => false, "isWritable" => false }
        ],
        "dataBase64" => Base64.strict_encode64(data)
      }
    end

    def encode_shortvec(value)
      local_invalid! unless value.is_a?(Integer) && value >= 0 && value <= 0xffff
      output = +"".b
      current = value
      loop do
        element = current & 0x7f
        current >>= 7
        element |= 0x80 if current.positive?
        output << element
        return output.b if current.zero?
      end
    end

    def compile_solana_v0(payer, recent_blockhash, instructions, lookup_tables)
      key_meta = {}
      get_or_insert = lambda do |address|
        key_meta[address] ||= KeyMeta.new(signer: false, writable: false, invoked: false)
      end
      payer_meta = get_or_insert.call(payer)
      payer_meta.signer = true
      payer_meta.writable = true
      instructions.each do |instruction|
        get_or_insert.call(instruction["programId"]).invoked = true
        instruction["accounts"].each do |account|
          meta = get_or_insert.call(account["pubkey"])
          meta.signer ||= account["isSigner"]
          meta.writable ||= account["isWritable"]
        end
      end

      lookup_table_lookups = []
      writable_lookup_keys = []
      readonly_lookup_keys = []
      lookup_tables.each do |table|
        writable_indexes = []
        readonly_indexes = []
        key_meta.to_a.each do |address, meta|
          next if meta.signer || meta.invoked || !meta.writable
          index = table.addresses.index(address)
          next if index.nil?
          local_invalid! if index > 255
          writable_indexes << index
          writable_lookup_keys << address
          key_meta.delete(address)
        end
        key_meta.to_a.each do |address, meta|
          next if meta.signer || meta.invoked || meta.writable
          index = table.addresses.index(address)
          next if index.nil?
          local_invalid! if index > 255
          readonly_indexes << index
          readonly_lookup_keys << address
          key_meta.delete(address)
        end
        lookup_table_lookups << [table.address, writable_indexes, readonly_indexes] if !writable_indexes.empty? || !readonly_indexes.empty?
      end
      local_invalid! if key_meta.length > 256 || lookup_table_lookups.length > MAX_LOOKUP_TABLES
      entries = key_meta.to_a
      writable_signers = entries.select { |_, meta| meta.signer && meta.writable }
      readonly_signers = entries.select { |_, meta| meta.signer && !meta.writable }
      writable_non_signers = entries.select { |_, meta| !meta.signer && meta.writable }
      readonly_non_signers = entries.select { |_, meta| !meta.signer && !meta.writable }
      local_invalid! if writable_signers.empty? || writable_signers.first.first != payer
      static_keys = [writable_signers, readonly_signers, writable_non_signers, readonly_non_signers].flat_map { |group| group.map(&:first) }
      all_keys = static_keys + writable_lookup_keys + readonly_lookup_keys
      local_invalid! if all_keys.length > 256
      key_indexes = all_keys.each_with_index.to_h
      compiled = instructions.map do |instruction|
        program_index = key_indexes[instruction["programId"]]
        local_invalid! if program_index.nil?
        account_indexes = instruction["accounts"].map do |account|
          index = key_indexes[account["pubkey"]]
          local_invalid! if index.nil?
          index
        end
        [program_index, account_indexes, encode_instruction_data(instruction["dataBase64"])]
      end
      compiled_bytes = encode_shortvec(compiled.length) + compiled.map do |program_index, account_indexes, data|
        [program_index].pack("C") + encode_shortvec(account_indexes.length) + account_indexes.pack("C*") + encode_shortvec(data.bytesize) + data
      end.join.b
      lookup_bytes = encode_shortvec(lookup_table_lookups.length) + lookup_table_lookups.map do |address, writable_indexes, readonly_indexes|
        base58_decode(address) + encode_shortvec(writable_indexes.length) + writable_indexes.pack("C*") + encode_shortvec(readonly_indexes.length) + readonly_indexes.pack("C*")
      end.join.b
      header = [writable_signers.length + readonly_signers.length, readonly_signers.length, readonly_non_signers.length].pack("C3")
      message = "\x80".b + header + encode_shortvec(static_keys.length) + static_keys.map { |address| base58_decode(address) }.join.b + base58_decode(canonical_solana_address(recent_blockhash)) + compiled_bytes + lookup_bytes
      required_signatures = writable_signers.length + readonly_signers.length
      transaction = encode_shortvec(required_signatures) + ("\0".b * (required_signatures * 64)) + message
      refuse!("transaction-too-large") if transaction.bytesize > MAX_SOLANA_TRANSACTION_BYTES
      Base64.strict_encode64(transaction)
    end

    def build_solana_instructions(quote, route, plan, swapper_address, destination_address, minimum_intermediate_amount, cancel_fee, refund_fee, submit_fee, mode, order_nonce, suggested_priority_fee, wallet = nil)
      order_hash = hash_order(quote, route, swapper_address, destination_address, order_nonce, cancel_fee, refund_fee, mode)
      state_address = find_program_address(["STATE_SOURCE".b, hex_to_bytes(order_hash), write_uint16_le(2)], SOLANA_SWIFT_PROGRAM).first
      state_token = associated_token_address(state_address, route.source_usdc_address, true)
      init = make_swift_init_instruction(quote, route, swapper_address, destination_address, state_address, state_token, minimum_intermediate_amount, cancel_fee, refund_fee, submit_fee, mode, order_nonce)
      if route.is_usdc
        instructions = []
        instructions << make_compute_unit_price_instruction(suggested_priority_fee) if suggested_priority_fee && suggested_priority_fee.positive?
        instructions << wrap_in_cpi_proxy(make_ata_instruction(swapper_address, state_address, route.source_usdc_address, true))
        instructions << wrap_in_cpi_proxy(make_spl_transfer_instruction(associated_token_address(swapper_address, route.source_usdc_address, false), state_token, swapper_address, uint64(quote.fetch("amountIn"), positive: true)))
        instructions << wrap_in_cpi_proxy(init)
        return instructions
      end
      source_swap = plan.fetch("sourceSwap")
      local_invalid! unless source_swap.is_a?(Hash) && source_swap["kind"] == "solana-jupiter-v6"
      provider_instructions = source_swap.fetch("instructions")
      local_invalid! unless provider_instructions.is_a?(Array)
      compute_count = provider_instructions.take_while { |instruction| instruction["programId"] == SOLANA_COMPUTE_BUDGET_PROGRAM }.length
      compute = provider_instructions.first(compute_count)
      remainder = provider_instructions.drop(compute_count)
      swap_indexes = remainder.each_index.select { |index| remainder[index]["programId"] == MayanSwiftV2BridgeClient::SOLANA_JUPITER_V6 }
      local_invalid! if swap_indexes.empty? || swap_indexes.first < 1
      swap_index = swap_indexes.first
      setup = remainder.first(swap_index)
      swap = remainder[swap_index]
      local_invalid! unless remainder[(swap_index + 1)..].to_a.empty? && wallet
      checks = make_wallet_checks(route, swapper_address, wallet, uint64(quote.fetch("amountIn"), positive: true))
      compute + setup.map { |instruction| wrap_in_cpi_proxy(instruction) } + [swap, wrap_in_cpi_proxy(init), *checks]
    end
  end
end
