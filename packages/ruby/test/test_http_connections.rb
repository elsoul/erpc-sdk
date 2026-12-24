# frozen_string_literal: true

require_relative "test_helper"
require_relative "keep_alive_server"
require "minitest/mock"

# When the adapter uses a connection again, and when it must not.
class HttpConnectionsTest < Minitest::Test
  HEADERS = { "content-type" => "text/plain" }.freeze
  WAYS = {
    request: ->(adapter, url, timeout) { adapter.request(method: :get, url: url, headers: {}, timeout: timeout).body },
    request_stream: lambda do |adapter, url, timeout|
      adapter.request_stream(method: :post, url: url, headers: HEADERS, body: "", timeout: timeout) { |_, chunks, _| chunks.to_a.join }
    end
  }.freeze

  def with_server(**options, &answer)
    @servers ||= []
    KeepAliveServer.new(**options, &answer).tap { |server| @servers << server }
  end

  def teardown
    @servers&.each(&:stop)
  end

  # An adapter that keeps its connections to these servers.
  def keeping(*servers)
    ERPC::NetHttpAdapter.new(keep_open: servers.map(&:url))
  end

  def get(adapter, url, timeout: 5)
    WAYS.fetch(:request).call(adapter, url, timeout)
  end

  # Holds every answer until `count` calls are under way, and returns the answers.
  def together(adapter, server, arrived, release, count)
    calls = Array.new(count) { |index| Thread.new { get(adapter, "#{server.url}/#{index}") } }
    Timeout.timeout(5) { count.times { arrived.pop } }
    count.times { release << true }
    calls.map(&:value)
  end

  def held_server
    arrived = Queue.new
    release = Queue.new
    server = with_server do |request, _socket|
      arrived << true
      release.pop
      KeepAliveServer.answer(request.path)
    end
    [server, arrived, release]
  end

  def test_only_the_connections_to_a_url_in_keep_open_stay_open
    named, other = Array.new(2) { with_server }
    url = named.url.sub("127.0.0.1", "localhost")
    adapter = ERPC::NetHttpAdapter.new(keep_open: ["#{url.upcase}/PATH?query"])
    WAYS.each_value do |call|
      ["#{url}/a", "#{named.url}/other-host", "#{other.url}/other-port"].each { |address| 2.times { call.call(adapter, address, 5) } }
    end
    kept, opened = named.requests.partition { |request| request.path == "/a" }.map { |requests| requests.map(&:connection) }
    assert_equal [1, 1, 1, 1], kept
    assert_equal [2, 3, 4, 5], opened
    assert_equal [1, 2, 3, 4], other.connections
    # A request over TLS never uses an open connection without it.
    assert_raises(ERPC::Error) { get(adapter, "#{url.sub("http", "https")}/a", timeout: 0.2) }
  end

  def test_without_keep_open_every_call_opens_a_connection
    server = with_server
    adapter = ERPC::NetHttpAdapter.new
    2.times { WAYS.each_value { |call| assert_equal "/a", call.call(adapter, "#{server.url}/a", 5) } }
    assert_equal [1, 2, 3, 4], server.connections
    4.times { server.wait_closed }
  end

  def test_keep_open_takes_absolute_http_urls
    ["edge.erpc.global", "wss://edge.erpc.global", "/secret"].each do |url|
      error = assert_raises(ERPC::ConfigError, url) { ERPC::NetHttpAdapter.new(keep_open: url) }
      assert_equal "endpoint must be an absolute HTTP(S) URL", error.message
    end
  end

  def test_calls_at_the_same_time_have_their_own_connections_and_answers
    server, arrived, release = held_server
    adapter = keeping(server)
    2.times { assert_equal %w[/0 /1 /2 /3], together(adapter, server, arrived, release, 4) }
    assert_equal [1, 1, 2, 2, 3, 3, 4, 4], server.connections.sort
  end

  def test_at_most_twenty_idle_connections_are_kept_for_a_target
    server, arrived, release = held_server
    other = with_server
    adapter = keeping(server, other)
    get(adapter, "#{other.url}/other")
    together(adapter, server, arrived, release, 22)
    2.times { server.wait_closed }
    together(adapter, server, arrived, release, 20)
    assert_equal 22, server.connections.max
    assert_empty other.closed
  end

  def test_a_connection_the_server_closed_while_idle_is_replaced_without_a_second_request
    server = with_server do |request, socket|
      socket.write(KeepAliveServer.answer(request.path))
      socket.close
    end
    adapter = keeping(server)
    WAYS.each_value do |call|
      assert_equal "/a", call.call(adapter, "#{server.url}/a", 5)
      server.wait_closed
    end
    assert_equal [1, 2], server.connections
  end

  def test_a_request_is_not_sent_again_when_its_kept_connection_is_closed
    server = with_server { |request, socket| request.path == "/cut" ? socket.close : KeepAliveServer.answer("x") }
    adapter = keeping(server)
    WAYS.each_value do |call|
      call.call(adapter, "#{server.url}/a", 5)
      assert_equal "closed", assert_raises(ERPC::TransportError) { call.call(adapter, "#{server.url}/cut", 5) }.reason
    end
    assert_equal %w[/a /cut /a /cut], server.requests.map(&:path)
  end

  # Every way a call can end before the server has sent the second half of the answer.
  INTERRUPTIONS = {
    "the timeout of the call" => ->(call, _half) { call.call(0.2) },
    "a timeout around the call" => ->(call, _half) { Timeout.timeout(0.2) { call.call(5) } },
    "a timeout with its own error" => ->(call, _half) { Timeout.timeout(0.2, ArgumentError) { call.call(5) } },
    "an error raised in the thread" => ->(call, half) { stop_thread(call, half) { |thread| thread.raise("stop") } },
    "the end of the thread" => ->(call, half) { stop_thread(call, half, &:kill) }
  }.freeze

  def self.stop_thread(call, half)
    thread = Thread.new { call.call(5) }
    thread.report_on_exception = false
    half.pop
    yield thread
    thread.join
  end

  def test_the_rest_of_an_interrupted_answer_never_answers_the_next_call
    WAYS.each do |way, call|
      INTERRUPTIONS.each do |name, interrupt|
        half = Queue.new
        rest = Queue.new
        server = with_server do |request, socket|
          next KeepAliveServer.answer(request.path) unless request.path == "/first"

          socket.write(KeepAliveServer.answer("first-first-")[0..-7])
          half << true
          rest.pop
          "first-#{KeepAliveServer.answer("/first")}"
        end
        adapter = keeping(server)
        call.call(adapter, "#{server.url}/before", 5)
        begin
          interrupt.call(->(timeout) { call.call(adapter, "#{server.url}/first", timeout) }, half)
        rescue StandardError
          nil
        end
        # The rest arrives after the next request, when no look at the socket can see it.
        late = Thread.new { sleep(0.05) || rest << true }
        assert_equal "/next", call.call(adapter, "#{server.url}/next", 5), "#{way}: #{name}"
        assert_equal [1, 1, 2], server.connections, "#{way}: #{name}"
        late.join
      end
    end
  end

  def test_an_answer_the_caller_left_in_the_middle_ends_the_connection
    # The caller reads "a". Net::HTTP then takes the rest of the chunk for the end of the answer.
    left = Queue.new
    server = with_server do |request, socket|
      next KeepAliveServer.answer(request.path) unless request.path == "/first"

      socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nff\r\na")
      left.pop
      # Net::HTTP drops two bytes when the caller leaves.
      socket.write("bc0\r\n\r\n")
    end
    adapter = keeping(server)
    first = adapter.request_stream(method: :post, url: "#{server.url}/first", headers: HEADERS, body: "") do |_, chunks, _|
      chunks.each do |chunk|
        left << true
        break chunk
      end
    end
    assert_equal ["a", "/next"], [first, get(adapter, "#{server.url}/next")]
    assert_equal [1, 2], server.connections
  end

  def test_bytes_after_an_answer_never_answer_the_next_call
    [true, false].each do |at_once|
      sent = Queue.new
      server = with_server do |request, socket|
        answer = KeepAliveServer.answer(request.path)
        next socket.write(answer + answer) if at_once

        socket.write(answer)
        sleep(0.05)
        socket.write(answer)
        sent << true
      end
      adapter = keeping(server)
      assert_equal "/a", get(adapter, "#{server.url}/a")
      sent.pop unless at_once
      assert_equal "/b", get(adapter, "#{server.url}/b")
      assert_equal [1, 2], server.connections
      assert_equal 1, server.wait_closed
    end
  end

  def test_a_connection_is_used_again_for_thirty_seconds
    other = with_server
    server = with_server
    adapter = keeping(server, other)
    real = Process.method(:clock_gettime)
    [0, 29, 60].each do |seconds|
      Process.stub(:clock_gettime, ->(*arguments) { real.call(*arguments) + seconds }) do
        get(adapter, "#{server.url}/a")
        get(adapter, "#{other.url}/a") if seconds.zero?
      end
    end
    assert_equal [1, 1, 2], server.connections
    # A call closes what is too old, also for the targets it does not use.
    assert_equal [1, 1], [server.wait_closed, other.wait_closed]
  end

  # So that the others reach their thirty seconds after a busy moment.
  def test_the_connection_that_was_used_last_is_used_first
    server = with_server
    adapter = keeping(server)
    adapter.request_stream(method: :post, url: "#{server.url}/a", headers: HEADERS, body: "") do |_, chunks, _|
      get(adapter, "#{server.url}/b")
      chunks.to_a
    end
    get(adapter, "#{server.url}/c")
    assert_equal [1, 2, 1], server.connections
  end

  def test_close_does_not_fail_in_a_signal_handler
    server = with_server
    adapter = keeping(server)
    get(adapter, "#{server.url}/a")
    outcome = Queue.new
    before = trap("USR1") do
      outcome << adapter.close
    rescue ThreadError => error
      outcome << error
    end
    Process.kill("USR1", Process.pid)
    assert_nil Timeout.timeout(5) { outcome.pop }
  ensure
    trap("USR1", before || "DEFAULT")
  end

  def test_each_call_has_its_own_timeout_on_a_kept_connection
    server = with_server { |request, _socket| request.path == "/silent" ? sleep : KeepAliveServer.answer("x") }
    adapter = keeping(server)
    get(adapter, "#{server.url}/a", timeout: 30)
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    assert_equal 0.2, assert_raises(ERPC::TimeoutError) { get(adapter, "#{server.url}/silent", timeout: 0.2) }.timeout
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 5
    assert_equal [1, 1], server.connections
  end

  def test_a_forked_process_leaves_the_connections_of_its_parent
    skip "this platform has no fork" unless Process.respond_to?(:fork)

    server = with_server(tls: KeepAliveServer.tls)
    adapter = keeping(server)
    get(adapter, "#{server.url}/parent")
    # One child calls before it closes the adapter, and one does not.
    [-> { get(adapter, "#{server.url}/child") }, -> { "/child" }].each do |work|
      reader, writer = IO.pipe
      child = fork do
        answer = work.call
        adapter.close
        GC.start
        writer.write(answer)
      ensure
        writer.close
        exit!
      end
      writer.close
      assert_equal "/child", Timeout.timeout(20) { reader.read }
      Process.wait(child)
    end
    get(adapter, "#{server.url}/parent")
    seen = server.requests.map { |request| [request.path, request.connection] }
    assert_equal [["/parent", 1], ["/child", 2], ["/parent", 1]], seen
  end

  def test_the_proxy_of_the_environment_is_read_for_every_call_and_not_printed
    before = ENV["http_proxy"]
    adapter = ERPC::NetHttpAdapter.new(keep_open: ["http://node.invalid"])
    proxies = [with_server, with_server]
    proxies.each do |proxy|
      ENV["http_proxy"] = proxy.url.sub("//", "//user:proxy-secret@")
      2.times { assert_equal "http://node.invalid/a", get(adapter, "http://node.invalid/a") }
      assert_equal [1, 1], proxy.connections
    end
    refute_includes adapter.inspect, "proxy-secret"
  ensure
    ENV["http_proxy"] = before
  end

  # A library that answers without a network puts its own class in the place of Net::HTTP.
  class FakeHttp < Net::HTTP
    def start
      @started = true
      @socket = Struct.new(:read_timeout, :write_timeout) { def close; end }.new
      self
    end

    def request(request)
      Net::HTTPOK.new("1.1", "200", "OK").tap do |answer|
        answer.define_singleton_method(:read_body) { |&block| block.call(request.path) }
        yield answer
      end
    end
  end

  def test_a_library_that_replaces_net_http_still_works
    adapter = ERPC::NetHttpAdapter.new(keep_open: ["http://node.invalid"])
    real = Net.send(:remove_const, :HTTP)
    Net.const_set(:HTTP, FakeHttp)
    %w[/a /b].each { |path| assert_equal path, get(adapter, "http://node.invalid#{path}") }
  ensure
    Net.send(:remove_const, :HTTP)
    Net.const_set(:HTTP, real)
  end

  def test_a_subclass_with_its_own_initialize_keeps_no_connection
    server = with_server
    adapter = Class.new(ERPC::NetHttpAdapter) { def initialize(name); @name = name; end }.new("mine")
    2.times { WAYS.each_value { |call| assert_equal "/a", call.call(adapter, "#{server.url}/a", 5) } }
    assert_equal [1, 2, 3, 4], server.connections
    assert_nil adapter.close
  end
end
