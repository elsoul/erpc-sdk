# frozen_string_literal: true

module ERPC
  # A Mutex for threads that the program may interrupt, as Timeout.timeout does. When that happens to
  # one that has just got its turn, Ruby does not wake the next one, which then waits until somebody
  # else uses the lock.
  class Lock < Mutex
    def synchronize
      result = super
      done = true
      result
    ensure
      # In one step, because an interruption between the two would leave the lock taken for ever.
      Thread.handle_interrupt(Object => :never) { unlock if try_lock } unless done
    end
  end
  private_constant :Lock
end
