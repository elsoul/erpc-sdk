# frozen_string_literal: true

require_relative "test_helper"

class MonadTest < Minitest::Test
  include ChainReadsTestSupport

  def test_monad_reads
    exercise_chain_reads(client_class: ERPC::MonadClient, rpc_client_name: "monad")
  end
end
