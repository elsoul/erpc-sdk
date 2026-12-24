# frozen_string_literal: true

require "minitest/mock"

require_relative "subscription_node"

class EqualSubscriptionsTest < Minitest::Test
  include SubscriptionNode

  def test_one_of_two_equal_subscriptions_ends_without_the_other
    heard = []
    first = @subscriptions.root_subscribe { |root| heard << root }
    second = @subscriptions.root_subscribe
    assert_equal first.id, second.id

    assert_equal true, first.unsubscribe
    assert_empty first.to_a
    node.notify(second.id, 5)
    assert_equal 5, second.next(timeout: 5)
    assert_empty heard

    assert_equal true, second.unsubscribe
    assert_empty second.to_a
    assert_equal %w[rootSubscribe rootSubscribe rootUnsubscribe], node.sent
    assert_empty node.known
  end

  # A program may have several of these objects.
  def test_equal_subscriptions_of_two_objects_end_one_by_one
    first, second = [@subscriptions, ERPC::SolanaSubscriptions.new(@transport)].map(&:root_subscribe)
    assert_equal true, first.unsubscribe
    node.notify(second.id, 5)
    assert_equal 5, second.next(timeout: 5)
    assert_equal true, second.unsubscribe
    assert_equal %w[rootSubscribe rootSubscribe rootUnsubscribe], node.sent
  end

  def test_subscriptions_with_ids_of_their_own_end_one_by_one
    first, second = Array.new(2) { @subscriptions.slot_subscribe }
    assert_equal [true, true], [first.unsubscribe, second.unsubscribe]
    assert_equal %w[slotSubscribe slotSubscribe slotUnsubscribe slotUnsubscribe], node.sent
  end

  def test_a_block_may_end_an_equal_subscription_that_the_notification_has_not_reached
    second = nil
    heard = []
    first = @subscriptions.root_subscribe { second.unsubscribe }
    second = @subscriptions.root_subscribe { |root| heard << root }
    node.notify(first.id, 5)
    node.notify(first.id, 6)
    assert_equal [5, 6], [first.next(timeout: 5), first.next(timeout: 5)]
    2.times { assert_empty second.to_a }
    assert_empty heard
  end

  def test_a_subscription_that_ends_with_an_equal_one_does_not_wait_for_ever
    first = @subscriptions.root_subscribe
    node.hold
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    ending = sending("rootUnsubscribe") { first.unsubscribe }
    node.release
    assert_equal true, ending.value
    assert_empty first.to_a
    second = starting.value
    assert_raises(ERPC::TransportError) { second.next(timeout: 5) }
    assert_equal true, second.unsubscribe
    assert_equal %w[rootSubscribe rootSubscribe rootUnsubscribe], node.sent
  end

  # The program does not wait for the answer of the first request, which ends the second subscription too.
  def test_unsubscribe_succeeds_when_the_server_has_ended_the_subscription_with_an_equal_one
    first = @subscriptions.root_subscribe
    node.hold
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    giving_up("rootUnsubscribe") { first.unsubscribe }
    node.release(1)
    second = starting.value
    assert_equal true, first.unsubscribe
    ending = sending("rootUnsubscribe") { second.unsubscribe }
    node.release
    assert_equal true, ending.value
    assert_empty second.to_a
  end

  # The client reads that the server has ended both. It has ended the first one, and is about to end the second one.
  def test_unsubscribe_succeeds_in_the_moment_in_which_an_equal_one_ends_the_subscription
    first = @subscriptions.root_subscribe
    node.hold
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    giving_up("rootUnsubscribe") { first.unsubscribe }
    node.release(1)
    second = starting.value
    ending = Queue.new
    before_use = [nil, nil, -> { ending << sending("rootUnsubscribe") { second.unsubscribe } }]
    @subscriptions.instance_variable_get(:@mutex).define_singleton_method(:synchronize) do |&work|
      before_use.shift&.call
      super(&work)
    end
    node.release(1)
    unsubscribing = Timeout.timeout(5) { ending.pop }
    node.release
    assert_equal true, unsubscribing.value
    assert_empty second.to_a
  end

  def test_a_subscription_that_starts_after_an_equal_one_has_ended_stays_open
    first = @subscriptions.root_subscribe
    node.hold
    ending = sending("rootUnsubscribe") { first.unsubscribe }
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    node.release
    assert_equal true, ending.value
    second = starting.value
    node.notify(second.id, 5)
    assert_equal 5, second.next(timeout: 5)
  end

  # The server has ended the subscription, so nothing else would end the wait.
  def test_a_subscription_ends_when_the_answer_to_unsubscribe_comes_after_the_time_limit
    subscription = @subscriptions.root_subscribe
    node.hold
    @transport.instance_variable_set(:@timeout, 0.1)
    assert_raises(ERPC::TimeoutError) { subscription.unsubscribe }
    @transport.instance_variable_set(:@timeout, 5)
    giving_up("slotSubscribe") { @subscriptions.slot_subscribe }
    node.release
    assert_raises(StopIteration) { subscription.next(timeout: 5) }
    assert_equal true, subscription.unsubscribe
    # A late answer leaves nothing behind, and neither does one that never comes.
    @subscriptions.root_subscribe.unsubscribe
    left = -> { %i[@pending @end_listeners].map { |name| @transport.instance_variable_get(name).size } }
    assert_equal [0, 0], left.call
    node.hold
    giving_up("getSlot") { @transport.request("getSlot") }
    assert_equal [0, 0], left.call
    giving_up("slotSubscribe") { @subscriptions.slot_subscribe }
    @transport.close
    assert_equal [0, 0], left.call
  end

  # Lets another thread run each time it is released.
  class PoliteMutex < Mutex
    def synchronize = super.tap { Kernel.sleep(0.02) }
  end

  def test_of_two_threads_that_unsubscribe_one_sends_the_request
    transport = FakeWebSocketTransport.new("id")
    heads = Mutex.stub(:new, PoliteMutex.new) { ERPC::EthereumSubscriptions.new(transport) }
    both = Array.new(2) { heads.subscribe("newHeads") }
    assert_equal [true, true], both.map { |subscription| Thread.new { subscription.unsubscribe } }.map(&:value)
    assert_equal 1, transport.calls.count { |method, _| method == "eth_unsubscribe" }
  end

  def test_two_threads_that_unsubscribe_the_same_one_do_not_end_an_equal_one
    transport = FakeWebSocketTransport.new("id")
    heads = Mutex.stub(:new, PoliteMutex.new) { ERPC::EthereumSubscriptions.new(transport) }
    first, = Array.new(2) { heads.subscribe("newHeads") }
    assert_equal [true, true], Array.new(2) { Thread.new { first.unsubscribe } }.map(&:value)
    assert_equal %w[eth_subscribe eth_subscribe], transport.calls.map(&:first)
  end

  # A program may end some thousand at once.
  def test_the_work_to_end_a_subscription_does_not_grow_with_the_number_of_open_ones
    work = [10, 100].map do |number|
      ids = Array.new(number) { |index| "id#{index}" } + (["id"] * number)
      heads = ERPC::EthereumSubscriptions.new(Struct.new(:ids) do
        def request(method, _params) = method == "eth_unsubscribe" || ids.shift
        def on_notification = -> {}
      end.new(ids))
      open = Array.new(number * 2) { heads.subscribe("newHeads") }
      count = 0
      TracePoint.new(:b_call, :c_call) { count += 1 }.enable { open.each(&:unsubscribe) }
      assert_empty heads.instance_variable_get(:@open)
      count / number
    end
    assert_operator work.last, :<, 1.1 * work.first
  end

  def test_a_subscription_of_a_lost_connection_is_not_an_equal_one
    lost = @subscriptions.root_subscribe
    node.close
    assert_raises(ERPC::TransportError) { lost.next(timeout: 5) }
    subscription = @subscriptions.root_subscribe
    assert_equal lost.id, subscription.id
    assert_equal true, subscription.unsubscribe
    assert_equal %w[rootSubscribe rootUnsubscribe], @nodes.last.sent
  end

  def test_after_its_end_a_subscription_sends_nothing_and_opens_no_connection
    result = { "context" => { "slot" => 1 }, "value" => { "err" => nil } }
    {
      unsubscribe: ->(subscription) { subscription.unsubscribe }, close: ->(_) { @transport.close },
      result: ->(subscription) { @nodes.last.notify(subscription.id, result) }, lost: ->(_) { @nodes.last.close }
    }.each do |name, finish|
      setup
      subscription = @subscriptions.signature_subscribe("s")
      finish.call(subscription)
      assert_equal result, subscription.next(timeout: 5) if name == :result
      error = name == :lost ? ERPC::TransportError : StopIteration
      assert_raises(error, name) { subscription.next(timeout: 5) }
      sent = node.sent.length
      assert_equal true, subscription.unsubscribe, name
      assert_equal [1, sent], [@nodes.length, node.sent.length], name
      2.times { assert_raises(error, name) { subscription.next(timeout: 5) } }
      teardown
    end
  end
end
