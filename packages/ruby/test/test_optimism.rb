# frozen_string_literal: true

require_relative "test_helper"

class OptimismTest < Minitest::Test
  include ChainReadsTestSupport

  def test_optimism_reads
    exercise_chain_reads(client_class: ERPC::OptimismClient, rpc_client_name: "optimism")
  end
end
