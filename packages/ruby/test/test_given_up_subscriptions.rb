# frozen_string_literal: true

require_relative "subscription_node"

# The program does not get a subscription that the server has started: its time limit was over, or
# something has interrupted the call.
class GivenUpSubscriptionsTest < Minitest::Test
  include SubscriptionNode

  # The program stops waiting at the moment in which the client reads the answer, before or after the start.
  def test_a_subscription_that_has_ended_when_it_starts_is_not_an_equal_one
    { on_end_with_error: @transport, add: @transport.__send__(:routes) }.each do |step, object|
      open = @subscriptions.slot_subscribe
      node.hold
      starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
      object.define_singleton_method(step) { |*given, &block| super(*given, &block).tap { starting.kill.join } }
      node.release
      catch_up(open)
      assert_equal [open.id], node.known.keys, step
      assert_equal true, @subscriptions.root_subscribe.unsubscribe
      assert_equal [open.id], node.known.keys, step
      assert_equal 1, @transport.instance_variable_get(:@end_listeners).size
      object.singleton_class.remove_method(step)
      open.unsubscribe
    end
  end

  # Until the client ends it, the server keeps sending notifications that the program never gets.
  def test_the_server_ends_a_subscription_whose_answer_comes_too_late
    open = @subscriptions.slot_subscribe
    [
      -> { giving_up("rootSubscribe") { @subscriptions.root_subscribe } },
      lambda do
        @transport.instance_variable_set(:@timeout, 0.05)
        assert_raises(ERPC::TimeoutError) { @subscriptions.root_subscribe }
        @transport.instance_variable_set(:@timeout, 5)
      end
    ].each.with_index(1) do |give_up, count|
      node.hold
      give_up.call
      node.release
      catch_up(open)
      assert_equal %w[rootSubscribe rootUnsubscribe] * count, node.sent.drop(1)
      assert_equal [open.id], node.known.keys
    end
    # The program does not hear of it when that fails.
    node.hold
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    node.define_singleton_method(:write_text) { |_text| raise ERPC::TransportError, "broken" }
    node.release
    catch_up(open)
  end

  # The second interruption comes while the client leaves the call because of the first one.
  def test_the_server_ends_a_subscription_whose_call_is_interrupted_twice
    open = @subscriptions.slot_subscribe
    node.hold
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    starting.report_on_exception = false
    routes = @transport.__send__(:routes)
    routes.define_singleton_method(:remove) { |call, **options| super(call.tap { Thread.current.raise("second") }, **options) }
    starting.raise("first")
    assert_equal "second", assert_raises(RuntimeError) { starting.value }.message
    routes.singleton_class.remove_method(:remove)
    node.release
    catch_up(open)
    assert_equal [open.id], node.known.keys
  end

  # A Solana node gives the second attempt the same id, and would end it with the first one.
  def test_a_late_answer_does_not_end_the_next_attempt_or_one_that_is_open
    open = @subscriptions.slot_subscribe
    node.hold
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    node.release(1)
    catch_up(open)
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    node.release
    second = starting.value
    node.notify(second.id, 5)
    assert_equal 5, second.next(timeout: 5)
    assert_equal %w[rootSubscribe] * 3, node.sent.drop(1)
    assert_equal true, second.unsubscribe
    assert_equal [open.id], node.known.keys
  end

  # The client does not know the id of that one. The next connection has none of them.
  def test_a_late_answer_ends_nothing_where_the_program_has_subscribed_itself
    [-> { @subscriptions.raw("rootSubscribe") }, -> { @transport.request("eth_subscribe") { nil } }, nil].each do |own|
      own&.call
      open = @subscriptions.slot_subscribe
      node.hold
      giving_up("rootSubscribe") { @subscriptions.root_subscribe }
      node.release
      catch_up(open)
      assert_equal own ? 0 : 1, node.sent.count("rootUnsubscribe")
      node.close
      assert_raises(ERPC::TransportError) { open.next(timeout: 5) }
    end
  end

  def test_a_late_answer_waits_for_the_answers_to_other_calls
    open = @subscriptions.slot_subscribe
    node.hold
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    starting = sending("logsSubscribe") { @subscriptions.logs_subscribe("all") }
    node.release(1)
    catch_up(open)
    assert_equal %w[slotSubscribe rootSubscribe logsSubscribe], node.sent
    node.release
    starting.value
    catch_up(open)
    assert_equal %w[slotSubscribe rootSubscribe logsSubscribe rootUnsubscribe], node.sent
  end

  # Each of the two could leave the request to the other one.
  def test_an_equal_one_may_end_at_the_moment_in_which_the_program_stops_waiting
    open = @subscriptions.slot_subscribe
    first = @subscriptions.root_subscribe
    now = Queue.new
    ending = Thread.new { first.unsubscribe if now.pop }
    node.hold
    starting = sending("rootSubscribe") { @subscriptions.root_subscribe }
    routes = @transport.__send__(:routes)
    routes.define_singleton_method(:add) { |*given, &block| super(*given, &block).tap { starting.kill.join } }
    steps = [-> { ending.join if now.push(true) }]
    routes.define_singleton_method(:remove) { |call, **options| super(call, **options).tap { steps.shift&.call } }
    node.release
    catch_up(open)
    assert_equal [open.id], node.known.keys
  end

  # One request has ended both.
  def test_an_id_that_has_ended_with_an_equal_one_is_not_ended_again
    open = @subscriptions.slot_subscribe
    first = @subscriptions.root_subscribe
    node.hold
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    ending = sending("rootUnsubscribe") { first.unsubscribe }
    starting = sending("logsSubscribe") { @subscriptions.logs_subscribe("all") }
    node.release(2)
    assert_equal true, ending.value
    node.release
    starting.value
    catch_up(open)
    assert_equal 1, node.sent.count("rootUnsubscribe")
  end

  # Only the next call waits for that, because it may get the same id.
  def test_the_client_goes_on_while_the_server_does_not_read
    open = @subscriptions.slot_subscribe
    [@subscriptions.method(:account_subscribe), ->(name) { @subscriptions.raw("accountSubscribe", [name]) }].each do |start|
      node.hold
      giving_up("accountSubscribe") { @subscriptions.account_subscribe(start.to_s) }
      waiting = sending("logsSubscribe") { @subscriptions.logs_subscribe("all") }
      node.release(1)
      node.notify(open.id, 1)
      assert_equal 1, open.next(timeout: 5)
      reads = Queue.new
      node.define_singleton_method(:write_text) { |text| super(text.tap { reads.pop if text.include?("Unsubscribe") }) }
      assert waiting.kill.join(1)
      node.notify(open.id, 2)
      assert_equal 2, open.next(timeout: 1)
      count = node.sent.size
      starting = Thread.new { start.call(start.to_s) }
      assert_nil starting.join(0.05)
      assert_equal count, node.sent.size
      reads.close
      Timeout.timeout(5) { sleep(0.001) until node.sent.size == count + 2 }
      assert_equal %w[accountUnsubscribe accountSubscribe], node.sent.last(2)
      node.release
      assert starting.value
      catch_up(open)
      node.singleton_class.remove_method(:write_text)
    end
  end

  # The call that starts in the meantime waits. Otherwise nothing would look at the second answer.
  def test_a_late_answer_does_not_end_an_open_one_while_the_client_ends_another
    open = @subscriptions.slot_subscribe
    first = @subscriptions.root_subscribe
    node.hold
    giving_up("slotSubscribe") { @subscriptions.slot_subscribe }
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    reads = Queue.new
    node.define_singleton_method(:write_text) { |text| super(text.tap { reads.pop if text.include?("slotUnsubscribe") }) }
    node.release(1)
    node.notify(open.id, 1)
    assert_equal 1, open.next(timeout: 5)
    starting = Thread.new { @subscriptions.logs_subscribe("all") }
    Timeout.timeout(5) { sleep(0.001) until starting.backtrace.to_a.join.include?("wait_for_ending") }
    node.release(1)
    node.notify(open.id, 2)
    assert_equal 2, open.next(timeout: 5)
    reads.close
    Timeout.timeout(5) { sleep(0.001) until node.sent.include?("logsSubscribe") }
    node.release
    starting.value
    catch_up(open)
    refute_includes node.sent, "rootUnsubscribe"
    assert_includes node.known.keys, first.id
  end

  # Ruby ends every thread before the program ends, and would wait for one that nothing may interrupt.
  def test_the_program_can_end_while_the_server_does_not_read
    open = @subscriptions.slot_subscribe
    node.hold
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    waiting = sending("logsSubscribe") { @subscriptions.logs_subscribe("all") }
    node.release(1)
    node.notify(open.id, 1)
    assert_equal 1, open.next(timeout: 5)
    reads = Queue.new
    node.define_singleton_method(:write_text) { |_text| reads.pop }
    waiting.kill.join
    ending = @transport.__send__(:routes).instance_variable_get(:@ending)
    assert ending.kill.join(5), "it still waits"
  ensure
    reads&.close
  end

  def test_what_the_server_has_not_taken_is_ended_later
    open = @subscriptions.slot_subscribe
    node.hold
    giving_up("rootSubscribe") { @subscriptions.root_subscribe }
    node.define_singleton_method(:write_text) { |_text| raise ERPC::TimeoutError, 5 }
    node.release
    catch_up(open)
    node.singleton_class.remove_method(:write_text)
    assert_equal 2, node.known.size
    @subscriptions.slot_subscribe.unsubscribe
    catch_up(open)
    assert_equal [open.id], node.known.keys
  end

  def test_an_answer_without_an_id_ends_nothing
    open = @subscriptions.slot_subscribe
    answers = [true, 1.5, {}, nil]
    node.define_singleton_method(:remember) { |_call| answers.shift }
    4.times { assert_raises(ERPC::InvalidResponseError) { @subscriptions.root_subscribe } }
    catch_up(open)
    assert_equal ["rootSubscribe"] * 4, node.sent.drop(1)
  end
end
