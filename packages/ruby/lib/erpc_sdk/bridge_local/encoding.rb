# frozen_string_literal: true

# Bytes, hashes, JSON and ABI words.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def local_invalid!
      raise LocalValidationError
    end

    def fail_local(code, status = nil)
      raise BridgeError.new(code, status), cause: nil
    end

    def concat(*parts)
      parts.join.b
    end

    def sha256_hex(value)
      Digest::SHA256.hexdigest(value.is_a?(String) ? value.b : value)
    end

    def keccak_hex(value)
      Digest::Keccak.hexdigest(value.b, 256)
    end

    def stable_json(value)
      case value
      when Hash
        entries = value.map { |key, child| [key.to_s, child] }.sort_by(&:first)
        "{" + entries.map { |key, child| "#{JSON.generate(key)}:#{stable_json(child)}" }.join(",") + "}"
      when Array
        "[#{value.map { |child| stable_json(child) }.join(",")}]"
      when String
        JSON.generate(value)
      when Integer, Float, TrueClass, FalseClass, NilClass
        JSON.generate(value, allow_nan: false)
      else
        local_invalid!
      end
    rescue JSON::GeneratorError, TypeError
      local_invalid!
    end

    def deep_dup(value)
      case value
      when Hash
        value.each_with_object({}) { |(key, child), copy| copy[deep_dup(key)] = deep_dup(child) }
      when Array
        value.map { |child| deep_dup(child) }
      when String
        value.dup
      else
        value
      end
    end

    def deep_freeze(value)
      case value
      when Hash
        value.each { |key, child| deep_freeze(key); deep_freeze(child) }
      when Array
        value.each { |child| deep_freeze(child) }
      end
      value.freeze
    end

    def hex_to_bytes(value)
      local_invalid! unless value.is_a?(String)
      source = value.start_with?("0x") ? value[2..] : value
      local_invalid! unless source.length.even? && source.match?(/\A[0-9a-fA-F]*\z/)
      [source].pack("H*")
    rescue ArgumentError
      local_invalid!
    end

    def word_uint(value)
      local_invalid! unless value.is_a?(Integer) && value >= 0 && value < (1 << 256)
      [value].pack("H*") if false
      hex = value.to_s(16).rjust(64, "0")
      [hex].pack("H*")
    end

    def word_address(value)
      "\0".b * 12 + hex_to_bytes(normalize_evm_address(value))
    end

    def word_bytes32(value)
      local_invalid! unless value.is_a?(String) && value.bytesize == 32
      value.b
    end

    def pad32(value)
      value.b + ("\0".b * ((-value.bytesize) % 32))
    end

    def encode_abi_bytes(value)
      word_uint(value.bytesize) + pad32(value)
    end

    def encode_abi_with_dynamics(head, dynamics)
      offset = (head.length + dynamics.length) * 32
      offsets = []
      dynamics.each do |value|
        offsets << word_uint(offset)
        offset += 32 + pad32(value).bytesize
      end
      head.join.b + offsets.join.b + dynamics.map { |value| encode_abi_bytes(value) }.join.b
    end

    def local_json_object(text)
      local_invalid! unless text.is_a?(String)
      root = begin
        StrictJsonParser.new(text).parse
      rescue BridgeError
        local_invalid!
      end
      local_invalid! unless root.object_entries && root.value.is_a?(Hash)
      [root, root.value]
    end

    def node_value(root, key)
      entry = root.object_entries&.fetch(key, nil)
      entry ? entry.value : :__bridge_missing__
    end

    def required_node(root, key)
      entry = root.object_entries&.fetch(key, nil)
      local_invalid! unless entry
      entry
    end

    def raw_number_lexeme(root, key)
      value = required_node(root, key).raw_number
      local_invalid! unless value.is_a?(String)
      value
    end

    def raw_number_zero(value)
      return false if value == true || value == false
      return value.finite? && value.zero? if value.is_a?(Numeric)

      value == "0"
    end

    def raw_uint64(raw, key, required: true)
      value = raw.fetch(key, :__bridge_missing__)
      return 0 if value == :__bridge_missing__ && !required

      uint64(value)
    end

    def raw_optional_bounded_integer(raw, key, maximum)
      value = raw.fetch(key, :__bridge_missing__)
      return nil if value == :__bridge_missing__
      local_invalid! if value == true || value == false || !value.is_a?(Numeric) || !value.finite? || value < 0 || value.to_i != value || value.to_i > maximum

      value.to_i
    end

    def raw_address_equals(value, expected)
      return false unless value.is_a?(String)
      MayanSwiftV2BridgeClient::EVM_ADDRESS.match?(expected) ? value.casecmp?(expected) : value == expected
    end

    def base64_decode(value, maximum_bytes = MAX_SOLANA_SWAP_DATA_BYTES)
      local_invalid! unless value.is_a?(String) && value.bytesize <= ((maximum_bytes * 4.0 / 3).ceil + 4) && BASE64.match?(value)
      decoded = Base64.strict_decode64(value)
      local_invalid! unless decoded.bytesize <= maximum_bytes && Base64.strict_encode64(decoded) == value
      decoded
    rescue ArgumentError
      local_invalid!
    end
  end
end
