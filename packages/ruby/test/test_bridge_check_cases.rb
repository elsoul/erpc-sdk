# frozen_string_literal: true

require_relative "test_helper"

# The shared check cases of the bridge. Each one changes documents that pass as they are: what
# the caller gives, or what the servers answer.
class BridgeCheckCasesTest < Minitest::Test
  FIXTURE = File.expand_path("../../../registry/fixtures/mayan-swift-v2-check-cases.json", __dir__)
  METHODS = {
    "quote" => :quote_exact_input, "build" => :build_unsigned, "status" => :get_status,
    "prepareSourceSwap" => :prepare_source_swap, "buildLocalUnsigned" => :build_local_unsigned
  }.freeze

  def test_every_check_case_gets_the_shared_answer
    now, bases, cases = JSON.parse(File.read(FIXTURE)).values_at("nowSeconds", "bases", "cases")
    bases = bases.to_h { |base| [base.fetch("baseId"), base] }
    others = cases.filter_map do |entry|
      expected = entry.values_at("expected", "reason", "requests")
      actual = run_case(bases.fetch(entry.fetch("base")), entry, now)
      "#{entry.fetch("caseId")}: #{actual.inspect}, not #{expected.inspect}" unless actual == expected
    end
    assert others.empty?, others.join("\n")
  end

  private

  # What the client says to a case, why, and after how many requests.
  def run_case(base, entry, now)
    texts = changed_texts(base, entry)
    adapter = FakeHttpAdapter.new do
      count = adapter.requests.length
      status = count == entry.fetch("requests") ? entry.fetch("status", 200) : 200
      ERPC::HttpResponse.new(status: status, body: texts.fetch(base.fetch("answers").fetch(count - 1)))
    end
    answer, reason = answer(METHODS.fetch(base.fetch("method")), texts, adapter, now)
    [answer, reason, adapter.requests.length]
  end

  def answer(method, texts, adapter, now)
    request = JSON.parse(texts.fetch("request"))
    request["quote"]["rawSignedQuoteJson"] = texts["signedQuote"] if texts.key?("signedQuote") && request["quote"]
    client = ERPC::MayanSwiftV2BridgeClient.new(JSON.parse(texts.fetch("config")), http_adapter: adapter)
    client.instance_variable_set(:@clock, -> { now })
    client.public_send(method, request)
    "success"
  rescue ERPC::BridgeError => error
    [error.code, error.reason]
  rescue StandardError => error
    error.inspect
  end

  def changed_texts(base, entry)
    entry.fetch("replace").each_with_object(base.fetch("texts").dup) do |change, texts|
      name, from, to = change.values_at("text", "from", "to")
      before, after, more = texts.fetch(name).split(from, -1)
      raise "#{entry.fetch("caseId")}: #{name} does not have the text to replace once" if after.nil? || more

      texts[name] = "#{before}#{to * change.fetch("times", 1)}#{after}"
    end
  end
end
