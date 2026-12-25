# frozen_string_literal: true

require_relative "test_helper"

# What a program gets when its WebSocket connection is lost, and how it goes on with the next one.
class LostConnectionTest < Minitest::Test
  # A connection that answers a request when +answers+ has something for it.
  class Connection
    attr_reader :requests, :answers

    def initialize
      @requests = Queue.new
      @answers = Queue.new
      @incoming = Queue.new
    end

    def write_text(text)
      id = JSON.parse(text)["id"]
      Thread.new { give("id" => id, "result" => @answers.pop) }
      @requests << id
    end

    def give(message)
      @incoming << JSON.generate({ "jsonrpc" => "2.0" }.merge(message))
    end

    def read_message
      @incoming.pop.tap { |message| raise message if message.is_a?(Exception) }
    end

    def close
      @incoming << ERPC::TransportError.new("ERPC WebSocket connection closed")
    end
  end

  # Calls +after+ each time that a thread has released it.
  class WatchedMutex < Mutex
    attr_accessor :after

    def synchronize
      super.tap { after&.call }
    end
  end

  def teardown
    @transport&.close
  end

  def connect_to(*connections, timeout: 5)
    factory = ->(*) { connections.shift }
    @transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, timeout, connection_factory: factory)
    @mutex = @transport.instance_variable_set(:@mutex, WatchedMutex.new)
    @subscriptions = ERPC::SolanaSubscriptions.new(@transport)
  end

  def reader
    @transport.instance_variable_get(:@reader)
  end

  def wait_for(queue)
    Timeout.timeout(5) { queue.pop }
  end

  # The error of a request that gets no answer.
  def failure_of_a_request_to(connection)
    failed = Queue.new
    Thread.new do
      @transport.request("getSlot")
    rescue ERPC::Error => error
      failed << error.message
    end
    wait_for(connection.requests)
    failed
  end

  def assert_open(subscription, connection)
    connection.give("method" => "rootNotification", "params" => { "subscription" => subscription.id, "result" => 5 })
    assert_equal 5, subscription.next(timeout: 5)
  end

  # The program hears of the loss from its first subscription, and its next request is on the new
  # connection before the second subscription ends.
  def test_a_program_that_subscribes_again_after_a_loss_keeps_its_new_request
    lost, open = Array.new(2) { Connection.new }
    connect_to(lost, open)
    2.times { |id| lost.answers << id }
    first = @subscriptions.root_subscribe
    @transport.on_end { wait_for(open.requests) }
    second = @subscriptions.slot_subscribe
    again = Thread.new do
      assert_raises(ERPC::TransportError) { first.next(timeout: 5) }
      @subscriptions.root_subscribe
    end
    again.report_on_exception = false
    old_reader = reader
    lost.close
    assert old_reader.join(5)
    assert_raises(ERPC::TransportError) { second.next(timeout: 5) }
    open.answers << 7
    assert_open(again.value, open)
  end

  # Another thread subscribes as soon as the lost connection is given up.
  def test_a_subscription_of_the_next_connection_does_not_end_with_the_lost_one
    lost, open = Array.new(2) { Connection.new }
    connect_to(lost, open)
    [lost, open].each { |connection| connection.answers << 7 }
    old = @subscriptions.root_subscribe
    old_reader = reader
    again = nil
    @mutex.after = lambda do
      next unless old_reader.equal?(Thread.current)

      @mutex.after = nil
      again = Thread.new { @subscriptions.root_subscribe }.value
    end
    lost.close
    assert old_reader.join(5)
    assert_raises(ERPC::TransportError) { old.next(timeout: 5) }
    assert_open(again, open)
  end

  # The program connects again and unsubscribes before the other subscriptions have heard of the loss.
  def test_a_lost_subscription_sends_no_request_to_the_next_connection
    lost, open = Array.new(2) { Connection.new }
    connect_to(lost, open)
    [6, 7].each { |id| lost.answers << id }
    [8, true].each { |answer| open.answers << answer }
    second = nil
    heard = Queue.new
    @subscriptions.root_subscribe
    @transport.on_end do
      @subscriptions.root_subscribe
      heard << second.unsubscribe
    end
    second = @subscriptions.slot_subscribe
    lost.close
    assert_equal true, wait_for(heard)
    assert_equal 1, open.requests.size
    assert_empty second.to_a
  end

  # The connection is lost while the request to unsubscribe starts, and another thread connects again.
  def test_a_request_to_unsubscribe_does_not_go_to_the_next_connection
    lost, open = Array.new(2) { Connection.new }
    connect_to(lost, open)
    lost.answers << 7
    [8, true].each { |answer| open.answers << answer }
    subscription = @subscriptions.root_subscribe
    old_reader = reader
    @mutex.after = lambda do
      @mutex.after = nil
      lost.close
      old_reader.join(5)
      Thread.new { @subscriptions.root_subscribe }.value
    end
    assert_equal true, subscription.unsubscribe
    assert_equal 1, open.requests.size
  end

  # The next connection uses an id again, and the old subscription has not heard of the loss.
  def test_subscriptions_of_two_connections_are_different_although_they_have_the_same_id
    lost, open = Array.new(2) { Connection.new }
    connect_to(lost, open)
    [6, 7].each { |id| lost.answers << id }
    [7, true].each { |answer| open.answers << answer }
    heard = Queue.new
    @subscriptions.root_subscribe
    @transport.on_end do
      again = @subscriptions.slot_subscribe
      open.give("method" => "slotNotification", "params" => { "subscription" => 7, "result" => 5 })
      heard << again.next(timeout: 5) << again.unsubscribe
    end
    second = @subscriptions.slot_subscribe
    lost.close
    assert_equal [5, true], Array.new(2) { wait_for(heard) }
    assert_equal 2, open.requests.size
    assert_raises(ERPC::TransportError) { second.next(timeout: 5) }
  end

  # The lost connection gives a notification while the program subscribes.
  def test_a_subscription_of_the_next_connection_gets_nothing_from_the_lost_one
    lost, open = Array.new(2) { Connection.new }
    connect_to(lost, open)
    lost.answers << 6
    open.answers << 7
    @subscriptions.root_subscribe
    old_reader = reader
    @transport.define_singleton_method(:request) do |*call, &on_result|
      lost.give("method" => "slotNotification", "params" => { "subscription" => 7, "result" => 4 })
      lost.close
      old_reader.join(5)
      super(*call, &on_result)
    end
    assert_open(@subscriptions.slot_subscribe, open)
  end

  # A program that hears of the loss may take long to connect again.
  def test_a_waiting_request_fails_before_a_subscription_ends
    lost = Connection.new
    connect_to(lost)
    failed = failure_of_a_request_to(lost)
    heard = Queue.new
    @transport.on_end { heard << wait_for(failed) }
    lost.close
    assert_equal "ERPC WebSocket connection closed", wait_for(heard)
  end

  # The server answers +close+ with a code. That is not why the connection has ended.
  def test_a_waiting_request_fails_when_the_client_is_closed
    open = Connection.new
    open.define_singleton_method(:close) { @incoming << ERPC::TransportError.new("closed with code 1000", close_code: 1000) }
    connect_to(open)
    failed = failure_of_a_request_to(open)
    @transport.close
    assert_equal "ERPC WebSocket connection closed", wait_for(failed)
  end

  def test_a_request_hears_of_a_loss_that_comes_right_after_its_connection
    connect_to(Connection.new.tap(&:close), timeout: 1)
    @mutex.after = -> { reader.join(5) unless reader.nil? || reader.equal?(Thread.current) }
    error = assert_raises(ERPC::TransportError) { @transport.request("getSlot") }
    assert_equal "ERPC WebSocket connection closed", error.message
  end
end
