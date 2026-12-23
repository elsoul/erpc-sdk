# frozen_string_literal: true

# Subscriptions, and the Ethereum and Solana calls that start them.

module ERPC
  # The last item of a subscription.
  SubscriptionEnd = Struct.new(:lost)
  private_constant :SubscriptionEnd

  class RpcSubscription
    include Enumerable

    attr_reader :id

    def initialize(id, queue, unsubscribe)
      @id = id
      @queue = queue
      @unsubscribe = unsubscribe
      @closed = false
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

      value = timeout.nil? ? @queue.pop : Timeout.timeout(timeout) { @queue.pop }
      return value unless value.is_a?(SubscriptionEnd)

      @queue << value
      raise TransportError, "ERPC WebSocket connection closed" if value.lost

      raise StopIteration
    rescue ::Timeout::Error
      raise TimeoutError, timeout, cause: nil
    end

    def unsubscribe
      return true if @closed

      result = @unsubscribe.call
      @closed = true if result
      result
    end
  end

  class SubscriptionsBase
    def initialize(transport)
      @transport = transport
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

    def subscribe_to(subscribe_method, params, unsubscribe_method, listener)
      queue = Queue.new
      subscription_id = nil
      ended = false
      mutex = Mutex.new
      removers = []
      finish = lambda do |lost|
        next if mutex.synchronize { ended.tap { ended = true } }

        removers.each(&:call)
        queue << SubscriptionEnd.new(lost)
      end
      removers << @transport.on_notification do |notification|
        raw_params = notification["params"]
        next unless raw_params.is_a?(Hash) && raw_params["subscription"] == subscription_id && raw_params.key?("result")

        result = raw_params["result"]
        queue << result
        listener&.call(result)
      end
      # The notifications that follow the answer may be read before this thread wakes up.
      subscription_id = @transport.request(subscribe_method, params) do |result|
        removers << @transport.on_end(&finish)
        subscription_id = result
      end
      unless subscription_id.is_a?(Integer) || subscription_id.is_a?(String)
        raise InvalidResponseError, "ERPC returned an invalid subscription id"
      end
      unsubscribe = lambda do
        # The next connection may use this id for another subscription.
        next true if ended

        # The connection may end before this thread wakes up.
        result = @transport.request(unsubscribe_method, [subscription_id]) { |value| finish.call(false) if value == true }
        raise InvalidResponseError, "ERPC returned an invalid unsubscribe result" unless [true, false].include?(result)

        finish.call(false) if result
        result
      end
      subscription = RpcSubscription.new(subscription_id, queue, unsubscribe)
    ensure
      # Also when the caller interrupts the wait, for example with Timeout.timeout.
      removers&.each(&:call) unless subscription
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
    def account_subscribe(address, options = nil, listener: nil, &block)
      params = [address]
      params << options unless options.nil?
      numeric_subscribe("accountSubscribe", params, "accountUnsubscribe", listener || block)
    end

    def transaction_subscribe(filter, options = nil, listener: nil, &block)
      params = [filter]
      params << options unless options.nil?
      numeric_subscribe("transactionSubscribe", params, "transactionUnsubscribe", listener || block)
    end

    def raw_subscribe(subscribe_method, params, unsubscribe_method, listener: nil, &block)
      subscribe_to(subscribe_method, params, unsubscribe_method, listener || block)
    end

    private

    def numeric_subscribe(subscribe_method, params, unsubscribe_method, listener)
      result = subscribe_to(subscribe_method, params, unsubscribe_method, listener)
      unless result.id.is_a?(Integer)
        result.unsubscribe
        raise InvalidResponseError, "ERPC returned an invalid subscription id"
      end
      result
    end
  end
end
