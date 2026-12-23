# frozen_string_literal: true

# Walks one JSON text, checks its limits, and keeps every number as it was written.

module ERPC
  module BitcoinCodec
    class Scanner
      def initialize(text, limits)
        # Finding a character by its position is slow in UTF-8 text.
        @text = text.b
        @limits = limits
        @index = 0
        @token_count = 0
        @numeric_token_count = 0
        @max_depth = 0
        @number_tokens = []
        @stack = []
        @root_result_token = nil
        @root_result_seen = false
      end

      def run
        skip_whitespace
        parse_value(root: true)
        skip_whitespace
        invalid! unless @index == @text.length
        invalid! unless @stack.empty?

        BitcoinPreflightResult.new(
          token_count: @token_count,
          numeric_token_count: @numeric_token_count,
          max_depth: @max_depth,
          number_tokens: @number_tokens,
          root_result_token: @root_result_seen ? @root_result_token : nil
        )
      rescue InvalidResponseError
        raise
      rescue StandardError
        invalid!
      end

      private

      def parse_value(root: false, object_key: nil)
        skip_whitespace
        invalid! if @index >= @text.length
        value_start = @index
        character = @text[@index]

        case character
        when '"'
          add_token
          scan_string
          mark_root_result(nil, object_key) if root || object_key == "result"
        when "{"
          add_token
          parse_object
          mark_root_result(nil, object_key) if root || object_key == "result"
        when "["
          add_token
          parse_array
          mark_root_result(nil, object_key) if root || object_key == "result"
        when "-", /[0-9]/
          raw = scan_number
          tuple = BitcoinCodec.canonicalize_number(raw, limits: @limits)
          token = BitcoinNumberToken.new(
            raw: raw,
            integer: !raw.include?(".") && !raw.match?(/[eE]/),
            tuple: tuple
          )
          @number_tokens << token
          @numeric_token_count += 1
          add_token
          mark_root_result(token, object_key) if root || object_key == "result"
        when "t"
          scan_literal("true")
          add_token
          mark_root_result(nil, object_key) if root || object_key == "result"
        when "f"
          scan_literal("false")
          add_token
          mark_root_result(nil, object_key) if root || object_key == "result"
        when "n"
          scan_literal("null")
          add_token
          mark_root_result(nil, object_key) if root || object_key == "result"
        else
          invalid!
        end
        value_start
      end

      def parse_object
        push_container("{")
        @index += 1
        skip_whitespace
        if current_character == "}"
          @index += 1
          pop_container("{")
          return
        end

        loop do
          invalid! unless current_character == '"'
          add_token
          key_start = @index
          scan_string
          key = decode_key(token_from(key_start))
          skip_whitespace
          invalid! unless current_character == ":"
          @index += 1
          parse_value(object_key: key)
          skip_whitespace
          case current_character
          when ","
            @index += 1
            skip_whitespace
          when "}"
            @index += 1
            pop_container("{")
            break
          else
            invalid!
          end
        end
      end

      def parse_array
        push_container("[")
        @index += 1
        skip_whitespace
        if current_character == "]"
          @index += 1
          pop_container("[")
          return
        end

        loop do
          parse_value
          skip_whitespace
          case current_character
          when ","
            @index += 1
            skip_whitespace
          when "]"
            @index += 1
            pop_container("[")
            break
          else
            invalid!
          end
        end
      end

      def push_container(type)
        @stack << type
        @max_depth = [@max_depth, @stack.length].max
        invalid! if @stack.length > @limits.container_depth
      end

      def pop_container(type)
        invalid! unless @stack.pop == type
      end

      def scan_string
        invalid! unless current_character == '"'
        @index += 1
        while @index < @text.length
          character = @text[@index]
          if character == '"'
            @index += 1
            return
          elsif character == "\\"
            @index += 1
            invalid! if @index >= @text.length
            escape = @text[@index]
            if escape == "u"
              4.times do
                @index += 1
                invalid! if @index >= @text.length || !@text[@index].match?(/[0-9A-Fa-f]/)
              end
            elsif !%w[" \\ / b f n r t].include?(escape)
              invalid!
            end
          elsif character.ord < 0x20
            invalid!
          end
          @index += 1
        end
        invalid!
      end

      def decode_key(raw)
        JSON.parse(raw)
      rescue JSON::ParserError, ArgumentError, TypeError
        invalid!
      end

      def scan_number
        start = @index
        @index += 1 if current_character == "-"
        invalid! if @index >= @text.length
        if current_character == "0"
          @index += 1
          invalid! if digit?(current_character)
        elsif current_character&.match?(/[1-9]/)
          @index += 1 while digit?(current_character)
        else
          invalid!
        end

        if current_character == "."
          @index += 1
          fraction_start = @index
          @index += 1 while digit?(current_character)
          invalid! if @index == fraction_start
        end
        if %w[e E].include?(current_character)
          @index += 1
          @index += 1 if %w[+ -].include?(current_character)
          exponent_start = @index
          @index += 1 while digit?(current_character)
          invalid! if @index == exponent_start
        end
        unless @index >= @text.length || TOKEN_DELIMITERS.include?(current_character)
          invalid!
        end

        token_from(start)
      end

      def token_from(start)
        @text[start...@index].force_encoding(Encoding::UTF_8)
      end

      def scan_literal(literal)
        invalid! unless @text[@index, literal.length] == literal
        @index += literal.length
        unless @index >= @text.length || TOKEN_DELIMITERS.include?(current_character)
          invalid!
        end
      end

      def mark_root_result(token, object_key)
        return unless @stack.empty? || (@stack.length == 1 && @stack.first == "{")
        return unless object_key == "result"

        @root_result_seen = true
        @root_result_token = token
      end

      def add_token
        @token_count += 1
        invalid! if @token_count > @limits.json_tokens
      end

      def skip_whitespace
        @index += 1 while @index < @text.length && " \t\r\n".include?(@text[@index])
      end

      def current_character
        @text[@index]
      end

      def digit?(character)
        character && character.match?(/[0-9]/)
      end

      def invalid!
        raise InvalidResponseError.new("ERPC returned an invalid Bitcoin response"), cause: nil
      end
    end
    private_constant :Scanner
  end
end
