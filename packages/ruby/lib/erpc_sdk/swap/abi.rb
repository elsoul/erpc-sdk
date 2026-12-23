# frozen_string_literal: true

# Hex, ABI words and block headers: reading what the node returns, and writing
# what a call needs.

module ERPC
  class SwapClient
    private

    def parse_execution_hex_bytes(value, expected_bytes: nil, code: SwapExecutionErrorCode::INVALID_SIMULATION)
      return execution_domain_error(code) unless value.is_a?(String) && value.start_with?("0x")

      hex = value[2..]
      return execution_domain_error(code) unless hex && hex.match?(/\A[0-9a-fA-F]*\z/) && hex.length.even?
      return execution_domain_error(code) if expected_bytes && hex.length != expected_bytes * 2

      "0x#{hex.downcase}"
    end

    def parse_execution_address_word(value, code: SwapExecutionErrorCode::INVALID_SIMULATION)
      parsed = parse_execution_hex_bytes(value, expected_bytes: 32, code: code)
      word = parsed[2..]
      return execution_domain_error(code) unless word[0, 24] == "0" * 24

      "0x#{word[24, 40]}"
    end

    def parse_execution_uint_word(value, code: SwapExecutionErrorCode::INVALID_SIMULATION)
      parsed = parse_execution_hex_bytes(value, expected_bytes: 32, code: code)
      Integer(parsed[2..], 16)
    rescue ArgumentError
      execution_domain_error(code)
    end

    def parse_execution_uint_array_of_two(value)
      parsed = parse_execution_hex_bytes(value)
      payload = parsed[2..]
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless payload.length == 256

      offset = Integer(payload[0, 64], 16)
      length = Integer(payload[64, 64], 16)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION) unless offset == 0x20 && length == 2

      [
        Integer(payload[128, 64], 16),
        Integer(payload[192, 64], 16)
      ].freeze
    rescue ArgumentError, TypeError
      execution_domain_error(SwapExecutionErrorCode::INVALID_SIMULATION)
    end

    def parse_decimal_quantity(value, code)
      return domain_error(code) unless value.is_a?(String) &&
        value.length.between?(1, UINT256_DECIMAL_MAX_LENGTH) &&
        value.match?(/\A[0-9]+\z/) &&
        (value.length == 1 || value[0] != "0")

      parsed = Integer(value, 10)
      return domain_error(code) if parsed > UINT256_MAX

      parsed
    rescue ArgumentError
      domain_error(code)
    end

    def rpc_request(transport, method, params)
      transport.request(method, params)
    end

    def parse_hex_quantity(value, code)
      return domain_error(code) unless value.is_a?(String) &&
        value.length.between?(3, 66) &&
        value.start_with?("0x") &&
        value[2..].match?(/\A[0-9a-fA-F]+\z/) &&
        (value.length == 3 || value[2] != "0")

      parsed = Integer(value[2..], 16)
      return domain_error(code) if parsed > UINT256_MAX

      parsed
    rescue ArgumentError
      domain_error(code)
    end

    def parse_hex_bytes(value, expected_bytes:, code:)
      return domain_error(code) unless value.is_a?(String) && value.start_with?("0x")
      hex = value[2..]
      return domain_error(code) unless hex && hex.match?(/\A[0-9a-fA-F]*\z/) && hex.length.even?
      return domain_error(code) if expected_bytes && hex.length != expected_bytes * 2

      "0x#{hex.downcase}"
    end

    def parse_block_header(value)
      return domain_error("SWAP_STATE_STALE") unless value.is_a?(Hash)

      number = parse_hex_quantity(value["number"] || value[:number], "SWAP_STATE_STALE")
      hash = parse_hex_bytes(value["hash"] || value[:hash], expected_bytes: 32, code: "SWAP_STATE_STALE")
      timestamp = parse_hex_quantity(value["timestamp"] || value[:timestamp], "SWAP_STATE_STALE")
      BlockHeader.new(number: number, hash: hash, timestamp: timestamp)
    end

    def parse_address_word(value)
      parsed = parse_hex_bytes(value, expected_bytes: 32, code: "SWAP_INVALID_POOL_STATE")
      word = parsed[2..]
      return domain_error("SWAP_INVALID_POOL_STATE") unless word[0, 24] == "0" * 24

      "0x#{word[24, 40]}"
    end

    def parse_uint_word(word, maximum, code:)
      return domain_error(code) unless word.is_a?(String) && word.length == 64 && word.match?(/\A[0-9a-fA-F]{64}\z/)

      parsed = Integer(word, 16)
      return domain_error(code) if parsed > maximum

      parsed
    rescue ArgumentError
      domain_error(code)
    end

    def parse_reserves(value)
      parsed = parse_hex_bytes(value, expected_bytes: 96, code: "SWAP_INVALID_POOL_STATE")
      payload = parsed[2..]
      reserve0 = parse_uint_word(payload[0, 64], UINT112_MAX, code: "SWAP_INVALID_POOL_STATE")
      reserve1 = parse_uint_word(payload[64, 64], UINT112_MAX, code: "SWAP_INVALID_POOL_STATE")
      parse_uint_word(payload[128, 64], UINT32_MAX, code: "SWAP_INVALID_POOL_STATE")
      [reserve0, reserve1]
    end

    def rpc_selector(hash)
      { "blockHash" => hash, "requireCanonical" => true }
    end

    def abi_call(to, data)
      { "to" => to, "data" => data }
    end

    def encode_address_argument(address)
      return domain_error("SWAP_INVALID_POOL_STATE") unless evm_address?(address)

      "0" * 24 + address[2..].downcase
    end

    def evm_address?(address)
      address.is_a?(String) && address.match?(/\A0x[0-9A-Fa-f]{40}\z/)
    end

    def checked_uint256(value)
      return domain_error("SWAP_ARITHMETIC") if value > UINT256_MAX

      value
    end
  end
end
