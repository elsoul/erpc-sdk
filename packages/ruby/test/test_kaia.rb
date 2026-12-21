# frozen_string_literal: true

require_relative "test_helper"

class KaiaTest < Minitest::Test
  include ChainReadsTestSupport

  def test_kaia_reads
    exercise_chain_reads(client_class: ERPC::KaiaClient, rpc_client_name: "kaia")
  end
end
