# frozen_string_literal: true

require_relative "test_helper"

# A Solana node gives two equal subscriptions of one connection the same id, except for slots.
# One request to unsubscribe ends them both.
module SubscriptionNode
  # A connection to such a node. After +hold+ it answers with the call of +release+.
  class Node
    attr_reader :sent, :known

    def initialize
      @sent = []
      @known = {}
      @next_id = 40
      @incoming = Queue.new
    end

    def hold
      @held = []
    end

    # All answers, or the first ones.
    def release(number = nil)
      @held.shift(number || @held.size).each { |answer| give(answer) }
      @held = nil unless number
    end

    def write_text(text)
      id, method, params = JSON.parse(text).values_at("id", "method", "params")
      answer = method.end_with?("Unsubscribe") ? forget(params.first) : { "result" => remember([method, params]) }
      @held ? @held << answer.merge("id" => id) : give(answer.merge("id" => id))
      @sent << method
    end

    def notify(id, value)
      give("method" => "notification", "params" => { "subscription" => id, "result" => value })
    end

    def read_message
      @incoming.pop.tap { |message| raise message if message.is_a?(Exception) }
    end

    def close
      @incoming << ERPC::TransportError.new("closed")
    end

    private

    def remember(call)
      id = (@known.key(call) unless call.first == "slotSubscribe") || (@next_id += 1)
      @known[id] = call
      id
    end

    def forget(id)
      @known.delete(id) ? { "result" => true } : { "error" => { "code" => -32_602, "message" => "Invalid subscription id." } }
    end

    def give(message)
      @incoming << JSON.generate({ "jsonrpc" => "2.0" }.merge(message))
    end
  end

  def setup
    @nodes = []
    @transport = ERPC::WebSocketJsonRpcTransport.new(
      "wss://node.example/", nil, 5, connection_factory: ->(*) { @nodes.push(Node.new).last }
    )
    @subscriptions = ERPC::SolanaSubscriptions.new(@transport)
  end

  def teardown
    @transport.close
  end

  def node
    @nodes.last
  end

  # Runs the block on a thread, and returns when its request has reached the node.
  def sending(method)
    count = node.sent.count(method)
    Thread.new { yield }.tap { Timeout.timeout(5) { sleep(0.001) until node.sent.count(method) > count } }
  end

  # The program does not wait for the answer.
  def giving_up(method, &request)
    sending(method, &request).kill.join
  end

  # Returns when the client has read everything that the node has sent, and has ended what the program
  # does not have.
  def catch_up(open)
    node.notify(open.id, :last)
    assert_equal "last", open.next(timeout: 5)
    @transport.__send__(:routes).instance_variable_get(:@ending)&.join(5)
  end
end
