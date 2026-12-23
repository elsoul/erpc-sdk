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
      local_invalid! unless value.each_char.all? { |char| BASE58_INDEX.key?(char) }
      number = 0
      value.each_char { |char| number = number * 58 + BASE58_INDEX.fetch(char) }
      raw = if number.zero?
              "".b
            else
              hex = number.to_s(16)
              hex = "0#{hex}" if hex.length.odd?
              [hex].pack("H*")
            end
      leading = value[/\A1*/].to_s.length
      ("\0".b * leading) + raw
    rescue ArgumentError
      local_invalid!
    end

    def base58_encode(bytes)
      local_invalid! unless bytes.is_a?(String)
      number = bytes.empty? ? 0 : bytes.unpack1("H*").to_i(16)
      result = +""
      while number.positive?
        number, remainder = number.divmod(58)
        result << BASE58_ALPHABET[remainder]
      end
      leading = bytes.bytes.take_while(&:zero?).length
      ("1" * leading) + result.reverse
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

    def is_on_curve_zip215(bytes)
      return false unless bytes.is_a?(String) && bytes.bytesize == 32
      # Use the integer representation, which is deterministic and bounded.
      encoded = bytes.bytes.each_with_index.sum { |byte, index| byte << (index * 8) }
      sign = encoded >> 255
      y = (encoded & ((1 << 255) - 1)) % ED25519_P
      y_squared = (y * y) % ED25519_P
      numerator = (y_squared - 1) % ED25519_P
      denominator = (ED25519_D * y_squared + 1) % ED25519_P
      return false if denominator.zero?
      x_squared = numerator * denominator.pow(ED25519_P - 2, ED25519_P) % ED25519_P
      x = x_squared.pow((ED25519_P + 3) / 8, ED25519_P)
      if (x * x - x_squared) % ED25519_P != 0
        x = x * ED25519_SQRT_M1 % ED25519_P
      end
      return false if (x * x - x_squared) % ED25519_P != 0
      x = ED25519_P - x if !x.zero? && (x & 1) != sign
      true
    rescue StandardError
      false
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
