# frozen_string_literal: true

# Checks every instruction of a fetched Solana source swap.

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

    def validate_jupiter_instruction(instruction, route, quote, state_token_account, swapper_address, minimum_intermediate_amount, source_swap_raw)
      local_invalid! unless instruction["programId"] == SOLANA_JUPITER_V6 && instruction["accounts"].length.between?(8, MAX_SOLANA_SWAP_ACCOUNTS)
      data = encode_instruction_data(instruction["dataBase64"])
      local_invalid! unless data.byteslice(0, 8).unpack1("H*") == SOLANA_ROUTE_V2_DISCRIMINATOR
      quote_response = source_swap_raw["quoteResponse"]
      local_invalid! unless quote_response.is_a?(Hash)
      quote_response_raw = quote_response["raw"]
      local_invalid! unless quote_response_raw.is_a?(Hash)
      route_plan = quote_response_raw["routePlan"]
      local_invalid! unless route_plan.is_a?(Array) && route_plan.length == 1 && route_plan[0].is_a?(Hash)
      swap_info = route_plan[0]["swapInfo"]
      local_invalid! unless swap_info.is_a?(Hash)
      local_invalid! unless raw_address_equals(quote_response["inputMint"], route.source_token_address) && raw_address_equals(quote_response["outputMint"], route.source_usdc_address) &&
        raw_address_equals(quote_response_raw["inputMint"], route.source_token_address) && raw_address_equals(quote_response_raw["outputMint"], route.source_usdc_address) &&
        raw_address_equals(swap_info["inputMint"], route.source_token_address) && raw_address_equals(swap_info["outputMint"], route.source_usdc_address) &&
        swap_info["inAmount"].is_a?(String) && swap_info["outAmount"].is_a?(String) &&
        uint64(swap_info["inAmount"], positive: true) == uint64(quote.fetch("amountIn"), positive: true) &&
        uint64(swap_info["outAmount"], positive: true) >= uint64(minimum_intermediate_amount, positive: true)
      label = swap_info["label"]
      expected_tail, expected_count, _expected_dex, expected_pool = case label
                                                                    when "Whirlpool"
                                                                      [SOLANA_ROUTE_V2_WHIRLPOOL_TAIL, 22, SOLANA_WHIRLPOOL_PROGRAM, SOLANA_WHIRLPOOL_POOL]
                                                                    when "Raydium CLMM"
                                                                      [SOLANA_ROUTE_V2_RAYDIUM_TAIL, 25, SOLANA_RAYDIUM_CLMM_PROGRAM, SOLANA_RAYDIUM_CLMM_POOL]
                                                                    else
                                                                      local_invalid!
                                                                    end
      local_invalid! unless data.bytesize == 28 + expected_tail.length / 2 && data.byteslice(28..).unpack1("H*") == expected_tail && instruction["accounts"].length == expected_count
      trader_eurc = associated_token_address(swapper_address, route.source_token_address, false)
      trader_usdc = associated_token_address(swapper_address, route.source_usdc_address, false)
      expected_accounts = if label == "Whirlpool"
                           [
                             [swapper_address, true, false], [trader_eurc, false, true], [trader_usdc, false, true],
                             [route.source_token_address, false, false], [route.source_usdc_address, false, false],
                             [SOLANA_TOKEN_PROGRAM, false, false], [SOLANA_TOKEN_PROGRAM, false, false],
                             [state_token_account, false, true], [SOLANA_ANCHOR_EVENT_AUTHORITY, false, false],
                             [SOLANA_JUPITER_V6, false, false], [SOLANA_WHIRLPOOL_PROGRAM, false, false],
                             [SOLANA_TOKEN_PROGRAM, false, false], [swapper_address, false, false],
                             [SOLANA_WHIRLPOOL_POOL, false, true], [trader_usdc, false, true],
                             [SOLANA_WHIRLPOOL_TICK_ARRAY_0, false, true], [trader_eurc, false, true],
                             [SOLANA_WHIRLPOOL_TICK_ARRAY_1, false, true], [SOLANA_WHIRLPOOL_TICK_ARRAY_2, false, true],
                             [SOLANA_WHIRLPOOL_ORACLE, false, true], [SOLANA_WHIRLPOOL_REWARD_VAULT, false, true],
                             [SOLANA_WHIRLPOOL_REMAINING, false, false]
                           ]
                         else
                           [
                             [swapper_address, true, false], [trader_eurc, false, true], [trader_usdc, false, true],
                             [route.source_token_address, false, false], [route.source_usdc_address, false, false],
                             [SOLANA_TOKEN_PROGRAM, false, false], [SOLANA_TOKEN_PROGRAM, false, false],
                             [state_token_account, false, true], [SOLANA_ANCHOR_EVENT_AUTHORITY, false, false],
                             [SOLANA_JUPITER_V6, false, false], [SOLANA_RAYDIUM_CLMM_PROGRAM, false, false],
                             [swapper_address, false, false], [SOLANA_RAYDIUM_CONFIG, false, false],
                             [SOLANA_RAYDIUM_CLMM_POOL, false, true], [trader_eurc, false, true], [trader_usdc, false, true],
                             [SOLANA_RAYDIUM_OBSERVATION, false, true], [SOLANA_RAYDIUM_TICK_ARRAY_0, false, true],
                             [SOLANA_RAYDIUM_TICK_ARRAY_1, false, true], [SOLANA_TOKEN_PROGRAM, false, false],
                             [SOLANA_RAYDIUM_TICK_ARRAY_2, false, true], [SOLANA_RAYDIUM_TICK_ARRAY_3, false, true],
                             [SOLANA_RAYDIUM_ORACLE, false, true], [SOLANA_RAYDIUM_REMAINING, false, true],
                             [SOLANA_JUPITER_V6, false, false]
                           ]
                         end
      local_invalid! unless expected_accounts.length == instruction["accounts"].length
      expected_accounts.each_with_index do |(pubkey, signer, writable), index|
        assert_account(account_at(instruction, index), pubkey, signer, writable)
      end
      local_invalid! unless swap_info["ammKey"] == expected_pool
      input_amount = data.byteslice(8, 8).unpack1("Q<")
      quoted_output = data.byteslice(16, 8).unpack1("Q<")
      slippage_bps = data.byteslice(24, 2).unpack1("v")
      platform_bps = data.byteslice(26, 2).unpack1("v")
      local_invalid! unless input_amount == uint64(quote.fetch("amountIn"), positive: true) && quoted_output >= uint64(minimum_intermediate_amount, positive: true) && platform_bps.zero? && slippage_bps <= 10_000
    end
  end
end
