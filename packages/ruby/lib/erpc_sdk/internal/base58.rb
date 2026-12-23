# frozen_string_literal: true

# Base58, the text form of Solana addresses, signatures and hashes.

module ERPC
  # Callers check the length and raise their own error.
  module Base58
    ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    INDEX = ALPHABET.each_char.with_index.to_h.freeze

    module_function

    def text?(value)
      value.each_char.all? { |char| INDEX.key?(char) }
    end

    def decode(text)
      number = 0
      text.each_char { |char| number = number * 58 + INDEX.fetch(char) }
      raw = if number.zero?
              "".b
            else
              hex = number.to_s(16)
              hex = "0#{hex}" if hex.length.odd?
              [hex].pack("H*")
            end
      leading = text[/\A1*/].to_s.length
      ("\0".b * leading) + raw
    end

    def encode(bytes)
      number = bytes.empty? ? 0 : bytes.unpack1("H*").to_i(16)
      result = +""
      while number.positive?
        number, remainder = number.divmod(58)
        result << ALPHABET[remainder]
      end
      leading = bytes.bytes.take_while(&:zero?).length
      ("1" * leading) + result.reverse
    end
  end

  private_constant :Base58
end
