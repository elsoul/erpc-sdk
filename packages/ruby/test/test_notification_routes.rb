# frozen_string_literal: true

require_relative "test_helper"

# Each notification goes to its subscription, however many others there are.
class NotificationRoutesTest < Minitest::Test
  # Collects the calls, and answers them when the test says so. The ids are 0, 1, and so on.
  class Server
    attr_reader :calls

    def initialize
      @calls = Queue.new
      @incoming = Queue.new
    end

    def write_text(text)
      id, method = JSON.parse(text).values_at("id", "method")
      method.end_with?("Unsubscribe") ? give("id" => id, "result" => true) : @calls << id
    end

    def answer(count) = count.times { |number| give("id" => @calls.pop, "result" => number) }

    def notify(count, value)
      count.times { |number| give("method" => "n", "params" => { "subscription" => number, "result" => value }) }
    end

    def read_message = @incoming.pop.tap { |message| raise message if message.is_a?(Exception) }

    def close = @incoming << ERPC::TransportError.new("closed")

    private

    def give(message) = @incoming << JSON.generate({ "jsonrpc" => "2.0" }.merge(message))
  end

  def tables(routes)
    %i[@open @places @waiting @early].map { |name| routes.instance_variable_get(name) }
  end

  # Many subscriptions start at once, receive before and after their answer, and end. Returns the calls
  # of a method or a block for each.
  def work_for_each(count)
    server = Server.new
    transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, 60, connection_factory: ->(*) { server })
    slots = ERPC::SolanaSubscriptions.new(transport)
    threads = Array.new(count) do
      Thread.new do
        subscription = slots.slot_subscribe
        [subscription.next, subscription.next, subscription.unsubscribe]
      end
    end
    Timeout.timeout(30) { sleep(0.001) until server.calls.size == count }
    work = 0
    trace = TracePoint.new(:call, :b_call, :c_call) { work += 1 }
    trace.enable
    server.notify(count, "early")
    server.answer(count)
    server.notify(count, "late")
    results = threads.map(&:value)
    trace.disable
    assert_equal [["early", "late", true]] * count, results
    assert_equal [{}] * 4, tables(transport.instance_variable_get(:@routes))
    work / count
  ensure
    transport&.close
  end

  def test_the_work_for_one_subscription_does_not_grow_with_the_number_of_others
    assert_operator work_for_each(100), :<, 1.5 * work_for_each(10)
  end

  # A program may start one after the other all the time.
  def test_only_what_a_waiting_call_needs_is_kept
    routes = ERPC.const_get(:NotificationRoutes).new
    notify = lambda do |id, value|
      message = { "params" => { "subscription" => id, "result" => value } }
      routes.blocks_for(nil, message).each { |block| block.call(message) }
    end
    start = -> { Object.new.tap { |call| routes.keep_for(call) } }
    calls = [start.call, start.call]
    99.times do |number|
      notify.call("same", number)
      notify.call("other #{number}", number)
      calls << start.call
      routes.remove(calls.shift)
    end
    assert_operator tables(routes).last.sum { |_place, results| 1 + results.size }, :<, 10
    received = []
    open, given_up = calls
    routes.remove(given_up)
    assert_empty routes.add(given_up, nil, "same") { flunk "Nobody waits for this one." }
    assert_equal [98], routes.add(open, nil, "same") { |result| received << result }
    notify.call("same", "live")
    assert_equal ["live"], received
    assert_equal [{}, {}], tables(routes).last(2)
    routes.remove(open)
    assert_equal [{}] * 4, tables(routes)
  end

  def test_with_a_transport_of_the_caller_each_subscription_gets_its_results_once
    transport = FakeWebSocketTransport.new(7)
    roots = ERPC::SolanaSubscriptions.new(transport)
    both = Array.new(2) { roots.root_subscribe }
    transport.notify(7, 1)
    transport.notify(8, 2)
    [["no hash"], { "subscription" => 7 }].each do |params|
      transport.listeners.each_value { |listener| listener.call("method" => "n", "params" => params) }
    end
    both.each(&:unsubscribe)
    assert_equal [[1], [1]], both.map(&:to_a)
  end
end
