# frozen_string_literal: true

# Base58, the text form of Solana addresses, signatures and hashes.

module ERPC
  # Callers check the length and raise their own error.
  module Base58
    ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    INDEX = ALPHABET.each_char.with_index.to_h.freeze
    TEXT = /\A[#{ALPHABET}]*\z/.freeze
    BYTES = ALPHABET.bytes.freeze
    VALUES = BYTES.each_with_index.to_h.freeze
    # A group of this many digits fits in a machine word. The slow arithmetic on
    # the whole number is then needed once for each group, not for each digit.
    GROUP = 10

    module_function

    def text?(value)
      value.ascii_only? && TEXT.match?(value)
    end

    def decode(text)
      number = text.each_byte.each_slice(GROUP).inject(0) do |whole, digits|
        whole * 58**digits.length + digits.inject(0) { |group, digit| group * 58 + VALUES.fetch(digit) }
      end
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
      number = bytes.unpack1("H*").to_i(16)
      digits = []
      while number.positive?
        number, group = number.divmod(58**GROUP)
        GROUP.times do
          digits << BYTES[group % 58]
          group /= 58
          break if group.zero? && number.zero?
        end
      end
      leading = bytes.bytes.take_while(&:zero?).length
      ("1" * leading) + digits.reverse.pack("U*")
    end
  end

  private_constant :Base58
end
