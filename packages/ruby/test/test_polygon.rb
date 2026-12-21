# frozen_string_literal: true

require_relative "test_helper"

class PolygonTest < Minitest::Test
  include ChainReadsTestSupport

  def test_polygon_reads
    exercise_chain_reads(client_class: ERPC::PolygonClient, rpc_client_name: "polygon")
  end
end
