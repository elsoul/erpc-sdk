# frozen_string_literal: true

# Strict JSON reading that keeps where each value starts and ends.

module ERPC
  class StrictJsonParser
    NUMBER = /\G-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.freeze
    MAX_DEPTH = 32

    def initialize(source)
      @source = source
      @index = 0
    end

    def parse
      skip_whitespace
      result = value(0)
      skip_whitespace
      invalid unless @index == @source.length
      result
    rescue BridgeError => error
      ERPC.raise_safe_bridge_error(error)
    rescue StandardError
      invalid
    end

    private

    def value(depth)
      invalid if depth > MAX_DEPTH
      start = @index
      character = @source[@index]
      case character
      when "{"
        object(start, depth)
      when "["
        array(start, depth)
      when '"'
        JsonNode.new(value: string, start: start, end: @index)
      else
        if @source[@index, 4] == "true"
          @index += 4
          JsonNode.new(value: true, start: start, end: @index)
        elsif @source[@index, 5] == "false"
          @index += 5
          JsonNode.new(value: false, start: start, end: @index)
        elsif @source[@index, 4] == "null"
          @index += 4
          JsonNode.new(value: nil, start: start, end: @index)
        elsif character == "-" || (character && character.match?(/[0-9]/))
          raw = number
          numeric = if raw.include?(".") || raw.match?(/[eE]/)
                      Float(raw)
                    else
                      integer = Integer(raw, 10)
                      invalid unless Float(raw).finite?
                      integer
                    end
          invalid unless numeric.finite?
          JsonNode.new(value: numeric, start: start, end: @index, raw_number: raw)
        else
          invalid
        end
      end
    end

    def object(start, depth)
      @index += 1
      skip_whitespace
      values = {}
      entries = {}
      return finish_object(start, values, entries) if @source[@index] == "}"

      loop do
        invalid unless @source[@index] == '"'
        key = string
        invalid if entries.key?(key)
        skip_whitespace
        invalid unless @source[@index] == ":"
        @index += 1
        skip_whitespace
        child = value(depth + 1)
        values[key] = child.value
        entries[key] = child
        skip_whitespace
        delimiter = @source[@index]
        return finish_object(start, values, entries) if delimiter == "}"
        invalid unless delimiter == ","
        @index += 1
        skip_whitespace
      end
    end

    def finish_object(start, values, entries)
      @index += 1
      JsonNode.new(value: values, start: start, end: @index, object_entries: entries)
    end

    def array(start, depth)
      @index += 1
      skip_whitespace
      values = []
      entries = []
      if @source[@index] == "]"
        @index += 1
        return JsonNode.new(value: values, start: start, end: @index, array_items: entries)
      end
      loop do
        child = value(depth + 1)
        values << child.value
        entries << child
        skip_whitespace
        delimiter = @source[@index]
        if delimiter == "]"
          @index += 1
          return JsonNode.new(value: values, start: start, end: @index, array_items: entries)
        end
        invalid unless delimiter == ","
        @index += 1
        skip_whitespace
      end
    end

    def string
      start = @index
      @index += 1
      while @index < @source.length
        character = @source[@index]
        if character == '"'
          @index += 1
          raw = @source[start...@index]
          begin
            parsed = JSON.parse(raw)
          rescue JSON::ParserError
            invalid
          end
          invalid unless parsed.is_a?(String)
          return parsed
        end
        if character == "\\"
          @index += 1
          invalid if @index >= @source.length
          escape = @source[@index]
          if escape == "u"
            digits = @source[(@index + 1), 4]
            invalid unless digits && digits.match?(/\A[0-9a-fA-F]{4}\z/)
            @index += 5
            next
          end
          invalid unless escape && '"\\/bfnrt'.include?(escape)
          @index += 1
          next
        end
        invalid if character.nil? || character.ord < 0x20
        @index += 1
      end
      invalid
    end

    def number
      match = NUMBER.match(@source, @index)
      invalid unless match
      raw = match[0]
      @index = match.end(0)
      raw
    end

    def skip_whitespace
      @index += 1 while @index < @source.length && " \n\r\t".include?(@source[@index])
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
