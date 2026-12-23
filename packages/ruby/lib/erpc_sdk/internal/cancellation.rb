# frozen_string_literal: true

# Whether the caller has cancelled an operation.

module ERPC
  module Cancellation
    # `options` is a Hash with `cancelled` or `aborted`, or an object that
    # answers `cancelled?` or `aborted?`.
    def self.requested?(options)
      if options.is_a?(Hash)
        options[:cancelled] || options["cancelled"] || options[:aborted] || options["aborted"]
      elsif options.respond_to?(:cancelled?)
        options.cancelled?
      elsif options.respond_to?(:aborted?)
        options.aborted?
      end
    end
  end

  private_constant :Cancellation
end
