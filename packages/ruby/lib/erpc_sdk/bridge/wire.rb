# frozen_string_literal: true

# Base58, Base64 and the shape of an unsigned Solana v0 transaction.

module ERPC
  class MayanSwiftV2BridgeClient
    private

    def base58_decode(value, expected_bytes, code)
      text = require_string(value, code)
      fail_bridge(code) if text.empty? || text.length > expected_bytes * 2 || text.each_char.any? { |char| !BASE58_INDEX.key?(char) }
      number = 0
      text.each_char { |char| number = number * 58 + BASE58_INDEX.fetch(char) }
      if number.zero?
        raw = ""
      else
        hex = number.to_s(16)
        hex = "0#{hex}" if hex.length.odd?
        raw = [hex].pack("H*")
      end
      leading_zeroes = text[/\A1*/].to_s.length
      result = ("\0" * leading_zeroes) + raw
      fail_bridge(code) unless result.bytesize == expected_bytes && base58_encode(result) == text
      result
    rescue ArgumentError
      fail_bridge(code)
    end

    def base58_encode(bytes)
      leading_zeroes = bytes.bytes.take_while(&:zero?).length
      number = bytes.empty? ? 0 : bytes.unpack1("H*").to_i(16)
      return "1" * leading_zeroes if number.zero?
      chars = []
      while number.positive?
        number, remainder = number.divmod(58)
        chars << BASE58_ALPHABET[remainder]
      end
      ("1" * leading_zeroes) + chars.reverse.join
    end

    def decode_base64(value, code)
      text = require_string(value, code)
      fail_bridge(code) unless BASE64.match?(text)
      begin
        decoded = Base64.strict_decode64(text)
      rescue ArgumentError
        fail_bridge(code)
      end
      fail_bridge(code) unless Base64.strict_encode64(decoded) == text
      decoded
    end

    def read_bytes(bytes, cursor, count, code)
      fail_bridge(code) unless count.is_a?(Integer) && count >= 0 && cursor + count <= bytes.bytesize
      value = bytes.byteslice(cursor, count)
      [value, cursor + count]
    end

    def read_short_vec(bytes, cursor, maximum, code)
      value = 0
      shift = 0
      5.times do |count|
        byte_text, cursor = read_bytes(bytes, cursor, 1, code)
        byte = byte_text.getbyte(0)
        payload = byte & 0x7f
        fail_bridge(code) if shift >= 28 || payload > MAX_SAFE_INTEGER / (1 << shift)
        value += payload << shift
        unless (byte & 0x80).positive?
          fail_bridge(code) if count.positive? && payload.zero?
          fail_bridge(code) if value > maximum
          return [value, cursor]
        end
        shift += 7
      end
      fail_bridge(code)
    end

    def validate_solana_transaction(value, fee_payer)
      encoded = require_string(value, BridgeErrorCode::BUILD_INVALID)
      bytes = decode_base64(encoded, BridgeErrorCode::BUILD_INVALID)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) if bytes.empty? || bytes.bytesize > 1232
      cursor = 0
      signature_count, cursor = read_short_vec(bytes, cursor, 1, BridgeErrorCode::BUILD_INVALID)
      signatures, cursor = read_bytes(bytes, cursor, 64, BridgeErrorCode::BUILD_INVALID)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless signature_count == 1 && signatures.bytes.all?(&:zero?)
      version, cursor = read_bytes(bytes, cursor, 1, BridgeErrorCode::BUILD_INVALID)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless version.getbyte(0) == 0x80
      required, cursor = read_bytes(bytes, cursor, 1, BridgeErrorCode::BUILD_INVALID)
      readonly_signed, cursor = read_bytes(bytes, cursor, 1, BridgeErrorCode::BUILD_INVALID)
      readonly_unsigned, cursor = read_bytes(bytes, cursor, 1, BridgeErrorCode::BUILD_INVALID)
      required_value = required.getbyte(0); readonly_signed_value = readonly_signed.getbyte(0); readonly_unsigned_value = readonly_unsigned.getbyte(0)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless required_value == 1 && readonly_signed_value.zero?
      static_key_count, cursor = read_short_vec(bytes, cursor, 64, BridgeErrorCode::BUILD_INVALID)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) if static_key_count.zero? || readonly_unsigned_value >= static_key_count
      static_keys, cursor = read_bytes(bytes, cursor, static_key_count * 32, BridgeErrorCode::BUILD_INVALID)
      payer = base58_decode(fee_payer, 32, BridgeErrorCode::BUILD_INVALID)
      fail_bridge(BridgeErrorCode::BUILD_INVALID) unless static_keys.byteslice(0, 32) == payer
      _blockhash, cursor = read_bytes(bytes, cursor, 32, BridgeErrorCode::BUILD_INVALID)
      instruction_count, cursor = read_short_vec(bytes, cursor, 64, BridgeErrorCode::BUILD_INVALID)
      largest = -1
      instruction_count.times do
        program, cursor = read_bytes(bytes, cursor, 1, BridgeErrorCode::BUILD_INVALID)
        largest = [largest, program.getbyte(0)].max
        account_count, cursor = read_short_vec(bytes, cursor, 64, BridgeErrorCode::BUILD_INVALID)
        accounts, cursor = read_bytes(bytes, cursor, account_count, BridgeErrorCode::BUILD_INVALID)
        largest = [largest, accounts.bytes.max || -1].max
        data_length, cursor = read_short_vec(bytes, cursor, 1024, BridgeErrorCode::BUILD_INVALID)
        _data, cursor = read_bytes(bytes, cursor, data_length, BridgeErrorCode::BUILD_INVALID)
      end
      lookup_count, cursor = read_short_vec(bytes, cursor, 32, BridgeErrorCode::BUILD_INVALID)
      loaded = 0
      lookup_count.times do
        _lookup, cursor = read_bytes(bytes, cursor, 32, BridgeErrorCode::BUILD_INVALID)
        writable_count, cursor = read_short_vec(bytes, cursor, 64, BridgeErrorCode::BUILD_INVALID)
        _writable, cursor = read_bytes(bytes, cursor, writable_count, BridgeErrorCode::BUILD_INVALID)
        readonly_count, cursor = read_short_vec(bytes, cursor, 64, BridgeErrorCode::BUILD_INVALID)
        _readonly, cursor = read_bytes(bytes, cursor, readonly_count, BridgeErrorCode::BUILD_INVALID)
        loaded += writable_count + readonly_count
        fail_bridge(BridgeErrorCode::BUILD_INVALID) if loaded > 256
      end
      fail_bridge(BridgeErrorCode::BUILD_INVALID) if largest >= static_key_count + loaded || cursor != bytes.bytesize
      encoded
    end
  end
end
