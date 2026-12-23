# frozen_string_literal: true

require "strscan"

module ERPC
  # Reads the tokens of one JSON text, from front to back, and accepts only what
  # RFC 8259 allows. JSON.parse also takes comments and unknown escapes.
  #
  # Ruby can need 48 bytes of memory for each character that a repeated pattern
  # matches. An answer may hold megabytes of text or white space, so for these two
  # this class searches for the character that ends the run.
  class JsonTokens
    Invalid = Class.new(StandardError)

    # What the first byte of a token says about it.
    KINDS = {
      "{" => :object, "}" => :end_of_object, "[" => :array, "]" => :end_of_array, "," => :comma, ":" => :colon,
      '"' => :string, "-" => :number, "t" => :literal, "f" => :literal, "n" => :literal
    }.merge(("0".."9").to_h { |digit| [digit, :number] }).transform_keys(&:ord).freeze
    SPACE = " ".ord
    QUOTE = '"'.ord
    BACKSLASH = "\\".ord

    AFTER_SPACE = /[^ \t\r\n]/.freeze
    AFTER_NUMBER = /[^-+.0-9Ee]/.freeze
    STOP_IN_STRING = /["\\\x00-\x1f]/.freeze
    ESCAPE = %r{["\\/bfnrt]|u[0-9A-Fa-f]{4}}.freeze
    LITERAL = /true|false|null/.freeze
    NUMBER = /\G-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.freeze

    def initialize(text)
      @text = text
      @scanner = StringScanner.new(text)
    end

    # The kind of the next token, or nil at the end of the text.
    def next_kind
      byte = @text.getbyte(@scanner.pos)
      if byte && byte <= SPACE
        @scanner.pos += run_before(AFTER_SPACE)
        byte = @text.getbyte(@scanner.pos)
      end
      byte && KINDS.fetch(byte, :unknown)
    end

    # In bytes. After next_kind it is the position of the next token.
    def position
      @scanner.pos
    end

    # The text from a position up to here, as written.
    def since(start)
      @text.byteslice(start, @scanner.pos - start)
    end

    # Passes over a bracket, a comma, or a colon.
    def pass_mark
      @scanner.pos += 1
    end

    # Passes over a string. Returns whether it holds an escape.
    def pass_string
      escaped = false
      @scanner.pos += 1
      while @scanner.skip_until(STOP_IN_STRING)
        last = @text.getbyte(@scanner.pos - 1)
        return escaped if last == QUOTE
        break unless last == BACKSLASH && @scanner.skip(ESCAPE)

        escaped = true
      end
      raise Invalid
    end

    # true, false, or null, as written.
    def literal
      @scanner.scan(LITERAL) || raise(Invalid)
    end

    # A number, as written.
    def number(longest: nil)
      raise Invalid if longest && run_before(AFTER_NUMBER) > longest

      @scanner.scan(NUMBER) || raise(Invalid)
    end

    private

    # How many bytes there are before the character that ends a run.
    def run_before(character)
      found = @scanner.exist?(character)
      found ? found - @scanner.matched_size : @scanner.rest_size
    end
  end

  private_constant :JsonTokens
end
