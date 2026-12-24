# frozen_string_literal: true

require "net/protocol"
require "timeout"

module ERPC
  # Timeout.timeout for work that has another time limit inside or around it. Net::HTTP has one
  # while it connects, and a program may put its own around a call.
  #
  # When both limits end before the thread goes on, Ruby raises two alarms in it. The first one
  # ends the work. The second one waits for the next blocking operation, and by then the call has
  # returned and the program does something else.
  module TimeLimit
    # Not a StandardError, so that an adapter of the caller does not rescue it. For the same reason,
    # a limit inside another one passes on the alarm of that one as it is.
    class Alarm < Exception # rubocop:disable Lint/InheritException
      attr_reader :limit

      # When the program interrupts a call while Timeout.timeout starts, the limit stays, and would raise
      # this long after the call. In Ruby 3.1 each limit has a thread, which can end here. In later versions
      # they share one, so the program gets an error, but one that it can rescue as usual.
      def self.exception(limit)
        return super unless limit.over

        Thread.exit if ::Timeout::VERSION.start_with?("0.2.")
        ::Timeout::Error.new("execution expired")
      end

      def initialize(limit)
        super("execution expired")
        @limit = limit
      end
    end
    Limit = Struct.new(:over)

    ALARMS = [Alarm, Net::OpenTimeout].freeze
    LATER = ALARMS.to_h { |alarm| [alarm, :never] }.freeze
    NOW = ALARMS.to_h { |alarm| [alarm, :immediate] }.freeze
    ALL_LATER = { Object => :never }.freeze

    # Raises Timeout::Error when the work takes longer. With nil, the work sets its limit itself.
    def self.run(seconds, &work)
      limit = Limit.new
      Thread.handle_interrupt(LATER) do
        Timeout.timeout(seconds, Alarm, limit) { Thread.handle_interrupt(NOW, &work) }
      ensure
        # Nothing may end this early, or an alarm that is left would replace what the program has raised.
        Thread.handle_interrupt(ALL_LATER) do
          limit.over = true
          drop_alarms(limit) if Thread.pending_interrupt?
        end
      end
    rescue Alarm => alarm
      raise unless alarm.limit.equal?(limit)

      raise ::Timeout::Error, "execution expired"
    end

    # Returns the next item of a queue that never has nil, or raises Timeout::Error. Since Ruby 3.2 a queue
    # has a limit of its own. It costs less, and leaves nothing when the program interrupts the call.
    if RUBY_VERSION < "3.2"
      def self.pop(queue, seconds)
        run(seconds) { queue.pop }
      end
    else
      def self.pop(queue, seconds)
        queue.pop(timeout: seconds) || raise(::Timeout::Error, "execution expired")
      end
    end

    # Starts a thread that the program does not know. Inside ALL_LATER it would inherit that, and then the
    # program could not end while it runs.
    def self.start_thread(&work)
      thread = Thread.new { Thread.handle_interrupt(Object => :immediate, &work) }
      thread.report_on_exception = false
      thread
    end

    # The work has ended, so its limits do not matter any more. Those around it do.
    def self.drop_alarms(limit)
      others = []
      begin
        Thread.handle_interrupt(NOW) { Thread.pass }
      rescue *ALARMS => alarm
        others << alarm unless alarm.is_a?(Net::OpenTimeout) || alarm.limit.equal?(limit)
        retry
      end
      others.each { |alarm| Thread.current.raise(alarm) }
    end
    private_class_method :drop_alarms
  end
  private_constant :TimeLimit
end
