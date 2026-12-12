# frozen_string_literal: true

require_relative "test_helper"

class RestTest < Minitest::Test
  def test_usage_validates_year_month_before_transport
    adapter = FakeHttpAdapter.new { raise "network should not be reached" }
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "secret"), http_adapter: adapter)

    assert_raises(ERPC::ConfigError) { erpc.usage.get_monthly_api_key_usage("2026-13") }
    assert_empty adapter.requests
  ensure
    erpc&.close
  end

  def test_usage_unwraps_and_validates_envelope
    usage = {
      "apiKeys" => [],
      "chains" => [],
      "hasStrandedUsage" => false,
      "keyCount" => 0,
      "totalCount" => 0,
      "totalCredits" => 0,
      "updatedAt" => nil,
      "yearMonth" => "2026-08"
    }
    adapter = FakeHttpAdapter.new do |request|
      assert_includes URI.decode_www_form(URI.parse(request[:url]).query), ["yearMonth", "2026-08"]
      ERPC::HttpResponse.new(status: 200, body: JSON.generate("success" => true, "message" => usage))
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "secret"), http_adapter: adapter)

    assert_equal usage, erpc.usage.get_monthly_api_key_usage("2026-08")
  ensure
    erpc&.close
  end

  def test_cloud_rejects_non_local_http_and_redacts_token
    assert_raises(ERPC::ConfigError) do
      ERPC::CloudClientConfig.new(access_token: "token", endpoint: "http://example.test")
    end
    config = ERPC::CloudClientConfig.new(access_token: " top-secret ", endpoint: "http://localhost:9000/")
    refute_includes config.inspect, "top-secret"
    assert_equal "http://localhost:9000/", config.endpoint
  end

  def test_cloud_catalog_and_resource_paths_are_scoped_reads
    paths = []
    adapter = FakeHttpAdapter.new do |request|
      uri = URI.parse(request[:url])
      paths << uri.path
      assert_equal "Bearer access", request[:headers]["authorization"]
      if uri.path.end_with?("/catalog")
        body = {
          "success" => true,
          "message" => {
            "offerings" => [{
              "id" => "vps-small",
              "kind" => "vps",
              "name" => "Small",
              "description" => "Small compute",
              "regions" => ["eu"],
              "capabilities" => ["compute"]
            }]
          }
        }
      else
        body = {
          "success" => true,
          "message" => { "resource" => { "id" => "a/b", "kind" => "vps", "status" => "ready" } }
        }
      end
      ERPC::HttpResponse.new(status: 200, body: JSON.generate(body))
    end
    cloud = ERPC::CloudClient.new(
      ERPC::CloudClientConfig.new(access_token: "access", endpoint: "https://example.test/base"),
      http_adapter: adapter
    )

    assert_equal "vps-small", cloud.catalog.list.first["id"]
    assert_equal "ready", cloud.resources.get("a/b")["status"]
    assert_equal ["/base/v4/cloud/catalog", "/base/v4/cloud/resources/a%2Fb"], paths
  end

  def test_invalid_account_response_is_rejected
    adapter = FakeHttpAdapter.new do
      ERPC::HttpResponse.new(status: 200, body: JSON.generate("plan" => "unknown"))
    end
    erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: "secret"), http_adapter: adapter)

    assert_raises(ERPC::InvalidResponseError) { erpc.account.get_token_balance }
  ensure
    erpc&.close
  end
end
