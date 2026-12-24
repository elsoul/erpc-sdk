# frozen_string_literal: true

require_relative "test_helper"

class MissingKeyTest < Minitest::Test
  PAGE = "https://dashboard.erpc.global/en/user/settings"
  HELP = "create an RPC key at #{PAGE}/rpc-keys, or set the endpoint of your own node, such as solana_rpc"

  def test_the_error_for_a_missing_key_says_where_to_create_one
    [{ api_key: nil }, { api_key: "" }, { api_key: " " }, {}, { http_adapter: nil, websocket_factory: nil }].each do |options|
      error = assert_raises(ERPC::ConfigError) { ERPC::Client.new(**options) }
      assert_equal "api_key must not be empty; #{HELP}", error.message
    end
    error = assert_raises(ERPC::ConfigError) { ERPC::CloudClientConfig.new(access_token: " ") }
    assert_equal "access_token must not be empty; create an API key at #{PAGE}/api-keys", error.message
  end

  # Never the key itself.
  def test_the_error_for_a_key_without_its_name_says_how_to_pass_it
    text = "pass the key by name: ERPC::Client.new(api_key: ENV.fetch(\"ERPC_API_KEY\")); #{HELP}"
    ["the-key", nil, { api_key: "the-key" }].product([{}, { timeout: 3 }]).each do |key, options|
      assert_equal text, assert_raises(ERPC::ConfigError) { ERPC::Client.new(key, **options) }.message
      assert_equal text, assert_raises(ERPC::ConfigError) { ERPC.create_client(key, **options) }.message
    end

    text = "pass the key in a configuration: ERPC::CloudClient.new(ERPC::CloudClientConfig.new(" \
           "access_token: ENV.fetch(\"ERPC_ACCOUNT_KEY\"))); create an API key at #{PAGE}/api-keys"
    ["the-key", nil, { access_token: "the-key" }].each do |key|
      assert_equal text, assert_raises(ERPC::ConfigError) { ERPC::CloudClient.new(key) }.message
      assert_equal text, assert_raises(ERPC::ConfigError) { ERPC.create_cloud_client(key) }.message
    end
  end

  def test_a_configuration_can_be_an_object_of_the_caller
    node = ERPC::RpcEndpointConfig.new(http_url: "https://node.example")
    text = '#<ERPC::PendingRpcRequest: call .send to send "getSlot" to "https://node.example/">'
    own_objects(ERPC::ClientConfig.new(solana_rpc: node)).each do |config|
      [ERPC::Client.new(config), ERPC.create_client(config)].each do |client|
        assert_equal text, client.solana.rpc.get_slot.inspect
      ensure
        client&.close
      end
    end

    own_objects(ERPC::CloudClientConfig.new(access_token: "the-key")).each do |config|
      assert_instance_of ERPC::CloudClient, ERPC::CloudClient.new(config)
    end
  end

  # Like the settings of Rails: an extension of Hash that gives its values as methods.
  class Settings < Hash
    def method_missing(name) = fetch(name)
  end

  private

  def own_objects(config)
    values = config.class.public_instance_methods(false).to_h { |name| [name, config.public_send(name)] }
    [CallForwarder.new(config), Settings[values]]
  end
end
