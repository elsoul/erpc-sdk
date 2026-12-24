# frozen_string_literal: true

require_relative "test_helper"

# The block of a subscription while that one or the client ends. It runs on the thread that reads the
# connection.
class SubscriptionBlocksTest < Minitest::Test
  # In seconds. A call that waits for the time limit of the client takes longer than the test does.
  LIMIT = 60
  PATIENCE = 15
  RESULT = { "context" => { "slot" => 1 }, "value" => { "err" => nil } }.freeze

  # A node gives equal subscriptions the same id.
  class Node
    attr_reader :sent

    def initialize
      @sent = []
      @incoming = Queue.new
    end

    def write_text(text)
      id, method = JSON.parse(text).values_at("id", "method")
      @sent << method
      give("id" => id, "result" => method.end_with?("Unsubscribe") || 7)
    end

    def notify(value) = give("method" => "n", "params" => { "subscription" => 7, "result" => value })

    def read_message = @incoming.pop.tap { |message| raise message if message.is_a?(Exception) }

    def close = @incoming << ERPC::TransportError.new("closed")

    private

    def give(message) = @incoming << JSON.generate({ "jsonrpc" => "2.0" }.merge(message))
  end

  def setup
    connect
  end

  def teardown
    @go_on << true
    @client.close
  end

  def connect(limit: LIMIT)
    @node = Node.new
    @entered, @go_on = Array.new(2) { Queue.new }
    endpoint = ERPC::RpcEndpointConfig.new(http_url: "http://127.0.0.1/", websocket_url: "ws://127.0.0.1/")
    @client = ERPC::Client.new(solana_rpc: endpoint, timeout: limit, websocket_factory: ->(*) { @node })
    @subscriptions = @client.solana.subscriptions
  end

  # A block that runs until the test lets it go on.
  def long_block(&first)
    lambda do |_result|
      first&.call
      run_long
      @running = false
    end
  end

  def run_long
    @running = true
    @entered << true
    @go_on.pop
  end

  def with_an_equal_one(&block)
    @subscriptions.root_subscribe(&block).tap { @subscriptions.root_subscribe }
  end

  # The value of the call, and whether the block still runs when it has returned.
  def while_the_block_runs(&call)
    wait_for(@entered)
    calling = Thread.new { [call.call, @running] }
    calling.join(0.1) # Enough for a call that does not wait.
    @go_on << true
    assert calling.join(PATIENCE), "it still waits"
    calling.value
  end

  def wait_for(queue) = Timeout.timeout(PATIENCE) { queue.pop }

  def reader = @subscriptions.instance_variable_get(:@transport).instance_variable_get(:@reader)

  # In each case nothing is sent, so no answer tells that the block has ended.
  def test_the_block_does_not_run_any_more_when_unsubscribe_has_returned
    subscription = nil
    {
      "an equal one stays open" => lambda do
        subscription = with_an_equal_one(&long_block)
        @node.notify(1)
      end,
      "the server has ended it" => lambda do
        subscription = @subscriptions.signature_subscribe("s", &long_block)
        @node.notify(RESULT)
      end,
      "the block has ended it" => lambda do
        subscription = @subscriptions.root_subscribe(&long_block { subscription.unsubscribe })
        @node.notify(1)
      end,
      "the program has the result, and the block does not run yet" => lambda do
        subscription = with_an_equal_one { @running = false }
        after_use = [-> { run_long }]
        @subscriptions.instance_variable_get(:@mutex).define_singleton_method(:synchronize) do |&work|
          super(&work).tap { after_use.shift&.call }
        end
        @node.notify(1)
      end,
      "a transport of the caller" => lambda do
        transport = FakeWebSocketTransport.new(7)
        @subscriptions = ERPC::SolanaSubscriptions.new(transport)
        subscription = with_an_equal_one(&long_block)
        Thread.new { transport.notify(7, 1) }
      end
    }.each do |name, start|
      start.call
      assert_equal [true, false], while_the_block_runs { subscription.unsubscribe }, name
      teardown
      connect
    end
  end

  def test_unsubscribe_waits_for_the_block_until_the_time_limit
    @client.close
    connect(limit: 0.1)
    subscription = with_an_equal_one(&long_block)
    @node.notify(1)
    wait_for(@entered)
    assert_equal 0.1, assert_raises(ERPC::TimeoutError) { subscription.unsubscribe }.timeout
    assert_equal [1], subscription.to_a
  end

  def test_a_block_may_end_its_own_subscription_and_another_one
    answers = Queue.new
    both = Array.new(2) { @subscriptions.root_subscribe { answers << both.map(&:unsubscribe) } }
    @node.notify(1)
    assert_equal [true, true], wait_for(answers)
    assert_equal [[1], []], both.map(&:to_a)
    assert_equal %w[rootSubscribe rootSubscribe rootUnsubscribe], @node.sent
  end

  def test_close_waits_for_the_block_that_has_closed_the_client
    @subscriptions.root_subscribe(&long_block { @client.close })
    @node.notify(1)
    assert_equal [nil, false], while_the_block_runs { @client.close }
  end

  # Also when one of them fails.
  def test_the_blocks_run_in_the_order_in_which_the_program_has_given_them
    heard = Queue.new
    listen = ->(name) { ->(_) { heard << name and raise "It fails." } }
    subscriptions = @subscriptions
    @node.define_singleton_method(:write_text) do |text|
      subscriptions.on_notification(&listen.call("after #{@sent.size}"))
      super(text)
    end
    remove = subscriptions.on_notification(&listen.call("before"))
    2.times { |number| subscriptions.root_subscribe(&listen.call(number)) }
    @node.notify(1)
    assert_equal ["before", 0, "after 0", 1, "after 1"], Array.new(5) { wait_for(heard) }
    remove.call
    @node.notify(2)
    assert_equal [0, "after 0", 1, "after 1"], Array.new(4) { wait_for(heard) }
  end

  def test_no_block_starts_after_close
    heard = []
    2.times { @subscriptions.on_notification { heard << @client.close } }
    @subscriptions.root_subscribe
    @node.notify(1)
    assert reader.join(PATIENCE), "it still reads"
    assert_equal [nil], heard
  end
end
