# frozen_string_literal: true

require "base64"
require "pp"

require_relative "test_helper"

# Some endpoints of a configuration may be a URL such as https://name:password@host/.
# Nothing that a program can print shows the name or the password.
class EndpointLoginTest < Minitest::Test
  LOGIN = "al%69ce:p%40ss%2Fword" # alice, with an escape that is not needed
  URL = "https://#{LOGIN}@gateway.example/tenant"
  # What an endpoint may say of the login: each part, and the header with both.
  WORDS = "alice, p@ss/word, p%40ss%2Fword, #{LOGIN}, Basic #{Base64.strict_encode64("alice:p@ss/word")}"
  HIDDEN = "[REDACTED], [REDACTED], [REDACTED], [REDACTED]:[REDACTED], Basic [REDACTED]"
  # Bitcoin refuses such an `endpoint`, unless it has an endpoint of its own.
  OPTIONS = {
    api_key: "key", endpoint: URL, avalanche_endpoint: URL, account_endpoint: URL, user_endpoint: URL,
    bitcoin_rpc: ERPC::RpcEndpointConfig.new(http_url: "https://bitcoin.example/")
  }.freeze

  # Refuses the first request that it gets.
  class Socket
    def initialize
      @answers = Queue.new
    end

    def write_text(text)
      error = { "code" => -1, "message" => WORDS }
      @answers << JSON.generate("jsonrpc" => "2.0", "id" => JSON.parse(text).fetch("id"), "error" => error)
    end

    def read_message
      @answers.pop || raise(ERPC::TransportError, "closed")
    end

    def close
      @answers.close
    end
  end

  def setup
    @sent = []
    refuse = lambda do |request|
      @sent << request.fetch(:url)
      ERPC::HttpResponse.new(status: 403, body: JSON.generate("message" => WORDS))
    end
    open = lambda do |url, _timeout|
      @sent << url
      Socket.new
    end
    adapter = FakeHttpAdapter.new(&refuse)
    @client = ERPC::Client.new(**OPTIONS, http_adapter: adapter, websocket_factory: open)
    config = ERPC::CloudClientConfig.new(access_token: "token", endpoint: URL)
    @cloud = ERPC::CloudClient.new(config, http_adapter: adapter)
  end

  def teardown
    @client.close
  end

  def test_an_error_does_not_show_the_login_that_the_endpoint_repeats
    calls = [@client.solana, @client.ethereum, @client.avalanche].flat_map do |chain|
      [-> { chain.rpc.raw("a").send }, -> { chain.subscriptions.raw("a") }]
    end
    calls << -> { @client.avalanche.p_chain.get_height.send } << -> { @client.account.get_token_balance }
    calls << -> { @client.usage.get_monthly_api_key_usage } << -> { @cloud.usage.get_monthly_api_key_usage }
    calls.each do |call|
      error = assert_raises(ERPC::Error, &call)
      assert_equal HIDDEN, error.message.delete_prefix("ERPC returned HTTP status 403: ")
    end
    # The adapter gets the URL of an RPC endpoint as the caller wrote it. The REST APIs take a key instead.
    with_login, without = @sent.partition { |url| url.include?("//#{LOGIN}@gateway.example/tenant") }
    assert_equal [7, 3], [with_login.length, without.length]
  end

  # The header has a colon after the name also when the URL has no password.
  def test_an_error_does_not_show_a_user_name_that_has_no_password
    refusal = JSON.generate("message" => "alice, Basic #{Base64.strict_encode64("alice:")}")
    adapter = FakeHttpAdapter.new { ERPC::HttpResponse.new(status: 403, body: refusal) }
    client = ERPC::Client.new(api_key: "key", avalanche_endpoint: "https://alice@gateway.example/", http_adapter: adapter)
    error = assert_raises(ERPC::HttpError) { client.avalanche.p_chain.get_height.send }
    assert_equal "ERPC returned HTTP status 403: [REDACTED], Basic [REDACTED]", error.message
  end

  def test_a_client_does_not_show_the_login_of_its_endpoints
    assert_equal "https://gateway.example/tenant", @client.solana.rpc.endpoint
    assert_equal "https://gateway.example/tenant/ava", @client.avalanche.p_chain.endpoint
    assert_equal "wss://gateway.example/tenant/eth", @client.ethereum.subscriptions.endpoint
    configs = [ERPC::ClientConfig.new(**OPTIONS), ERPC::CloudClientConfig.new(access_token: "token", endpoint: URL)]
    [@client, @cloud, *configs].each do |value|
      [value.inspect, value.pretty_inspect].each do |text|
        assert_includes text, "gateway.example"
        refute_match(/al(i|%69)ce|p%40ss/, text)
      end
    end
  end
end
