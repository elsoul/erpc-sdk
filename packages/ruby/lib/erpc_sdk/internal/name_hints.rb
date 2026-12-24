# frozen_string_literal: true

module ERPC
  # What an error adds for a name that an object does not have. Ruby does so itself, but only
  # for methods that are defined, and not for those of an RpcNamespace or of another object.
  module NameHints
    module_function

    # The nearest names, or none when Ruby runs without its `did_you_mean`.
    def near(name, names)
      defined?(DidYouMean::SpellChecker) ? DidYouMean::SpellChecker.new(dictionary: names).correct(name) : []
    end

    # For `method_missing`: raises Ruby's own error for an unknown method, with the names that
    # the caller may mean. It points at the line of the caller.
    def no_method(receiver, name, arguments, names)
      message = "undefined method '#{name}' for an instance of #{receiver.class}#{text(names)}"
      error = NoMethodError.new(message, name, arguments, receiver: receiver)
      error.set_backtrace(caller(2))
      raise error
    end

    # In the form of Ruby.
    def text(names)
      names.empty? ? "" : "\nDid you mean?  #{names.join("\n               ")}"
    end
  end

  # The client of a chain. The error for `erpc.solana.get_slot` says that it is `rpc.get_slot`.
  module ChainClient
    private

    def method_missing(name, *arguments)
      namespaces = is_a?(Struct) ? members : instance_variables.map { |variable| variable.to_s.delete_prefix("@") }
      owners = namespaces.select { |namespace| public_send(namespace).respond_to?(name) }
      return super if owners.empty?

      NameHints.no_method(self, name, arguments, owners.map { |namespace| "#{namespace}.#{name}" })
    end
  end

  private_constant :NameHints, :ChainClient
end
