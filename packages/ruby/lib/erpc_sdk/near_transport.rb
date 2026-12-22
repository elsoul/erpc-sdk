# frozen_string_literal: true

require "json"

require_relative "evm_transport"
require_relative "exact_json"

module ERPC
  module NearTokenScanner
    module_function

    NUMBER = /\A-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?\z/.freeze

    def known_integer_tokens!(text, method)
      paths = case method
              when "status"
                [["result", "latest_protocol_version"], ["result", "protocol_version"], ["result", "sync_info", "latest_block_height"]]
              when "block"
                [["result", "header", "height"], ["result", "header", "timestamp"]]
              when "query"
                [["result", "storage_usage"], ["result", "block_height"], ["result", "storage_paid_at"], ["result", "bootstrap_nonce"]]
              else
                []
              end
      tokens = scan(text, paths)
      paths.each do |path|
        raw = tokens[path]
        next if raw.nil?
        unless raw.match?(/\A(?:0|[1-9][0-9]*)\z/) && raw.to_i <= 18_446_744_073_709_551_615
          raise InvalidResponseError.new("ERPC returned an invalid NEAR response"), cause: nil
        end
      end
      nil
    end

    def scan(text, paths)
      raise ArgumentError, "invalid encoding" unless text.valid_encoding?

      scanner = Scanner.new(text, paths)
      scanner.run
    rescue InvalidResponseError
      raise
    rescue StandardError
      raise InvalidResponseError.new("ERPC returned an invalid NEAR response"), cause: nil
    end

    # Keeps the number at each of the paths as it was written.
    class Scanner
      def initialize(text, paths)
        # Finding a character by its position is slow in UTF-8 text.
        @text = text.b; @index = 0; @paths = paths; @tokens = {}
      end

      def run
        skip; value([]); skip
        raise_invalid! unless @index == @text.length
        @tokens
      end

      private

      def value(path)
        @tokens.delete_if { |candidate, _| candidate.length >= path.length && candidate.first(path.length) == path }
        skip; raise_invalid! if @index >= @text.length
        case @text[@index]
        when '"' then string
        when "{" then object(path)
        when "[" then array(path)
        when "-", /[0-9]/ then number(path)
        when "t" then literal("true")
        when "f" then literal("false")
        when "n" then literal("null")
        else raise_invalid!
        end
      end

      def object(path)
        @index += 1; skip
        if @text[@index] == "}"
          @index += 1; return
        end
        loop do
          raise_invalid! unless @text[@index] == '"'
          key_start = @index; string
          key = JSON.parse(@text[key_start...@index].force_encoding(Encoding::UTF_8))
          skip; raise_invalid! unless @text[@index] == ":"; @index += 1
          value(path + [key]); skip
          if @text[@index] == ","
            @index += 1; skip
          elsif @text[@index] == "}"
            @index += 1; break
          else
            raise_invalid!
          end
        end
      end

      def array(path)
        @index += 1; skip; position = 0
        if @text[@index] == "]"
          @index += 1; return
        end
        loop do
          value(path + [position]); position += 1; skip
          if @text[@index] == ","
            @index += 1; skip
          elsif @text[@index] == "]"
            @index += 1; break
          else
            raise_invalid!
          end
        end
      end

      def string
        raise_invalid! unless @text[@index] == '"'; @index += 1
        while @index < @text.length
          char = @text[@index]
          if char == '"'
            @index += 1; return
          elsif char == "\\"
            @index += 1; raise_invalid! if @index >= @text.length
            if @text[@index] == "u"
              4.times { @index += 1; raise_invalid! if @index >= @text.length || !@text[@index].match?(/[0-9A-Fa-f]/) }
            elsif !%w[" \\ / b f n r t].include?(@text[@index])
              raise_invalid!
            end
          elsif char.ord < 0x20
            raise_invalid!
          end
          @index += 1
        end
        raise_invalid!
      end

      def number(path)
        start = @index
        @index += 1 if @text[@index] == "-"
        if @text[@index] == "0"
          @index += 1; raise_invalid! if @text[@index]&.match?(/[0-9]/)
        elsif @text[@index]&.match?(/[1-9]/)
          @index += 1 while @text[@index]&.match?(/[0-9]/)
        else
          raise_invalid!
        end
        if @text[@index] == "."
          @index += 1; start_fraction = @index; @index += 1 while @text[@index]&.match?(/[0-9]/); raise_invalid! if start_fraction == @index
        end
        if %w[e E].include?(@text[@index])
          @index += 1; @index += 1 if %w[+ -].include?(@text[@index]); start_exp = @index
          @index += 1 while @text[@index]&.match?(/[0-9]/); raise_invalid! if start_exp == @index
        end
        raw = @text[start...@index]
        raise_invalid! unless raw.match?(NUMBER)
        @tokens[path] = raw if @paths.include?(path)
      end

      def literal(value)
        raise_invalid! unless @text[@index, value.length] == value
        @index += value.length
      end

      def skip
        @index += 1 while @index < @text.length && " \t\r\n".include?(@text[@index])
      end

      def raise_invalid!
        raise InvalidResponseError.new("ERPC returned an invalid NEAR response"), cause: nil
      end
    end
    private_constant :Scanner
  end

  # A hosted endpoint takes the key as a query, as the EVM chains do. Results keep every digit.
  class NearHttpTransport < EvmHttpTransport
    private

    def rpc_call(method, params = {})
      super(method, "params" => params["params"] || [])
    end

    def decode(text)
      ExactJson.parse(text)
    end
  end

  private_constant :NearTokenScanner, :NearHttpTransport
end
