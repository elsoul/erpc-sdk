# frozen_string_literal: true

require "minitest/mock"

require_relative "subscription_node"

# A request has a time limit, Net::HTTP has one of its own inside, while it connects, and a program may
# have one around the call. When two of them end before the thread goes on, Ruby raises two alarms in it.
class TimeLimitsTest < Minitest::Test
  # Something that the program raises in the thread.
  class Stop < Exception; end # rubocop:disable Lint/InheritException

  # The thread goes on when the alarm of the request is there, and all that is raised +before+ and +after+ it.
  class SlowToConnect
    PENDING = Thread.method(:pending_interrupt?) # A test replaces it.

    def initialize(before: [], after: [])
      @before = before
      @after = after
    end

    def request(timeout:, **)
      Thread.handle_interrupt(Object => :never) do
        @before.each { |error| Thread.current.raise(error) }
        sleep(timeout * 2)
        # On a busy computer the alarm may take longer. When Net::HTTP of Ruby 3.1.2 connects, there is none.
        100.times { sleep(0.01) unless PENDING.call }
        @after.each { |error| Thread.current.raise(error) }
      end
    end
    alias request_stream request
  end

  # Goes on after a usual error.
  class Stubborn
    def request(**)
      sleep
    rescue StandardError
      nil
    end
    alias request_stream request
  end

  # Tries again after a usual error. Net::HTTP itself has more time than the request.
  class Persistent < ERPC::NetHttpAdapter
    attr_reader :rescued

    def request(**options) = persist { super(**options, timeout: 5) }
    def request_stream(**options, &block) = persist { super(**options, timeout: 5, &block) }

    def persist
      yield
    rescue StandardError => error
      (@rescued ||= []) << error.class
      @rescued.size < 4 ? retry : raise
    end
  end

  # Asks another client, and tries again after a usual error.
  class Relay < Persistent
    def initialize(client)
      @client = client
    end

    def request(**) = persist { @client.arbitrum.rpc.eth_block_number.send }
    alias request_stream request
  end

  # Is refused, takes longer than the request to read why, and tries again.
  class SlowToExplain
    def request_stream(timeout:, **)
      yield(503, Enumerator.new { Thread.handle_interrupt(Object => :never) { sleep(timeout * 4) } }, nil)
    rescue ERPC::HttpError
      sleep(1)
      raise
    end
  end

  CALLS = {
    arbitrum: ->(client) { client.arbitrum.rpc.eth_block_number.send },
    bitcoin: ->(client) { client.bitcoin.rpc.get_block_count.send },
    near: ->(client) { client.near.rpc.status.send },
    tron: ->(client) { client.tron.wallet.get_now_block.send },
    sui: ->(client) { client.sui.grpc.get_service_info.send }
  }.freeze

  # A thread that gives the errors of a call and of what the program does next. An alarm that is left
  # over would hit the next test if it had no thread of its own.
  def errors_of(afterwards = 0.01, &call)
    Thread.new do
      [call, -> { sleep(afterwards) }].map do |step|
        step.call && nil
      rescue Exception => error # rubocop:disable Lint/RescueException
        error.class
      end
    end
  end

  def errors_with(adapter, name)
    client = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key", timeout: 0.02), http_adapter: adapter)
    errors_of { CALLS.fetch(name).call(client) }.value
  end

  def assert_errors(expected, adapter, names = CALLS.keys)
    names.each { |name| assert_equal expected, errors_with(adapter, name), name }
  end

  def test_a_request_leaves_no_alarm_for_the_program
    assert_errors [ERPC::TimeoutError, nil], SlowToConnect.new(after: [Net::OpenTimeout])
  end

  def test_a_refusal_that_takes_longer_than_the_request_ends_the_call
    assert_errors [ERPC::TimeoutError, nil], SlowToExplain.new, %i[bitcoin sui]
  end

  def test_what_the_program_raises_in_the_thread_ends_the_call
    assert_errors [Stop, nil], SlowToConnect.new(after: [Net::OpenTimeout, Stop])
    assert_errors [Stop, nil], SlowToConnect.new(before: [Stop, Net::OpenTimeout])
  end

  # The call looks for alarms when it ends. In that moment the program raises something, or on Ruby 3.1 a
  # limit that has ended raises its alarm.
  def test_what_comes_while_the_call_drops_its_alarms
    look = Thread.method(:pending_interrupt?)
    stop = -> { Thread.current.raise(Stop) || look.call }
    Thread.stub(:pending_interrupt?, stop) { assert_errors [Stop, nil], SlowToConnect.new(after: [Net::OpenTimeout]) }

    with_alarms do |alarms|
      ring = ->(thread) { Thread.new { thread.raise(*alarms.last) }.join && nil }
      Thread.stub(:pending_interrupt?, -> { ring.call(Thread.current) }) do
        assert_errors [ERPC::TimeoutError, nil], SlowToConnect.new
      end
    end
  end

  # The program interrupts the call before Timeout.timeout watches over the work, and then the limit stays.
  def errors_after_an_interruption(&call)
    started = TracePoint.new(:c_return) do |point|
      Thread.current.raise(Stop) if %i[start signal].include?(point.method_id) && point.path.end_with?("/timeout.rb")
    end
    errors_of(0.2) { started.enable(target_thread: Thread.current, &call) }.value
  end

  # On Ruby 3.1 nothing follows.
  def test_what_is_left_of_a_limit_is_an_error_that_the_program_can_rescue
    client = ERPC::Client.new(api_key: "key", timeout: 0.05, http_adapter: SlowToConnect.new)
    errors = errors_after_an_interruption { client.arbitrum.rpc.eth_block_number.send }
    assert_equal [Stop, (Timeout::Error unless RUBY_VERSION < "3.2")], errors
  end

  def test_nothing_is_left_of_a_websocket_request
    node = SubscriptionNode::Node.new
    transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, 0.05, connection_factory: ->(*) { node })
    errors_of { transport.request("getSlot") }.value # It connects.
    assert_nil errors_after_an_interruption { transport.request("getSlot") }.last
  ensure
    transport.close
  end

  # As for Timeout.timeout, nil and 0 are no limit.
  def test_a_websocket_without_a_time_limit
    [nil, 0].each do |limit|
      node = SubscriptionNode::Node.new
      transport = ERPC::WebSocketJsonRpcTransport.new("wss://node.example/", nil, limit, connection_factory: ->(*) { node })
      assert ERPC::SolanaSubscriptions.new(transport).slot_subscribe.unsubscribe
    ensure
      transport.close
    end
  end

  # Gives what each limit raises when it ends, that of a limit inside another one after that of the other.
  def with_alarms
    alarms = []
    timeout = Timeout.method(:timeout)
    remember = ->(seconds, *alarm, &work) { (alarms << alarm) && timeout.call(seconds, *alarm, &work) }
    Timeout.stub(:timeout, remember) { yield alarms }
  end

  # The system accepts the connections of this server, and nobody answers.
  def with_nodes_that_never_answer
    server = TCPServer.new("127.0.0.1", 0)
    url = "http://127.0.0.1:#{server.addr[1]}"
    node = ERPC::RpcEndpointConfig.new(http_url: url)
    nodes = %i[arbitrum_rpc bitcoin_rpc near_rpc tron_rpc].to_h { |name| [name, node] }
    yield nodes.merge(sui_grpc_web: ERPC::SuiGrpcWebEndpointConfig.new(base_url: url))
  ensure
    server&.close
  end

  def test_an_adapter_does_not_rescue_the_time_limit
    assert_errors [ERPC::TimeoutError, nil], Stubborn.new
    calls = CALLS.merge(tron: ->(client) { client.tron.rpc.eth_block_number.send }) # The wallet API is only hosted.
    with_nodes_that_never_answer do |nodes|
      [Persistent.new, Relay.new(ERPC::Client.new(**nodes, timeout: 5))].each do |adapter|
        client = ERPC::Client.new(**nodes, timeout: 0.05, http_adapter: adapter)
        calls.each do |name, call|
          assert_equal [ERPC::TimeoutError, nil], errors_of { call.call(client) }.value, name
          assert_nil adapter.rescued, name
        end
      end
    end
  end

  # Both limits end before the thread goes on, that of the other client first.
  def test_a_limit_inside_another_one_does_not_drop_the_alarm_of_that_one
    with_alarms do |alarms|
      late = Object.new
      late.define_singleton_method(:request) do |**|
        Thread.handle_interrupt(Object => :never) { alarms.reverse_each { |alarm| Thread.current.raise(*alarm) } }
      end
      with_nodes_that_never_answer do |nodes|
        relay = Relay.new(ERPC::Client.new(**nodes, http_adapter: late))
        client = ERPC::Client.new(**nodes, http_adapter: relay)
        assert_equal [ERPC::TimeoutError, nil], errors_of { client.arbitrum.rpc.eth_block_number.send }.value
        assert_nil relay.rescued
      end
    end
  end

  # Here only Net::HTTP has a limit. What the program raises may be the alarm of a limit of its own.
  def test_a_connection_leaves_no_alarm_for_the_program
    [{ before: [Stop] }, { after: [Stop] }].each do |order|
      connect = ->(*, **) { SlowToConnect.new(**order).request(timeout: 0.02) }
      errors = TCPSocket.stub(:open, connect) do
        Socket.stub(:tcp, connect) do # Ruby 3.1.2 connects with this one.
          errors_of { ERPC::NetHttpAdapter.new.request(method: :get, url: "http://node.example/", headers: {}, timeout: 0.02) }.value
        end
      end
      assert_equal [Stop, nil], errors, order
    end
  end

  def test_each_time_limit_of_the_library_is_one_that_leaves_no_alarm
    files = Dir[File.expand_path("../lib/**/*.rb", __dir__)].select { |file| File.read(file).include?("Timeout.timeout(") }
    assert_equal ["time_limit.rb"], files.map { |file| File.basename(file) }
  end
end
