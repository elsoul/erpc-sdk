# frozen_string_literal: true

require_relative "errors"
require_relative "sui_proto"
require_relative "sui_rpc_v2_data"

module ERPC
  # Reads and writes Sui RPC v2 messages as Hashes, from the generated field table.
  module SuiCodec
    module_function

    INTEGERS = {
      int32: (-(1 << 31)..((1 << 31) - 1)),
      int64: (SuiProto::MIN_I64..SuiProto::MAX_I64),
      uint32: (0..((1 << 32) - 1)),
      uint64: (0..SuiProto::MAX_U64)
    }.freeze
    WIRE_TYPES = { bytes: 2, double: 1, message: 2, string: 2 }.freeze
    MAP_DEFAULTS = { bool: false, string: "" }.freeze
    # The messages and `bytes` values of one response: an empty one is two bytes
    # on the wire and an object in memory.
    MAX_OBJECTS = 1 << 20

    def wire_type(type)
      WIRE_TYPES.fetch(type, 0)
    end

    def encode_message(name, value, path = name, depth = 0)
      refuse(path, "nested at most #{SuiProto::MAX_RECURSION} deep") if depth > SuiProto::MAX_RECURSION
      fields = SuiRpcV2::MESSAGES.fetch(name)
      values = string_keys(value, path)
      unknown = values.keys - fields.each_value.map(&:first)
      refuse(path, "without the unknown field #{unknown.first.inspect}") unless unknown.empty?

      chosen = {}
      fields.each_with_object("".b) do |(number, (key, type, ref, kind)), output|
        next unless values.key?(key)

        item = values.fetch(key)
        at = "#{path}.#{key}"
        case kind
        when :map then encode_map(output, number, type, ref, item, at, depth)
        when :repeated then encode_list(output, number, type, ref, item, at, depth)
        else
          if kind.is_a?(String)
            refuse(path, "given only one of #{chosen[kind]} and #{key}") if chosen.key?(kind)
            chosen[kind] = key
          end
          output << SuiProto.encode_key(number, wire_type(type)) << encode_value(type, ref, item, at, depth)
        end
      end
    end

    def encode_map(output, number, type, ref, value, path, depth)
      string_keys(value, path).each do |key, item|
        key = text(key, path)
        pair = SuiProto.encode_key(1, 2) << sized(key)
        pair << SuiProto.encode_key(2, wire_type(type)) << encode_value(type, ref, item, "#{path}.#{key}", depth + 1)
        output << SuiProto.encode_key(number, 2) << sized(pair)
      end
    end

    def encode_list(output, number, type, ref, value, path, depth)
      refuse(path, "an Array") unless value.is_a?(Array)
      items = value.each_with_index.map { |item, index| encode_value(type, ref, item, "#{path}[#{index}]", depth) }
      return if items.empty?

      key = SuiProto.encode_key(number, 2)
      if wire_type(type) == 2
        items.each { |item| output << key << item }
      else
        output << key << sized(items.join)
      end
    end

    def encode_value(type, ref, value, path, depth)
      case type
      when :message then sized(encode_message(ref, value, path, depth + 1))
      when :string then sized(text(value, path))
      when :bytes
        # The encoding is what tells bytes from text, such as their Base64 form.
        refuse(path, "a binary String (Encoding::BINARY)") unless value.is_a?(String) && value.encoding == Encoding::BINARY
        sized(value)
      when :bool
        refuse(path, "true or false") unless [true, false].include?(value)
        SuiProto.encode_varint(value ? 1 : 0)
      when :double
        refuse(path, "a Float or an Integer") unless value.is_a?(Float) || value.is_a?(Integer)
        [value].pack("E")
      when :enum
        number = value.is_a?(String) ? SuiRpcV2::ENUMS.fetch(ref)[value] : value
        refuse(path, "a #{ref} name") if number.nil?
        encode_integer(:int32, number, path)
      else encode_integer(type, value, path)
      end
    end

    def encode_integer(type, value, path)
      refuse(path, "an Integer in the #{type} range") unless value.is_a?(Integer) && INTEGERS.fetch(type).cover?(value)
      SuiProto.encode_varint(value & SuiProto::MAX_U64)
    end

    def sized(bytes)
      SuiProto.encode_varint(bytes.bytesize) << bytes.b
    end

    def text(value, path)
      if value.is_a?(String)
        utf8 = value.encoding == Encoding::BINARY ? value.dup.force_encoding(Encoding::UTF_8) : value.encode(Encoding::UTF_8)
        return utf8 if utf8.valid_encoding?
      end
      refuse(path, "a valid UTF-8 String")
    rescue EncodingError
      refuse(path, "a valid UTF-8 String")
    end

    def string_keys(value, path)
      refuse(path, "a Hash") unless value.is_a?(Hash)
      value.each_with_object({}) do |(key, item), result|
        name = key.is_a?(Symbol) ? key.name : key
        refuse(path, "given #{name} only once") if result.key?(name)
        result[name] = item
      end
    end

    def refuse(path, expected)
      raise ConfigError, "Sui #{path} must be #{expected}", cause: nil
    end

    def decode_message(name, payload)
      decode_fields(payload, 0, payload.bytesize, name, 0, {}, [MAX_OBJECTS])
    end

    # Reads the message between `index` and `limit` into `result`: a message
    # sent in several parts is merged, as protobuf requires. `budget` holds the
    # number of objects the response may still contain.
    def decode_fields(payload, index, limit, name, depth, result, budget)
      count_object(depth, budget)
      fields = SuiRpcV2::MESSAGES.fetch(name)
      fields.each_value { |key, _type, _ref, kind| result[key] ||= 0 if kind == :implicit }
      while index < limit
        number, wire, index = SuiProto.read_key(payload, index)
        key, type, ref, kind = fields[number]
        if key.nil?
          index = SuiProto.skip_field(payload, index, number, wire, depth)
        elsif kind == :map
          SuiProto.raise_invalid! unless wire == 2
          start, index = SuiProto.read_length(payload, index)
          entry, item = decode_entry(payload, start, index, type, ref, depth + 1, budget)
          (result[key] ||= {})[entry] = item
        elsif kind == :repeated
          list = (result[key] ||= [])
          if wire == wire_type(type)
            item, index = decode_value(payload, index, type, ref, depth, budget)
            list << item
          else
            SuiProto.raise_invalid! unless wire == 2
            start, index = SuiProto.read_length(payload, index)
            decode_packed(payload, start, index, type, ref, list)
          end
        else
          SuiProto.raise_invalid! unless wire == wire_type(type)
          fields.each_value { |other, _type, _ref, oneof| result.delete(other) if oneof == kind && other != key } if kind.is_a?(String)
          result[key], index = decode_value(payload, index, type, ref, depth, budget, result[key])
        end
        SuiProto.raise_invalid! if index > limit
      end
      result
    end

    def count_object(depth, budget)
      budget[0] -= 1
      SuiProto.raise_invalid! if depth > SuiProto::MAX_RECURSION || budget[0].negative?
    end

    def decode_entry(payload, index, limit, type, ref, depth, budget)
      count_object(depth, budget)
      key = ""
      item = type == :message ? {} : MAP_DEFAULTS.fetch(type, 0)
      while index < limit
        number, wire, index = SuiProto.read_key(payload, index)
        if number == 1 && wire == 2
          key, index = decode_value(payload, index, :string, nil, depth, budget)
        elsif number == 2 && wire == wire_type(type)
          item, index = decode_value(payload, index, type, ref, depth, budget, item)
        elsif number <= 2
          SuiProto.raise_invalid!
        else
          index = SuiProto.skip_field(payload, index, number, wire, depth)
        end
        SuiProto.raise_invalid! if index > limit
      end
      [key, item]
    end

    def decode_packed(payload, index, limit, type, ref, list)
      while index < limit
        item, index = decode_value(payload, index, type, ref, 0, nil)
        SuiProto.raise_invalid! if index > limit
        list << item
      end
    end

    # Returns the value and the index after it. `current` is the message to merge into.
    def decode_value(payload, index, type, ref, depth, budget, current = nil)
      case wire_type(type)
      when 0
        number, index = SuiProto.read_varint(payload, index)
        [decode_integer(type, ref, number), index]
      when 1
        SuiProto.raise_invalid! if index + 8 > payload.bytesize
        [payload.byteslice(index, 8).unpack1("E"), index + 8]
      else
        start, index = SuiProto.read_length(payload, index)
        value = if type == :message
                  decode_fields(payload, start, index, ref, depth + 1, current || {}, budget)
                else
                  count_object(depth, budget) if type == :bytes
                  bytes = payload.byteslice(start, index - start)
                  type == :string ? SuiProto.string_field(bytes) : bytes
                end
        [value, index]
      end
    end

    def decode_integer(type, ref, number)
      case type
      when :bool then !number.zero?
      when :uint64 then number
      when :int64 then SuiProto.signed_i64(number)
      when :uint32 then number & 0xffff_ffff
      when :int32 then SuiProto.signed_i32(number)
      else
        value = SuiProto.signed_i32(number)
        SuiRpcV2::ENUMS.fetch(ref).key(value) || value
      end
    end
  end

  private_constant :SuiCodec
end
