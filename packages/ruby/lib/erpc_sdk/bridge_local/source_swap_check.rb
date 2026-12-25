# frozen_string_literal: true

# Checks the Solana instructions of a fetched source swap.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def instruction_from_raw(value)
      local_invalid! unless value.is_a?(Hash) && value.keys.sort == %w[accounts data programId]
      program_id = canonical_solana_address(value["programId"])
      raw_accounts = value["accounts"]
      local_invalid! unless raw_accounts.is_a?(Array) && raw_accounts.length <= MAX_SOLANA_SWAP_ACCOUNTS
      accounts = raw_accounts.map do |raw_account|
        local_invalid! unless raw_account.is_a?(Hash) && raw_account.keys.sort == %w[isSigner isWritable pubkey]
        local_invalid! unless raw_account["isSigner"] == true || raw_account["isSigner"] == false
        local_invalid! unless raw_account["isWritable"] == true || raw_account["isWritable"] == false
        { "pubkey" => canonical_solana_address(raw_account["pubkey"]), "isSigner" => raw_account["isSigner"], "isWritable" => raw_account["isWritable"] }
      end
      data = value["data"]
      base64_decode(data)
      { "programId" => program_id, "accounts" => accounts, "dataBase64" => data }
    end

    def encode_instruction_data(value)
      base64_decode(value)
    end

    def account_at(instruction, index)
      value = instruction.fetch("accounts")[index]
      local_invalid! unless value
      value
    end

    def assert_account(account, pubkey, signer, writable)
      local_invalid! unless account["pubkey"] == pubkey && account["isSigner"] == signer && account["isWritable"] == writable
    end

    def validate_compute_instructions(instructions)
      local_invalid! unless instructions.length <= 2
      tags = []
      instructions.each do |instruction|
        local_invalid! unless instruction["programId"] == SOLANA_COMPUTE_BUDGET_PROGRAM && instruction["accounts"].empty?
        data = encode_instruction_data(instruction["dataBase64"])
        tag = data.getbyte(0)
        local_invalid! unless [2, 3].include?(tag) && !tags.include?(tag)
        tags << tag
        if tag == 2
          local_invalid! unless data.bytesize == 5 && data.byteslice(1, 4).unpack1("V") <= 1_400_000
        else
          local_invalid! unless data.bytesize == 9 && data.byteslice(1, 8).unpack1("Q<") <= 100_000
        end
      end
    end

    def validate_ata_setup(instructions, swapper_address, state_address, source_usdc_address)
      local_invalid! unless !instructions.empty? && instructions.length <= 2
      owners = []
      instructions.each do |instruction|
        local_invalid! unless instruction["programId"] == SOLANA_ASSOCIATED_TOKEN_PROGRAM && instruction["accounts"].length == 6
        assert_account(account_at(instruction, 0), swapper_address, true, true)
        owner = account_at(instruction, 2)["pubkey"]
        local_invalid! unless [swapper_address, state_address].include?(owner) && !owners.include?(owner)
        owners << owner
        assert_account(account_at(instruction, 2), owner, false, false)
        expected_ata = associated_token_address(owner, source_usdc_address, owner == state_address)
        assert_account(account_at(instruction, 1), expected_ata, false, true)
        assert_account(account_at(instruction, 3), source_usdc_address, false, false)
        assert_account(account_at(instruction, 4), SOLANA_SYSTEM_PROGRAM, false, false)
        assert_account(account_at(instruction, 5), SOLANA_TOKEN_PROGRAM, false, false)
        local_invalid! unless ["", "AQ=="].include?(instruction["dataBase64"])
      end
      local_invalid! unless owners.include?(state_address)
    end

    # Checks what an order depends on: who signs, how much EURC goes from which account, and where
    # the USDC arrives. The pools between them are the provider's choice. The order's own minimum
    # and the comparisons at the end of the transaction bound what a route can do.
    # `source_swap_raw` is not used.
    def validate_jupiter_instruction(instruction, route, quote, state_token_account, swapper_address, minimum_intermediate_amount, source_swap_raw = nil)
      local_invalid! unless instruction["programId"] == SOLANA_JUPITER_V6
      head = [
        [swapper_address, true, false],
        [associated_token_address(swapper_address, route.source_token_address, false), false, true],
        [associated_token_address(swapper_address, route.source_usdc_address, false), false, true],
        [route.source_token_address, false, false],
        [route.source_usdc_address, false, false],
        [SOLANA_TOKEN_PROGRAM, false, false],
        [SOLANA_TOKEN_PROGRAM, false, false],
        [state_token_account, false, true],
        [SOLANA_ANCHOR_EVENT_AUTHORITY, false, false],
        [SOLANA_JUPITER_V6, false, false]
      ]
      head.each_with_index do |(pubkey, signer, writable), index|
        assert_account(account_at(instruction, index), pubkey, signer, writable)
      end
      local_invalid! if instruction["accounts"].drop(head.length).any? { |account| account["isSigner"] }
      data = encode_instruction_data(instruction["dataBase64"])
      local_invalid! unless data.bytesize >= 34
      # Two fees, of two bytes each: of the platform, and on a better price than the quoted one.
      discriminator, input_amount, quoted_output, slippage_bps, route_fees = data.unpack("H16 Q< Q< v V")
      local_invalid! unless discriminator == SOLANA_ROUTE_V2_DISCRIMINATOR &&
        input_amount == uint64(quote.fetch("amountIn"), positive: true) &&
        quoted_output >= uint64(minimum_intermediate_amount, positive: true) &&
        slippage_bps <= 10_000 && route_fees.zero?
    end
  end
end
