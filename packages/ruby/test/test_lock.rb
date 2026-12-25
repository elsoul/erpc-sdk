# frozen_string_literal: true

require_relative "test_helper"

# What happens to the other threads that wait for a lock when the program interrupts one of them.
class LockTest < Minitest::Test
  URL = "http://127.0.0.1:9/"
  STOP = Class.new(StandardError)

  def test_a_thread_that_the_program_interrupts_passes_its_turn_on
    adapter = ERPC::NetHttpAdapter.new(keep_open: URL)
    refuse = ->(*) { raise ERPC::TransportError, "refused" }
    websocket = ERPC::WebSocketJsonRpcTransport.new(URL.sub("http", "ws"), "", 1, connection_factory: refuse)
    {
      "for a connection" => [value(adapter, :@erpc_connections, :@lock), -> { adapter.request(method: :get, url: URL, headers: {}) }],
      "for a WebSocket" => [value(websocket, :@connecting), -> { websocket.request("getSlot") }]
    }.each do |what, (lock, call)|
      first, second = lock.synchronize { Array.new(2) { start(&call) } }
      # The first one gets its turn, and is interrupted before it goes on.
      first.raise(STOP)
      assert second.join(5), "a thread that waits #{what} waits for ever"
      assert_equal STOP, first.value
    end
  end

  # As with a Mutex. The thread that waits must not keep the inner call waiting for the outer one.
  def test_a_call_inside_an_attempt_to_connect_fails_also_when_another_thread_waits
    other = websocket = nil
    call = -> { websocket.request("getSlot") }
    inside = lambda do |*|
      other ||= start(&call)
      call.call
    end
    websocket = ERPC::WebSocketJsonRpcTransport.new(URL.sub("http", "ws"), "", 1, connection_factory: inside)
    first = start(&call)
    [first, other].each do |thread|
      assert thread.join(5), "a call inside an attempt to connect waits for ever"
      assert_equal ThreadError, thread.value
    end
  end

  def test_the_package_has_only_locks_that_do_so
    others = $LOADED_FEATURES.grep(%r{/erpc_sdk/}).select { |file| File.read(file).match?(/\b(Mutex|Monitor)\.new\b/) }
    assert_empty others
  end

  private

  def value(object, *names)
    names.reduce(object) { |holder, name| holder.instance_variable_get(name) }
  end

  # Returns a thread that waits.
  def start
    thread = Thread.new do
      yield
    rescue ERPC::Error, ThreadError, STOP => error
      error.class
    end
    Thread.pass until thread.stop?
    thread
  end
end
