# frozen_string_literal: true

require_relative "test_helper"

# A client that is made from the options of its configuration.
class ClientOptionsTest < Minitest::Test
  OPTIONS = {
    api_key: "erpc-test-credential", endpoint: "https://example.test", timeout: 7, headers: { "X-Team" => "one" }
  }.freeze

  class Named < ERPC::Client; end

  class Own < ERPC::Client
    attr_reader :given

    def initialize(first = nil, second = nil, api_key: nil, &block)
      super(ERPC::ClientConfig.new(api_key: "own"))
      @given = [first, second, api_key, block&.call]
    end
  end

  def slot_request(*arguments, on: ERPC::Client, **options)
    adapter = FakeHttpAdapter.new { ERPC::HttpResponse.new(status: 200, body: '{"jsonrpc":"2.0","id":1,"result":7}') }
    client = on.new(*arguments, http_adapter: adapter, **options)
    assert_instance_of on, client
    assert_equal 7, client.solana.rpc.get_slot.send
    adapter.requests.fetch(0)
  end

  def test_the_options_make_the_same_client_as_a_configuration
    configured = slot_request(ERPC::ClientConfig.new(**OPTIONS))
    assert_includes configured.fetch(:url), OPTIONS.fetch(:api_key)
    assert_equal ["one", 7.0], [configured.fetch(:headers).fetch("X-Team"), configured.fetch(:timeout)]
    assert_equal configured, slot_request(**OPTIONS)
    assert_equal configured, slot_request(on: Named, **OPTIONS)

    client = ERPC::Client.new(**OPTIONS, websocket_factory: ->(*) { raise ERPC::TransportError, "from the factory" })
    error = assert_raises(ERPC::TransportError) { client.solana.subscriptions.slot_subscribe {} }
    assert_equal "from the factory", error.message
  end

  def test_a_wrong_option_gives_the_error_of_the_configuration
    [{ api_key: "k", timeout: 0 }, { api_key: "k", solana_rpc: "https://node.example" }].each do |options|
      expected = assert_raises(ERPC::ConfigError) { ERPC::ClientConfig.new(**options) }
      assert_equal expected.message, assert_raises(ERPC::ConfigError) { ERPC::Client.new(**options) }.message
    end
    assert_match(/unknown keyword: :api_kye/, assert_raises(ArgumentError) { ERPC::Client.new(api_kye: "k") }.message)
  end

  def test_other_calls_give_the_same_errors_as_before
    config = ERPC::ClientConfig.new(api_key: "k")
    assert_equal "unknown keyword: :timeout", assert_raises(ArgumentError) { ERPC::Client.new(config, timeout: 1) }.message
    assert_match(/given 2, expected 1/, assert_raises(ArgumentError) { ERPC::Client.new(config, config) }.message)
  end

  def test_a_subclass_with_its_own_constructor_gets_what_the_caller_passes
    assert_equal [nil, nil, "k", nil], Own.new(api_key: "k").given
    assert_equal [1, 2, "k", 3], Own.new(1, 2, api_key: "k") { 3 }.given
    assert_equal [{ api_key: "k" }, nil, nil, nil], Own.new({ api_key: "k" }).given
  end
end
