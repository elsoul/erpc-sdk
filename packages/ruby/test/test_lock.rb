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
      lock.lock
      first, second = Array.new(2) { start(&call) }
      # The first one gets its turn, and is interrupted before it goes on.
      lock.unlock
      first.raise(STOP)
      assert second.join(5), "a thread that waits #{what} waits for ever"
      assert_equal STOP, first.value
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
    rescue ERPC::Error, STOP => error
      error.class
    end
    Thread.pass until thread.stop?
    thread
  end
end
