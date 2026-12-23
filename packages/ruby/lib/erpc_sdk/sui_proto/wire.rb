# frozen_string_literal: true

# Copyright (c) Mysten Labs, Inc.
# Adapted handwritten bounded Sui schema projection: the protobuf wire format.
#
# Source provenance: MystenLabs/sui-apis commit
# aa9ba2c13b2a9348059b38110e64af39849a0377; selected source paths are
# proto/sui/rpc/v2/ledger_service.proto, state_service.proto, object.proto,
# and proto/google/protobuf/timestamp.proto. sui_proto.rb loads this file.
# SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause

module ERPC
  module SuiProto
    module_function

    def encode_varint(value)
      validate_u64(value)
      output = +"".b
      loop do
        byte = value & 0x7f
        value >>= 7
        output << (value.zero? ? byte : byte | 0x80)
        break if value.zero?
      end
      output
    end

    def encode_key(field, wire)
      encode_varint((field << 3) | wire)
    end

    def encode_string(field, value)
      bytes = value.to_s.encode(Encoding::UTF_8).b
      encode_key(field, 2) + encode_varint(bytes.bytesize) + bytes
    end

    def encode_u64(field, value)
      encode_key(field, 0) + encode_varint(value)
    end

    def parse_message(payload, depth = 0, schema = nil, repeated_fields: [], string_fields: [])
      raise_invalid! if depth > MAX_RECURSION
      fields = {}
      index = 0
      while index < payload.bytesize
        field, wire, index = read_key(payload, index)
        raise_invalid! if schema && schema.key?(field) && schema.fetch(field) != wire
        case wire
        when 0
          value, index = read_varint(payload, index); fields[field] = value
        when 2
          start, index = read_length(payload, index)
          value = payload.byteslice(start, index - start)
          validate_utf8_fragment(value) if string_fields.include?(field)
          if repeated_fields.include?(field)
            fields[field] ||= []
            fields[field] << value
          else
            fields[field] = value
          end
        else
          index = skip_field(payload, index, field, wire, depth)
        end
      end
      fields
    end

    def merge_embedded(value, depth, schema, string_fields: [])
      fragments = value.is_a?(Array) ? value : [value]
      fragments.each_with_object({}) do |fragment, merged|
        parsed = parse_message(fragment, depth, schema, string_fields: string_fields)
        parsed.each { |field, field_value| merged[field] = field_value }
      end
    end

    def skip_field(payload, index, field, wire, depth)
      case wire
      when 0 then _value, index = read_varint(payload, index)
      when 1 then index += 8
      when 2 then _start, index = read_length(payload, index)
      when 3 then index = skip_group(payload, index, field, depth + 1)
      when 5 then index += 4
      else raise_invalid!
      end
      raise_invalid! if index > payload.bytesize
      index
    end

    def skip_group(payload, index, group_field, depth)
      raise_invalid! if depth > MAX_RECURSION
      while index < payload.bytesize
        field, wire, index = read_key(payload, index)
        return index if wire == 4 && field == group_field

        index = skip_field(payload, index, field, wire, depth)
      end
      raise_invalid!
    end

    # The field number, the wire type and the index after the key.
    def read_key(payload, index)
      key, index = read_varint(payload, index)
      field = key >> 3
      raise_invalid! if field.zero? || field > 536_870_911
      [field, key & 0x07, index]
    end

    # Where the content of a length-delimited field starts and ends.
    def read_length(payload, index)
      length, index = read_varint(payload, index)
      raise_invalid! if length > payload.bytesize - index
      [index, index + length]
    end

    def read_varint(payload, index)
      value = 0; shift = 0; count = 0
      loop do
        raise_invalid! if index >= payload.bytesize || count >= 10
        byte = payload.getbyte(index); index += 1; count += 1
        if count == 10 && (byte & 0x7e) != 0 then raise_invalid! end
        value |= (byte & 0x7f) << shift
        return [value, index] if (byte & 0x80).zero?
        shift += 7
      end
    end

    def signed_i64(value)
      value > MAX_I64 ? value - (1 << 64) : value
    end

    def signed_i32(value)
      raw = value & 0xffff_ffff
      raw >= 0x8000_0000 ? raw - (1 << 32) : raw
    end

    def string_field(value)
      value = last_scalar(value)
      text = value.dup.force_encoding(Encoding::UTF_8)
      raise_invalid! unless text.valid_encoding?
      text
    end

    def validate_utf8_fragment(value)
      text = value.dup.force_encoding(Encoding::UTF_8)
      raise_invalid! unless text.valid_encoding?
      value
    end

    def u64_field(value)
      value = last_scalar(value)
      raise_invalid! unless value.is_a?(Integer) && value.between?(0, MAX_U64)
      value
    end

    def last_scalar(value)
      value.is_a?(Array) ? value.last : value
    end

    def raise_invalid!
      raise InvalidResponseError.new("ERPC returned an invalid Sui response"), cause: nil
    end
  end
end
