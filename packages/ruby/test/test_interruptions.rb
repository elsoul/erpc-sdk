# frozen_string_literal: true

require_relative "subscription_node"

# The program may interrupt a call at any moment, for example with Timeout.timeout.
class InterruptionsTest < Minitest::Test
  include SubscriptionNode

  class Stop < StandardError; end

  # It needs the locks of the client, and a thread that reads the connection.
  def test_the_next_call_works_after_an_interruption_at_any_step
    steps = (1..).find do |step|
      place = interrupt_at(step) { @subscriptions.slot_subscribe.unsubscribe }
      next true unless place

      call = Thread.new { @transport.request("getSlot") }
      assert call.join(5), "the next call still waits after an interruption at #{place}"
      teardown
      setup
      false
    end
    assert_operator steps, :>, 300
  end

  # Returns the place, or nil when the block has fewer steps in this package.
  def interrupt_at(step)
    place = nil
    interrupted = Thread.current
    trace = TracePoint.new(:line, :return, :b_return, :c_return) do |point|
      next unless point.path.include?("/lib/erpc_sdk/") && (step -= 1).zero?

      place = "#{point.path}:#{point.lineno}, #{point.event} #{point.method_id}"
      interrupted.raise(Stop)
    end
    trace.enable(target_thread: interrupted) { yield && nil }
  rescue Stop
    place
  end
end
