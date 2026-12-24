# frozen_string_literal: true

require "net/http"

module ERPC
  # The connections of one adapter. Those to a URL in `keep_open` stay open for later calls,
  # and each one serves one call at a time.
  class HttpConnections
    IDLE_SECONDS = 30
    IDLE_PER_TARGET = 20
    Idle = Struct.new(:target, :http, :since)

    def initialize(keep_open)
      @keep_open = Array(keep_open).map do |url|
        origin(url.is_a?(URI::HTTP) ? url : URI.parse(URLs.normalize_endpoint(url)))
      end
      @lock = Lock.new
      @pid = Process.pid
      @idle = []
      @closed = false
    end

    # Lends a connection to the block for one exchange. The block returns true when it
    # has read the whole answer. Otherwise the connection is closed, because the next
    # call would receive what is left of this answer.
    def start(uri, timeout, &block)
      return Exchange.start(uri, timeout, &block) unless @keep_open.include?(origin(uri))

      target = target_of(uri)
      http = take(target) || Exchange.start(uri, timeout)
      http.keep_alive_timeout = IDLE_SECONDS
      http.open_timeout = http.read_timeout = http.write_timeout = timeout
      complete = yield(http)
    ensure
      kept = keep(target, http) if complete == true
      http.finish unless http.nil? || kept
    end

    # Closes the idle connections. A later call opens a connection and closes it.
    def close
      @closed = true
      locked do
        idle.pop.http.finish until idle.empty?
      end
    end

    # A proxy URL may hold a password.
    def inspect
      "#<#{self.class}>"
    end

    private

    def origin(uri)
      [uri.scheme, uri.host&.downcase, uri.port]
    end

    # The environment names the proxy, and may change between two calls.
    def target_of(uri)
      [*origin(uri), Net::HTTP.new(uri.host, uri.port).proxy_uri]
    end

    def take(target)
      locked do
        expired, @idle = idle.partition { |entry| now - entry.since > IDLE_SECONDS }
        expired.each { |entry| entry.http.finish }
        while (index = idle.rindex { |entry| entry.target == target })
          http = idle.delete_at(index).http
          return http if silent?(http)

          http.finish
        end
      end
    end

    def keep(target, http)
      locked do
        next if @closed || idle.count { |entry| entry.target == target } >= IDLE_PER_TARGET

        idle << Idle.new(target, http, now)
      end
    end

    # A signal handler cannot take a lock. A call there uses a connection of its own.
    def locked(&block)
      @lock.synchronize(&block)
    rescue ThreadError
      nil
    end

    # A forked process shares the sockets of its parent. Closing one here would end the
    # TLS session of the parent, so they are only forgotten.
    def idle
      @pid, @idle = Process.pid, [] unless @pid == Process.pid
      @idle
    end

    # Net::HTTP would take bytes that came after the last answer for the next answer.
    def silent?(http)
      http.read_timeout = 0
      http.instance_variable_get(:@socket).read(1)
      false
    rescue Net::ReadTimeout
      true
    rescue *HTTP_LIBRARY_ERRORS, NoMethodError # a library that fakes answers has its own socket
      false
    end

    def now
      Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end
  end
  private_constant :HttpConnections
end
