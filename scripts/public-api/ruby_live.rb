# frozen_string_literal: true

# What a user meets on a client that is built, but never reaches the network.
class LiveSurface
  def initialize(surface)
    @surface = surface
    failures = @failures = [IOError.new("the network is not used")]
    connect = ->(*) { raise failures.last }
    # Where a connection of Ruby's standard library starts. In Ruby 3.1.2, Net::HTTP calls Socket.tcp.
    { TCPSocket => %i[open new], Socket => %i[tcp] }.each do |socket, names|
      socket.singleton_class.prepend(Module.new { names.each { |name| define_method(name, &connect) } })
    end
  end

  def describe
    config = ERPC::ClientConfig.new(api_key: "example-key")
    cloud = ERPC::CloudClientConfig.new(access_token: "example-token")
    [config, ERPC::Client.new(config), cloud, ERPC::CloudClient.new(cloud), ERPC::MayanSwiftV2BridgeClient.new].each do |root|
      walk("#{@surface.type(root)}.new", root) do |path, object|
        @surface.add("#{path} -> #{@surface.type(object)}")
        describe_answered_methods(path, object)
      end
    end
    describe_unconfigured
    describe_transport_errors
    describe_sui_messages
  end

  private

  # Yields each object that public readers lead to.
  def walk(path, object, &block)
    yield(path, object)
    return unless gem_module?(object.class)

    readers = object.is_a?(Struct) ? object.members : own_methods(object).select { |name| object.instance_variable_defined?("@#{name}") }
    readers.each { |name| walk("#{path}.#{name}", object.public_send(name), &block) if object.method(name).arity.zero? }
  end

  def own_methods(object)
    object.public_methods.grep(/\A\w+\z/).select { |name| gem_module?(object.method(name).owner) } - %i[close method_missing]
  end

  # The methods that exist only because `method_missing` answers them.
  def describe_answered_methods(path, object)
    return unless object.respond_to?(:method_missing)

    lists = object.instance_variables.map { |name| object.instance_variable_get(name) }
    lists += ERPC.constants.grep(/_METHODS\z/).map { |name| ERPC.const_get(name) }
    names = lists.grep(Enumerable).flat_map { |list| list.is_a?(Hash) ? list.keys : list.to_a }.grep(String)
    names |= names.map { |name| name.split(".").last.to_s }
    names |= names.map { |name| name.gsub(/(?<=[a-z0-9])(?=[A-Z])/, "_").downcase }
    names.select { |name| object.respond_to?(name) && !object.class.method_defined?(name) }.each do |name|
      # The call only builds a request. A method with named parameters refuses two arguments.
      parameters = (object.public_send(name, 1, 2) && "*params") rescue "params = nil"
      @surface.add("#{path}.#{name}(#{parameters})")
    end
  end

  # Two clients, so that each part of the client is without an endpoint in one of them.
  def describe_unconfigured
    endpoint = ERPC::RpcEndpointConfig.new(http_url: "https://example.invalid")
    %i[solana_rpc near_rpc].each do |option|
      walk("ERPC::Client.new", ERPC::Client.new(ERPC::ClientConfig.new(option => endpoint))) do |path, object|
        namespace = unconfigured_namespace(object) if gem_module?(object.class)
        @surface.add("ERPC::NotConfiguredError#namespace is #{namespace.dump} for #{path}") if namespace
      end
    end
  end

  def unconfigured_namespace(object)
    own_methods(object).sort.each do |name|
      method = object.method(name)
      result = method.call(*Array.new(method.parameters.count { |kind, _| kind == :req }, "x"))
      result.send if gem_module?(result.class) && gem_module?(result.method(:send).owner)
    rescue ERPC::NotConfiguredError => error
      return error.namespace
    rescue StandardError
      next # The arguments are not valid for this method; another one will do.
    end
    nil
  end

  def describe_transport_errors
    causes = Errno.constants.map { |name| Errno.const_get(name) }.uniq
    causes += [SocketError, EOFError, IOError, Zlib::Error, OpenSSL::SSL::SSLError, Net::ProtocolError, Net::HTTPBadResponse,
              Net::HTTPHeaderSyntaxError, Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout]
    (causes.map(&:new) << OpenSSL::SSL::SSLError.new("unexpected eof")).each do |cause|
      @failures << cause
      ERPC::NetHttpAdapter.new.request(method: :get, url: "https://example.invalid/", headers: {})
    rescue ERPC::TransportError => error
      # Which system errors exist depends on the machine, so only those with a reason are printed.
      next if error.reason.nil? && cause.is_a?(SystemCallError)

      label = cause.message.include?("eof") ? "#{cause.class} (unexpected eof)" : cause.class
      @surface.add("#{@surface.type(error)}#reason is #{error.reason.inspect} for #{label}: #{error.message.dump}")
    end
  end

  # Sui requests and responses are Hashes. Their fields are in a table beside the module of the methods.
  def describe_sui_messages
    tables = Object.const_get(real_name(ERPC::SuiGrpcWebClient.instance_method(:get_checkpoint).owner).rpartition("::").first)
    client = "ERPC::SuiGrpcWebClient"
    tables::CALLS.each { |name, (_, request, response)| @surface.add("#{client}##{name} takes #{request}, returns #{response}") }
    tables::ENUMS.each { |name, values| values.each_key { |value| @surface.add("#{client} enum #{name} includes #{value.dump}") } }
    tables::MESSAGES.each do |message, fields|
      fields.each_value do |name, type, reference, form|
        form = "oneof #{form}" if form.is_a?(String)
        @surface.add("#{client} message #{message}.#{name}: #{[reference || type, form].compact.join(' ')}")
      end
    end
  end
end
