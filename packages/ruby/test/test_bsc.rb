# frozen_string_literal: true

require_relative "test_helper"

class BscTest < Minitest::Test
  include ChainReadsTestSupport

  def test_bsc_reads
    exercise_chain_reads(client_class: ERPC::BscClient, rpc_client_name: "bsc")
  end
end
