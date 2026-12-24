# frozen_string_literal: true

module ERPC
  # What a request prints. A call without `.send` returns one, and nothing has been sent yet.
  # It has a `@transport`, and a `@method` or the `@calls` of a batch.
  module UnsentRequest
    # Leaves out the parameters and the path of the endpoint, which may hold a secret.
    def inspect
      methods = @calls ? @calls.grep(Hash).map { |call| call[:method] || call["method"] } : [@method]
      names = methods.compact.uniq.map { |method| method.to_s.inspect }
      names[3..] = ["..."] if names.length > 3
      endpoint = @transport.endpoint.to_s if @transport.respond_to?(:endpoint)
      target = " to #{URLs.origin(endpoint).inspect}" unless endpoint.nil? || endpoint.empty?
      "#<#{self.class}: call .send to send #{names.empty? ? "it" : names.join(", ")}#{target}>"
    end
    alias to_s inspect
  end

  private_constant :UnsentRequest
end
