# frozen_string_literal: true

module ERPC
  # The headers of one request. The case of a name does not matter in HTTP, so of the headers
  # that share a name only the last is sent. The SDK puts its own after those of the caller.
  module RequestHeaders
    def self.merge(caller, own)
      [*caller, *own].to_h { |name, value| [name.to_s.downcase, [name, value]] }.values.to_h
    end
  end

  private_constant :RequestHeaders
end
