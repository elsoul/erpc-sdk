# frozen_string_literal: true

# How a notification gets to its subscriptions, and how the end of one waits for its block.

module ERPC
  # The blocks that get a notification: those of the subscriptions with its id, and those that get every
  # one. A lookup finds them, so the time does not grow with the number of the other subscriptions.
  #
  # The server may send notifications before the answer that has the id. What arrives meanwhile is kept
  # once for all calls that wait, and dropped when none of them needs it any more.
  class NotificationRoutes
    EVERY = :every

    def initialize
      @mutex = Lock.new
      # Each call of the program has a number. A later one has a higher number.
      @newest = 0
      # The blocks by place, and there by the number of their call. A place is EVERY, or a connection
      # and an id.
      @open = {}
      @places = {}
      # The number of each call that waits for its answer.
      @waiting = {}
      # What arrives meanwhile, by connection and id, each with the newest number of that moment.
      @early = {}
      @newest_at_cleanup = 0
      # What ends each subscription that the server has started and the program does not have, by place.
      @unwanted = {}
      # The thread that does so.
      @ending = nil
      @ended = ConditionVariable.new
      # The last connection on which the program has subscribed itself.
      @left_alone = nil
    end

    # Returns the connection of the block, for the request that starts a subscription. When +call+ is
    # not one of those that wait, the program subscribes itself. The client does not know the id of
    # that. It may be the one of an unwanted subscription, so from now on none is ended there.
    def connection_for(call)
      @mutex.synchronize do
        wait_for_ending
        yield.tap { |connection| @left_alone = connection.object_id unless @waiting.key?(call) }
      end
    end

    # Keeps what arrives from now on, until +add+ or +remove+.
    def keep_for(call)
      @mutex.synchronize do
        wait_for_ending
        @waiting[call] = @newest += 1
      end
    end

    # The block gets every notification, until the returned Proc is called.
    def listen(block)
      call = Object.new
      @mutex.synchronize { put(call, @newest += 1, EVERY, block) }
      -> { remove(call) }
    end

    # The block receives the results for the id from now on. Returns those that have arrived before.
    # +leave+ ends the subscription on the server, without a wait for the answer. It returns false when
    # the server does not read.
    def add(call, connection, id, leave = nil, &receive)
      @mutex.synchronize do
        number = @waiting[call]
        place = [connection.object_id, id]
        unless number # The program has stopped waiting.
          drop(call, place, leave)
          next []
        end
        put(call, number, place, ->(notification) { receive.call(notification["params"]["result"]) }, leave)
        results = since(number, @early.fetch(place, []))
        stop_waiting(call)
        results.map(&:last)
      end
    end

    # With +unwanted+, the server may still have the subscription. Otherwise it has ended it, and the
    # equal ones with it.
    def remove(call, unwanted: false)
      @mutex.synchronize do
        place, number, leave = @places.delete(call)
        blocks = @open.fetch(place, {})
        blocks.delete(number)
        @open.delete(place) if blocks.empty?
        @unwanted.delete(place) unless unwanted
        drop(call, place, (leave if unwanted))
      end
    end

    # The blocks that get the notification, in the order of the calls. Its result is kept for the calls
    # that wait.
    def blocks_for(connection, notification)
      params = notification["params"]
      place = [connection.object_id, params["subscription"]] if params.is_a?(Hash) && params.key?("result")
      @mutex.synchronize do
        (@early[place] ||= []) << [@newest, params["result"]] if place && !@waiting.empty?
        @open.fetch(EVERY, {}).merge(@open.fetch(place, {})).sort.map(&:last)
      end
    end

    private

    def put(call, number, place, block, leave = nil)
      @places[call] = [place, number, leave]
      (@open[place] ||= {})[number] = block
    end

    def drop(call, place, leave)
      @unwanted[place] = leave if leave
      stop_waiting(call)
    end

    # Not while a call waits. A Solana node gives equal subscriptions one id and ends them together, and
    # the answer to that call may be this id. A thread of its own does it: the program does not interrupt
    # that one, and only the next call waits for a server that does not read.
    def end_unwanted
      @unwanted.delete_if { |place, _leave| @open.key?(place) || place.first == @left_alone }
      return if @ending || @unwanted.empty?

      @ending = TimeLimit.start_thread { @mutex.synchronize { send_ends } }
    end

    # The lock is free during each request. When the server does not read, the rest stays for the next time.
    # Otherwise the next call would wait as long as the time limit for each of them.
    def send_ends
      while (place, leave = @unwanted.first)
        @mutex.unlock
        sent = begin
          leave.call
        ensure
          @mutex.lock
        end
        break unless sent

        @unwanted.delete(place)
      end
    ensure
      @ending = nil
      @ended.broadcast
    end

    def wait_for_ending
      @ended.wait(@mutex) while @ending
    end

    def since(number, results)
      results.drop_while { |newest, _result| newest < number }
    end

    def stop_waiting(call)
      @waiting.delete(call)
      if @waiting.empty?
        end_unwanted
        return @early.clear
      end

      oldest = @waiting.first.last
      # The rest looks at everything. It does so again only when all calls of now have ended, so that
      # many calls at once stay fast.
      return unless oldest > @newest_at_cleanup

      @early.transform_values! { |results| since(oldest, results) }
      @early.delete_if { |_place, results| results.empty? }
      @newest_at_cleanup = @newest
    end
  end
  private_constant :NotificationRoutes

  # The runs of the block of a subscription. A transport of the caller may have several threads.
  class BlockRuns
    def initialize
      @mutex = Lock.new
      @ended = ConditionVariable.new
      @threads = {}
    end

    def run
      key = Object.new
      @mutex.synchronize { @threads[key] = Thread.current }
      yield
    ensure
      @mutex.synchronize do
        @threads.delete(key)
        @ended.broadcast
      end
    end

    # Waits for the runs in other threads. In the block itself, this returns at once.
    def wait(limit)
      over = now + limit if limit
      @mutex.synchronize do
        until @threads.values.all?(Thread.current)
          left = over - now if over
          raise TimeoutError, limit unless left.nil? || left.positive?

          @ended.wait(@mutex, left)
        end
      end
    end

    private

    def now
      Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end
  end
  private_constant :BlockRuns
end
