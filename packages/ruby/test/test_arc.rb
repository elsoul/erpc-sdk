# frozen_string_literal: true

require_relative "test_helper"

class ArcTest < Minitest::Test
  include ChainReadsTestSupport

  def test_arc_reads_preserve_raw_units
    exercise_chain_reads(client_class: ERPC::ArcClient, rpc_client_name: "arc")
  end
end
