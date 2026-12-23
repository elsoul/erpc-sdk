# frozen_string_literal: true

# Strict JSON reading that keeps where each value starts and ends.

require_relative "../internal/json_tokens"

module ERPC
  class StrictJsonParser
    NUMBER = JsonTokens::NUMBER
    MAX_DEPTH = 32
    LITERALS = { "true" => true, "false" => false, "null" => nil }.freeze
    private_constant :LITERALS

    def initialize(source)
      @source = source
      # Positions count characters, while the tokens count bytes. Only a string
      # can hold a character of more than one byte.
      @extra_bytes = 0
    end

    def parse
      @tokens ||= JsonTokens.new(@source)
      result = value(0)
      invalid if @tokens.next_kind
      result
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error)
    rescue StandardError
      invalid
    end

    private

    def value(depth)
      invalid if depth > MAX_DEPTH
      kind = @tokens.next_kind
      start = position
      case kind
      when :object
        entries = object(depth)
        JsonNode.new(value: entries.transform_values(&:value), start: start, end: position, object_entries: entries)
      when :array
        items = array(depth)
        JsonNode.new(value: items.map(&:value), start: start, end: position, array_items: items)
      when :string
        JsonNode.new(value: string, start: start, end: position)
      when :number
        raw = @tokens.number
        JsonNode.new(value: finite_number(raw), start: start, end: position, raw_number: raw)
      else
        JsonNode.new(value: LITERALS.fetch(@tokens.literal), start: start, end: position)
      end
    end

    def object(depth)
      entries = {}
      each_item(:end_of_object) do
        invalid unless @tokens.next_kind == :string
        name = string
        invalid if entries.key?(name)
        invalid unless @tokens.next_kind == :colon
        @tokens.pass_mark
        entries[name] = value(depth + 1)
      end
      entries
    end

    def array(depth)
      items = []
      each_item(:end_of_array) { items << value(depth + 1) }
      items
    end

    # Calls the block at the start of each item of an object or an array.
    def each_item(end_mark)
      @tokens.pass_mark
      return @tokens.pass_mark if @tokens.next_kind == end_mark

      loop do
        yield
        kind = @tokens.next_kind
        invalid unless kind == :comma || kind == end_mark
        @tokens.pass_mark
        break if kind == end_mark
      end
    end

    def string
      start = @tokens.position
      escaped = @tokens.pass_string
      raw = @tokens.since(start)
      @extra_bytes += raw.bytesize - raw.length
      escaped || raw.encoding != Encoding::UTF_8 ? JSON.parse(raw) : raw.byteslice(1, raw.bytesize - 2)
    end

    def finite_number(raw)
      invalid unless Float(raw).finite?
      raw.match?(/[.eE]/) ? Float(raw) : Integer(raw, 10)
    end

    def position
      @tokens.position - @extra_bytes
    end

    def invalid
      raise BridgeError.new(BridgeErrorCode::PROVIDER_INVALID_RESPONSE), cause: nil
    end
  end

  class MayanSwiftV2BridgeClient
    private

    def parse_provider_response(text)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless text.is_a?(String)
      StrictJsonParser.new(text).parse
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error)
    rescue StandardError
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE)
    end

    def object_entry(node, key)
      node.object_entries&.fetch(key, nil)
    end

    def object_value(node, key)
      entry = object_entry(node, key)
      entry ? entry.value : :__bridge_missing__
    end

    def required_node(node, key)
      entry = object_entry(node, key)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless entry
      entry
    end
  end
end
