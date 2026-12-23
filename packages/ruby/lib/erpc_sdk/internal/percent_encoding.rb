# frozen_string_literal: true

# Writes every byte as %XX, except the characters that RFC 3986 calls unreserved.

module ERPC
  module PercentEncoding
    def self.encode(text)
      encoded = text.b.gsub(/[^A-Za-z0-9_.~-]/n) { |byte| format("%%%02X", byte.ord) }
      encoded.force_encoding(Encoding::UTF_8)
    end
  end

  private_constant :PercentEncoding
end
