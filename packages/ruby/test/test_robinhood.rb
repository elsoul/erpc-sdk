# frozen_string_literal: true

require_relative "test_helper"

class RobinhoodTest < Minitest::Test
  include ChainReadsTestSupport

  def test_robinhood_public_chain_reads
    exercise_chain_reads(client_class: ERPC::RobinhoodClient, rpc_client_name: "robinhood")
  end
end
