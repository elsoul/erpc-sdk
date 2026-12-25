# frozen_string_literal: true

require_relative "test_helper"

# Changes one value at a time in a document that the bridge reads: a request of the caller,
# an answer of the provider, or an answer of the source chain. A test names the changes that
# may pass, and every other change has to be refused.
module BridgeChanges
  FIXTURES = File.expand_path("../../../registry/fixtures", __dir__)
  EVM_ADDRESS = "0x#{"1" * 40}"
  SOLANA_ADDRESS = "1" * 32
  MISSING = Object.new.freeze

  private

  # Fails unless the block refuses each change of the document with the code. The changes in
  # `passing` pass, and those in `codes` get another code: a place alone stands for all of its
  # changes. The document needs nothing of what is `unread`. Of a list, only the first entry
  # gets every change.
  def assert_refuses_changes(document, code, unread: [], passing: {}, codes: {}, &call)
    document = unread.reduce(document) { |rest, place| with(rest, place.split("."), MISSING) }
    seen = { passing: {}, codes: {} }
    call.call(document)
    try_changes(document, code, seen, [], document, &call)
    assert_equal({ passing: passing, codes: codes }, seen)
  end

  def try_changes(document, code, seen, place, value, &call)
    name = place.empty? ? "root" : place.join(".")
    tried = place.empty? ? changes(value) : changes(value).merge(missing: MISSING)
    tried = tried.slice(:other) if place.any? { |key| key.is_a?(Integer) && key.positive? }
    refused = Hash.new { |codes, other_code| codes[other_code] = [] }
    tried.each do |change, other|
      next if other == value

      call.call(with(document, place, other))
      (seen[:passing][name] ||= []) << change
    rescue ERPC::BridgeError => error
      refused[error.code] << change
    end
    refused.each do |other_code, refusals|
      next if other_code == code

      (seen[:codes][other_code] ||= []).concat(refused.length == 1 ? [name] : refusals.map { |change| "#{name} #{change}" })
    end
    keys = value.is_a?(Hash) ? value.keys : value.is_a?(Array) ? value.each_index : []
    keys.each { |key| try_changes(document, code, seen, place + [key], value[key], &call) }
  end

  # The changes to try at one place, each with a name.
  def changes(value)
    case value
    when Hash then { null: nil, text: "text", list: [], more: value.merge("more" => 1) }
    when Array then { null: nil, text: "text", object: {}, more: value + [value.last] }
    when String then { null: nil, number: 7, empty: "", space: "#{value} " }.merge(other_texts(value))
    when Integer then { null: nil, text: value.to_s, next: value + 1, fraction: value + 0.5, negative: -1 }
    when Float then { null: nil, text: value.to_s, next: value + 1, zero: 0, negative: -1.5 }
    when nil then { text: "text", object: {} }
    else { null: nil, text: value.to_s, other: !value }
    end
  end

  def other_texts(value)
    case value
    when /\A0x\h{40}\z/ then { other: EVM_ADDRESS, zero: "0x#{"0" * 40}", upper: "0x#{value[2..].upcase}", bare: value[2..] }
    when /\A0x\h*\z/ then { other: value.sub(/.\z/) { |digit| digit == "1" ? "2" : "1" }, odd: value[0...-1], long: "#{value}00", short: value[0, 10], none: "0x", bare: value[2..] }
    when /\A\d+\z/ then { next: (value.to_i + 1).to_s, padded: "0#{value}", zero: "0", one: "1", too_large: (2**64).to_s, integer: value.to_i }
    when /\A[1-9A-HJ-NP-Za-km-z]{32,44}\z/ then { other: SOLANA_ADDRESS, short: value[0...-1] }
    else { other: "other", case: value.swapcase }
    end
  end

  # The value with another one at one place inside it.
  def with(value, place, other)
    return other if place.empty?

    key, *rest = place
    key = Integer(key) if value.is_a?(Array)
    copy = value.dup
    if rest.empty? && other.equal?(MISSING)
      copy.is_a?(Hash) ? copy.delete(key) : copy.delete_at(key)
    else
      copy[key] = with(copy[key], rest, other)
    end
    copy
  end

  def assert_code(code, message = nil, &call)
    assert_equal code, assert_raises(ERPC::BridgeError, message, &call).code, message
  end
end

# The shared cases of a local build: what the caller passes, and what the servers answer.
module BridgeLocalCases
  include BridgeChanges

  RECORDS = JSON.parse(File.read(File.join(FIXTURES, "mayan-swift-v2-local-build-cases.json"))).freeze
  CASES = RECORDS.fetch("cases").to_h { |entry| [entry.fetch("caseId"), entry] }.freeze

  private

  # A client that gets the answers of the shared case, except for the given ones: those of
  # the source chain under the name of the method, or :accounts for those of a swap, and those of
  # the provider under :quote and :swap.
  def client(id, given = {}, settings = {})
    adapter = FakeHttpAdapter.new do |request|
      name = request[:body] ? name_of(request.fetch(:body)) : :swap
      answer = given.fetch(name) { answers(id).fetch(name) }
      answer.is_a?(ERPC::HttpResponse) ? answer : ERPC::HttpResponse.new(status: 200, body: JSON.generate(answer))
    end
    client = ERPC::MayanSwiftV2BridgeClient.new(CASES.fetch(id).fetch("config").merge("minimumQuoteValiditySeconds" => 0, **settings), http_adapter: adapter)
    client.instance_variable_set(:@clock, -> { order(id).fetch("quote").fetch("deadline").to_i - 1 })
    client
  end

  def name_of(body)
    body.include?('"dataSlice"') ? :accounts : JSON.parse(body).fetch("method", :quote)
  end

  def answers(id)
    (@answers ||= {})[id] ||= begin
      entry = CASES.fetch(id)
      chain = RECORDS.fetch("rpcMocks").select { |mock| entry.fetch("rpcMockIds").include?(mock.fetch("mockId")) }
      swap = RECORDS.fetch("sourceSwapMocks").select { |mock| entry.fetch("sourceSwapMockIds").include?(mock.fetch("mockId")) }
      names = chain.map { |mock| name_of(mock.fetch("request").fetch("body")) } + swap.map { :swap }
      names.zip((chain + swap).map { |mock| JSON.parse(mock.fetch("response").fetch("body")) }).to_h
    end
  end

  # What the caller of the shared case passes.
  def order(id)
    (@orders ||= {})[id] ||= begin
      entry = CASES.fetch(id)
      quote = RECORDS.fetch("quotes").find { |record| record.fetch("quoteId") == entry.fetch("quoteId") }.fetch("normalizedQuote")
      entry.fetch("context").slice("swapperAddress", "destinationAddress", "orderNonce").merge("quote" => quote)
    end
  end

  def plan(id)
    preparation = CASES.fetch(id).fetch("sourceSwapPlanRef")
    client(preparation).prepare_source_swap(order(preparation))
  end
end
