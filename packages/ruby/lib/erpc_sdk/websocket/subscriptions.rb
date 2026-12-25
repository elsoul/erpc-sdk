# frozen_string_literal: true

# Subscriptions, and the Ethereum and Solana calls that start them.

module ERPC
  # The last item of a subscription. +error+ says why the connection was lost, if that is known.
  SubscriptionEnd = Struct.new(:lost, :error)
  private_constant :SubscriptionEnd

  class RpcSubscription
    include Enumerable

    attr_reader :id

    def initialize(id, queue, unsubscribe)
      @id = id
      @queue = queue
      @unsubscribe = unsubscribe
      @closed = false
      @wait_for_block = nil
    end

    def each
      return enum_for(:each) unless block_given?

      loop { yield self.next }
    rescue StopIteration
      self
    end

    # Raises StopIteration after +unsubscribe+ or +close+, and TransportError when the connection is lost.
    def next(timeout: nil)
      raise StopIteration if @closed && @queue.empty?

      value = timeout.nil? ? @queue.pop : TimeLimit.run(timeout) { @queue.pop }
      return value unless value.is_a?(SubscriptionEnd)

      @queue << value
      # A copy, so that each call has a backtrace of its own.
      raise (value.error || Failure.closed).dup.tap { |copy| copy.set_backtrace(nil) } if value.lost

      raise StopIteration
    rescue ::Timeout::Error
      raise TimeoutError, timeout, cause: nil
    end

    # Ends this subscription, and no other one that has the same id. After that its block does not run
    # any more, except when this is called in the block itself.
    def unsubscribe
      result = @closed || @unsubscribe.call
      return result unless result

      @closed = true
      @wait_for_block&.call
      result
    end

    private

    attr_writer :wait_for_block
  end

  class SubscriptionsBase
    def initialize(transport)
      @transport = transport
      # For each connection and id, the blocks that end the open subscriptions with them, by their queue.
      # A Solana node gives equal subscriptions of one connection the same id, also when they belong to
      # several of these objects.
      @mutex, @open = own_transport? ? transport.__send__(:subscriptions) : [Lock.new, {}]
    end

    def endpoint
      @transport.endpoint
    end

    def on_notification(listener = nil, &block)
      @transport.on_notification(listener, &block)
    end

    def raw(method, params = nil)
      @transport.request(method, params)
    end

    def close
      @transport.close
    end

    private

    # False with a transport of the caller.
    def own_transport?
      @transport.instance_of?(WebSocketJsonRpcTransport)
    end

    # The connection of the message that is read now. On the next one, an id may mean another
    # subscription. A transport of the caller does not tell, so with one of those it is nil.
    def present_connection
      @transport.__send__(:connection) if own_transport?
    end

    # A transport of the caller does not tell its own.
    def time_limit
      own_transport? ? @transport.__send__(:timeout) : DEFAULT_TIMEOUT
    end

    # A transport of the caller does not say why it has ended.
    def on_end(finish)
      return @transport.on_end(&finish) unless own_transport?

      @transport.__send__(:on_end_with_error) { |error| finish.call(!error.nil?, error) }
    end

    def id?(value)
      value.is_a?(Integer) || value.is_a?(String)
    end

    def request_end(connection, method, id, &on_result)
      return @transport.request(method, [id], &on_result) unless connection

      @transport.__send__(:request_on, connection, method, [id], &on_result)
    end

    # After a notification for which +last+ is true, the server has ended the subscription.
    def subscribe_to(subscribe_method, params, unsubscribe_method, listener, last: nil)
      queue = Queue.new
      subscription_id = nil
      connection = nil
      place = nil
      leaving = false
      ended = nil
      # What gets the answer. The routes know the call by it.
      answered = nil
      block_runs = BlockRuns.new
      routes = own_transport? ? @transport.__send__(:routes) : NotificationRoutes.new
      removers = [-> { routes.remove(answered) }]
      # Without +lost+, the server has ended it, maybe together with an equal one. A program that did not
      # ask for that hears of it as of a lost connection.
      finish = lambda do |lost = nil, error = nil|
        @mutex.synchronize do
          lost = !leaving if lost.nil?
          equal = @open.fetch(place, {})
          equal.delete(queue)
          @open.delete(place) if equal.empty?
          queue << (ended = SubscriptionEnd.new(lost, error)) unless ended
        end
        removers.each(&:call)
      end
      receive = lambda do |result|
        block_runs.run do
          # Another thread may have ended it in this moment.
          next unless @mutex.synchronize { queue << result unless ended }

          finish.call(false) if last&.call(result)
          listener&.call(result)
        end
      end
      # Returns a Proc that delivers what has arrived before the answer.
      start = lambda do |id|
        connection = present_connection
        place = [connection.object_id, id]
        @mutex.synchronize { (@open[place] ||= {})[queue] = finish unless ended }
        subscription_id = id
        leave = -> { @transport.__send__(:end_on_server, connection, unsubscribe_method, id) } if connection && id?(id)
        early = routes.add(answered, connection, id, leave, &receive)
        # The program may have stopped waiting in this moment.
        removers.each(&:call) if ended
        lambda do
          early.each do |result|
            receive.call(result)
          rescue StandardError
            next
          end
        end
      end
      answered = proc do |result|
        removers << on_end(finish)
        start.call(result)
      end
      # The server may send notifications before its answer.
      routes.keep_for(answered)
      # A transport of the caller gives each subscription all notifications.
      unless own_transport?
        removers << @transport.on_notification do |notification|
          routes.blocks_for(nil, notification).each { |block| block.call(notification) }
        end
      end
      # The notifications that follow the answer may be read before this thread wakes up.
      id = @transport.request(subscribe_method, params, &answered)
      raise InvalidResponseError, "ERPC returned an invalid subscription id" unless id?(id)

      # A transport of the caller may not call the block.
      start.call(id).call unless subscription_id
      # Its last notification, +close+ or the end of an equal one may come before the answer to a request
      # to unsubscribe.
      over = -> { !ended.nil? && !ended.lost }
      unsubscribe = lambda do
        # One request ends all equal ones, so only the last one sends it, and after its end none does.
        # This is one step, so that of two threads the second one sends it.
        is_last = @mutex.synchronize do
          leaving = true
          equal = @open.fetch(place, {})
          equal.delete(queue) if equal.size > 1
          equal.key?(queue)
        end
        unless is_last
          # The program may give up the other one in this moment, and then this is the last one.
          routes.remove(answered, unwanted: true)
          finish.call(false)
          next true
        end

        # The connection may end before this thread wakes up.
        result = request_end(connection, unsubscribe_method, subscription_id) do |value|
          # Also the equal ones that started while the request was on its way. They would wait for ever.
          @mutex.synchronize { @open.fetch(place, {}).values }.each(&:call) if value == true
        end
        raise InvalidResponseError, "ERPC returned an invalid unsubscribe result" unless [true, false].include?(result)

        finish.call(false) if result
        result || over.call
      rescue Error
        raise unless over.call

        true
      end
      subscription = RpcSubscription.new(subscription_id, queue, unsubscribe).tap do |started|
        started.__send__(:wait_for_block=, -> { block_runs.wait(time_limit) })
      end
    ensure
      # Also when the caller interrupts the wait, for example with Timeout.timeout. A second interruption
      # waits for this.
      unless subscription
        Thread.handle_interrupt(TimeLimit::ALL_LATER) do
          routes&.remove(answered, unwanted: true)
          finish&.call(false)
        end
      end
    end
  end

  class EthereumSubscriptions < SubscriptionsBase
    def subscribe(subscription, *options, listener: nil, &block)
      result = subscribe_to("eth_subscribe", [subscription, *options], "eth_unsubscribe", listener || block)
      unless result.id.is_a?(String)
        result.unsubscribe
        raise InvalidResponseError, "ERPC returned an invalid subscription id"
      end
      result
    end
  end

  class SolanaSubscriptions < SubscriptionsBase
    # A transaction has been processed when "err" is there. A "value" of
    # "receivedSignature" comes before that.
    SIGNATURE_RESULT = ->(result) { result.is_a?(Hash) && result["value"].is_a?(Hash) && result["value"].key?("err") }
    private_constant :SIGNATURE_RESULT

    def account_subscribe(address, options = nil, listener: nil, &block)
      numeric_subscribe("accountSubscribe", with_options(address, options), "accountUnsubscribe", listener || block)
    end

    def transaction_subscribe(filter, options = nil, listener: nil, &block)
      numeric_subscribe("transactionSubscribe", with_options(filter, options), "transactionUnsubscribe", listener || block)
    end

    # Gives {"context", "value" => {"pubkey", "account"}} for each changed account of the program.
    def program_subscribe(program, options = nil, listener: nil, &block)
      numeric_subscribe("programSubscribe", with_options(program, options), "programUnsubscribe", listener || block)
    end

    # Gives {"context", "value" => {"signature", "err", "logs"}} for each transaction. The filter
    # is "all", "allWithVotes", or { mentions: [address] }.
    def logs_subscribe(filter, options = nil, listener: nil, &block)
      numeric_subscribe("logsSubscribe", with_options(filter, options), "logsUnsubscribe", listener || block)
    end

    # Gives {"context", "value" => {"err"}} once, and then the subscription ends. "err" is nil
    # when the transaction succeeded. With the option enableReceivedNotification, a "value"
    # of "receivedSignature" may come first.
    def signature_subscribe(signature, options = nil, listener: nil, &block)
      params = with_options(signature, options)
      numeric_subscribe("signatureSubscribe", params, "signatureUnsubscribe", listener || block, last: SIGNATURE_RESULT)
    end

    # Gives {"slot", "parent", "root"} for each slot.
    def slot_subscribe(listener: nil, &block)
      numeric_subscribe("slotSubscribe", [], "slotUnsubscribe", listener || block)
    end

    # Gives the number of each new root slot.
    def root_subscribe(listener: nil, &block)
      numeric_subscribe("rootSubscribe", [], "rootUnsubscribe", listener || block)
    end

    def raw_subscribe(subscribe_method, params, unsubscribe_method, listener: nil, &block)
      subscribe_to(subscribe_method, params, unsubscribe_method, listener || block)
    end

    private

    def with_options(target, options)
      options.nil? ? [target] : [target, options]
    end

    def numeric_subscribe(subscribe_method, params, unsubscribe_method, listener, last: nil)
      result = subscribe_to(subscribe_method, params, unsubscribe_method, listener, last: last)
      unless result.id.is_a?(Integer)
        result.unsubscribe
        raise InvalidResponseError, "ERPC returned an invalid subscription id"
      end
      result
    end
  end
end
