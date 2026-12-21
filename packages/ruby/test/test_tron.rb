# frozen_string_literal: true

require_relative "test_helper"

class TronTest < Minitest::Test
  include ChainReadsTestSupport

  def test_chain_reads_use_the_tron_endpoint
    exercise_chain_reads(client_class: ERPC::TronClient, rpc_client_name: "tron")
  end
end
