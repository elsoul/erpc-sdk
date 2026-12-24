# frozen_string_literal: true

require_relative "test_helper"

# The Solana subscriptions with a name of their own, and the end of the one for a signature.
# The cases are the same in all five languages.
class SolanaSubscriptionsTest < Minitest::Test
  CASES = JSON.parse(File.read(File.expand_path("../../../registry/fixtures/solana-subscription-cases.json", __dir__))).fetch("cases").freeze
  RECEIVED = { "context" => { "slot" => 1 }, "value" => "receivedSignature" }.freeze
  RESULT = { "context" => { "slot" => 1 }, "value" => { "err" => nil } }.freeze
  ID = 7

  UNKNOWN = { "error" => { "code" => -32_602, "message" => "Invalid subscription id." } }.freeze

  # A connection to a Solana node. The node gives its notifications before its answers, or right
  # after the answer to subscribing. +unsubscribed+ is its answer to unsubscribing, nil when the
  # connection ends instead.
  class Node
    attr_reader :sent

    def initialize(before: [], with: [], before_unsubscribed: [], unsubscribed: { "result" => true })
      @before = before
      @with = with
      @before_unsubscribed = before_unsubscribed
      @unsubscribed = unsubscribed
      @sent = []
      @incoming = Queue.new
    end

    def write_text(text)
      id, method, params = JSON.parse(text).values_at("id", "method", "params")
      @sent << [method, params]
      if method.end_with?("Unsubscribe")
        notify(*@before_unsubscribed)
        @unsubscribed ? give(@unsubscribed.merge("id" => id)) : close
      else
        notify(*@before)
        give("id" => id, "result" => ID)
        notify(*@with)
      end
    end

    def notify(*values)
      values.each { |value| give("method" => "notification", "params" => { "subscription" => ID, "result" => value }) }
    end

    def read_message
      @incoming.pop.tap { |message| raise message if message.is_a?(Exception) }
    end

    def close
      @incoming << ERPC::TransportError.new("closed")
    end

    private

    def give(message)
      @incoming << JSON.generate({ "jsonrpc" => "2.0" }.merge(message))
    end
  end

  def teardown
    @transport&.close
  end

  def test_the_shared_cases
    CASES.product(%i[before with after]).each do |shared, order|
      name = "#{shared.fetch("caseId")} #{order} the answer"
      notifications = shared.fetch("notifications")
      ends = shared.fetch("ends", false)
      node = node_with(notifications, order, unsubscribed: ends ? UNKNOWN : { "result" => true })
      listened = []
      subscription = subscriptions(node).public_send(
        shared.fetch("subscribe").gsub(/[A-Z]/) { |letter| "_#{letter.downcase}" }, *shared.fetch("call").values
      ) { |value| listened << value }
      node.notify(*notifications) if order == :after
      received = Array.new(shared.fetch("delivered")) { subscription.next(timeout: 5) }
      received.concat(subscription.to_a) if ends
      assert_equal notifications, received, name
      assert_equal true, subscription.unsubscribe, name
      assert_empty subscription.to_a, name
      # The block runs on another thread, which ends now.
      @transport.close
      assert_equal notifications, listened, name
      expected = [[shared.fetch("subscribe"), shared.fetch("params")]]
      expected << [shared.fetch("unsubscribe"), [ID]] unless ends
      assert_equal expected, node.sent, name
    end
  end

  def test_only_the_result_of_a_transaction_ends_its_subscription
    other = { "context" => { "slot" => 1 }, "value" => { "stage" => "new" } }
    cases = [[[RECEIVED, RESULT, RESULT], 2], [[other, RESULT, :lost], 2], [[RECEIVED, :lost], 1]]
    cases.product(%i[before with after]).each do |(events, delivered), order|
      name = "#{events} #{order} the answer"
      values = events - [:lost]
      node = node_with(values, order, unsubscribed: UNKNOWN)
      listened = []
      subscription = subscriptions(node).signature_subscribe("s") do |value|
        listened << value
        raise "A block that fails changes nothing."
      end
      node.notify(*values) if order == :after
      node.close if events.last == :lost
      received = Array.new(delivered) { subscription.next(timeout: 5) }
      assert_raises(delivered == 1 ? ERPC::TransportError : StopIteration, name) { subscription.next(timeout: 5) }
      @transport.close
      assert_equal [events.first(delivered)] * 2, [received, listened], name
      assert_equal true, subscription.unsubscribe, name
      assert_equal 1, node.sent.length, name
    end
  end

  def test_a_subscription_gets_only_what_arrives_after_its_own_request
    node = Node.new(before: [1])
    roots = subscriptions(node)
    first = roots.root_subscribe
    node.notify(2)
    assert_equal [1, 2], [first.next(timeout: 5), first.next(timeout: 5)]
    # The node gives an equal subscription the same id.
    second = roots.root_subscribe
    node.notify(3)
    [first, second].each { |roots_of| assert_equal [1, 3], [roots_of.next(timeout: 5), roots_of.next(timeout: 5)] }
  end

  # The node then answers with an error or false, or the connection ends before the answer.
  def test_unsubscribing_when_the_result_arrives_in_that_moment
    [UNKNOWN, { "result" => false }, nil].each do |answer|
      node = Node.new(before_unsubscribed: [RESULT], unsubscribed: answer)
      subscription = subscriptions(node).signature_subscribe("s")
      assert_equal true, subscription.unsubscribe, answer
      assert_equal [RESULT], subscription.to_a, answer
      assert_equal 2, node.sent.length, answer
    end
  end

  def test_an_answer_of_false_leaves_the_subscription_open
    node = Node.new(unsubscribed: { "result" => false })
    subscription = subscriptions(node).signature_subscribe("s")
    assert_equal false, subscription.unsubscribe
    node.notify(RESULT)
    assert_equal [RESULT], subscription.to_a
  end

  def test_unsubscribing_raises_when_the_connection_is_lost_in_that_moment
    subscription = subscriptions(Node.new(unsubscribed: nil)).signature_subscribe("s")
    assert_raises(ERPC::TransportError) { subscription.unsubscribe }
    assert_raises(ERPC::TransportError) { subscription.next(timeout: 5) }
  end

  def test_unsubscribing_succeeds_when_the_program_closes_in_that_moment
    from_another_thread = ->(_node) { Thread.new { @transport.close } }
    from_the_block = ->(node) { node.notify(1) }
    [from_another_thread, from_the_block].each do |close|
      roots = subscriptions(node = Node.new)
      # Without an order, the request would now fail before the subscription hears of its end.
      @transport.on_end { sleep(0.05) }
      subscription = roots.root_subscribe { @transport.close }
      node.define_singleton_method(:write_text) { |_text| close.call(self) }
      assert_equal true, subscription.unsubscribe
    end
  end

  def test_an_error_of_the_server_while_unsubscribing_is_raised
    node = Node.new(with: [RECEIVED], unsubscribed: UNKNOWN)
    subscription = subscriptions(node).signature_subscribe("s")
    assert_raises(ERPC::JsonRpcError) { subscription.unsubscribe }
    assert_equal ["signatureUnsubscribe", [ID]], node.sent.last
  end

  def test_the_options_of_a_transaction_subscription_are_sent
    node = Node.new
    subscriptions(node).transaction_subscribe({ "failed" => false }, { "commitment" => "processed" })
    assert_equal [["transactionSubscribe", [{ "failed" => false }, { "commitment" => "processed" }]]], node.sent
  end

  def test_a_raw_subscription_does_not_end_by_itself
    node = Node.new(with: [RESULT], unsubscribed: UNKNOWN)
    subscription = subscriptions(node).raw_subscribe("signatureSubscribe", ["s"], "signatureUnsubscribe")
    assert_equal RESULT, subscription.next(timeout: 5)
    assert_raises(ERPC::TimeoutError) { subscription.next(timeout: 0.01) }
    assert_raises(ERPC::JsonRpcError) { subscription.unsubscribe }
  end

  def test_a_block_may_wait_until_the_program_has_its_subscription
    returned = Queue.new
    heard = Queue.new
    subscription = subscriptions(Node.new(before: [RESULT]), timeout: 1).signature_subscribe("s") { heard << returned.pop }
    returned << subscription.id
    assert_equal ID, Timeout.timeout(5) { heard.pop }
  end

  def test_a_transport_that_does_not_call_its_block_with_the_answer
    transport = FakeWebSocketTransport.new(ID)
    transport.define_singleton_method(:request) { |*call| super(*call).tap { notify(ID, RESULT) } }
    heard = []
    subscription = ERPC::SolanaSubscriptions.new(transport).signature_subscribe("s") { |value| heard << value }
    assert_equal [[RESULT], [RESULT]], [subscription.to_a, heard]
  end

  private

  def node_with(notifications, order, **options)
    order == :after ? Node.new(**options) : Node.new(order => notifications, **options)
  end

  def subscriptions(node, timeout: 5)
    @transport&.close
    @transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, timeout, connection_factory: ->(*) { node })
    ERPC::SolanaSubscriptions.new(@transport)
  end
end
