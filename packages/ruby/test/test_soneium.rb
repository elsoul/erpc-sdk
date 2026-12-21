# frozen_string_literal: true

require_relative "test_helper"

class SoneiumTest < Minitest::Test
  include ChainReadsTestSupport

  def test_soneium_reads
    exercise_chain_reads(client_class: ERPC::SoneiumClient, rpc_client_name: "soneium")
  end
end
