# frozen_string_literal: true

# EVM and Solana addresses, 64-bit amounts, and Solana derived addresses.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def normalize_evm_address(value)
      local_invalid! unless value.is_a?(String) && EVM_ADDRESS.match?(value)
      local_invalid! if value.downcase == "0x#{'0' * 40}"
      value.downcase
    end

    def base58_decode(value)
      local_invalid! unless value.is_a?(String) && !value.empty?
      local_invalid! unless Base58.text?(value)
      Base58.decode(value)
    rescue ArgumentError
      local_invalid!
    end

    def base58_encode(bytes)
      local_invalid! unless bytes.is_a?(String)
      Base58.encode(bytes)
    end

    def canonical_solana_address(value)
      local_invalid! unless value.is_a?(String)
      bytes = base58_decode(value)
      local_invalid! unless bytes.bytesize == 32 && base58_encode(bytes) == value
      value
    end

    def uint64(value, positive: false)
      local_invalid! unless value.is_a?(String) && value.length <= 20 && UINT64.match?(value)
      parsed = Integer(value, 10)
      local_invalid! if parsed > UINT64_MAX || (positive && parsed.zero?)
      parsed
    rescue ArgumentError
      local_invalid!
    end

    def native_address_bytes(value, chain_id)
      return word_address(value) if chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID

      canonical_solana_address(value)
      base58_decode(value)
    end

    ED25519_P = (1 << 255) - 19
    ED25519_D = (-121665 * 121666.pow(ED25519_P - 2, ED25519_P)) % ED25519_P
    ED25519_SQRT_M1 = 2.pow((ED25519_P - 1) / 4, ED25519_P)

    # The sign of x is not looked at: with every y that has an x, both signs are taken.
    def is_on_curve_zip215(bytes)
      return false unless bytes.is_a?(String) && bytes.bytesize == 32
      y = bytes.b.reverse.unpack1("H*").to_i(16) & ((1 << 255) - 1)
      y_squared = (y * y) % ED25519_P
      numerator = y_squared - 1
      denominator = ED25519_D * y_squared + 1
      # x * x = numerator / denominator has an answer when the product of the two is
      # a square, and the power is -1 for every number that is not (Euler).
      (numerator * denominator).pow((ED25519_P - 1) / 2, ED25519_P) != ED25519_P - 1
    end

    def find_program_address(seeds, program_id)
      local_invalid! unless seeds.is_a?(Array) && seeds.length <= 16 && seeds.all? { |seed| seed.is_a?(String) && seed.bytesize <= 32 }
      program = base58_decode(program_id)
      local_invalid! unless program.bytesize == 32
      suffix = "ProgramDerivedAddress".b
      255.downto(0) do |bump|
        candidate = Digest::SHA256.digest(concat(*seeds, [bump].pack("C"), program, suffix))
        return [base58_encode(candidate), bump] unless is_on_curve_zip215(candidate)
      end
      local_invalid!
    end

    def associated_token_address(owner, mint, allow_owner_off_curve)
      owner_bytes = base58_decode(owner)
      mint_bytes = base58_decode(mint)
      local_invalid! unless owner_bytes.bytesize == 32 && mint_bytes.bytesize == 32
      local_invalid! if !allow_owner_off_curve && !is_on_curve_zip215(owner_bytes)
      find_program_address([owner_bytes, base58_decode(SOLANA_TOKEN_PROGRAM), mint_bytes], SOLANA_ASSOCIATED_TOKEN_PROGRAM).first
    end

    def normalize_local_address(value, chain_id)
      chain_id == MayanSwiftV2BridgeClient::ETHEREUM_CHAIN_ID ? normalize_evm_address(value) : canonical_solana_address(value)
    end
  end
end
