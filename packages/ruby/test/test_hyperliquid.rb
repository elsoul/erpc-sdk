# frozen_string_literal: true

require_relative "test_helper"

class HyperliquidTest < Minitest::Test
  include ChainReadsTestSupport

  def test_hyperliquid_reads
    exercise_chain_reads(client_class: ERPC::HyperliquidClient, rpc_client_name: "hyperliquid")
  end
end
