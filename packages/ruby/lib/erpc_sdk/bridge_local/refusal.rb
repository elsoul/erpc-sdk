# frozen_string_literal: true

# A refusal that the caller can do something about.

module ERPC
  module MayanSwiftV2BridgeLocal
    # Says why. The step that catches it adds its own code.
    class Refusal < StandardError
      attr_reader :reason

      def initialize(reason)
        @reason = reason
        super
      end
    end

    module_function

    def refuse!(reason)
      raise Refusal.new(reason)
    end

    # Ends a step: with a bridge error as it is, or with the code of the step.
    def fail_step(error, code)
      raise error if error.is_a?(BridgeError)

      raise BridgeError.new(code, nil, error.is_a?(Refusal) ? error.reason : nil), cause: nil
    end

    private_constant :Refusal
    private_class_method :refuse!, :fail_step
  end
end
