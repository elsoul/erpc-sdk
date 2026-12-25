# frozen_string_literal: true

require_relative "lock"

module ERPC
  # A lock for work that takes long. Threads get it in the order in which they ask for it. With a Mutex,
  # one that asks again at once is faster than those that wait, and they wait as long as it goes on.
  class Turns
    # The place of a thread in the line. The thread keeps it locked until it has ended its work, or has
    # left the line.
    class Place < Lock
      attr_accessor :before
    end
    private_constant :Place

    def initialize
      @lock = Lock.new
      @last = nil
      @current = nil
    end

    def synchronize
      # As with a Mutex. Behind a thread that waits for it, this one would wait for ever.
      raise ThreadError, "deadlock; recursive locking" if @current&.owned?

      place = Place.new
      place.synchronize do
        @lock.synchronize do
          place.before = @last
          @last = place
        end
        # One that has left before its turn still has a place before it. Then this one waits for that.
        place.before.synchronize { place.before = place.before.before } while place.before
        @current = place
        yield
      end
    end
  end
  private_constant :Turns
end
