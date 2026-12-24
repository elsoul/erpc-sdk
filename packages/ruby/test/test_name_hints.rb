# frozen_string_literal: true

require "open3"
require "rbconfig"

require_relative "test_helper"

# The error for a wrong name gives the near one, or the namespace that has the method.
class NameHintsTest < Minitest::Test
  def setup
    @erpc = ERPC::Client.new(api_key: "key")
  end

  def teardown
    @erpc.close
  end

  def hint(*names) = "\nDid you mean?  #{names.join("\n               ")}"

  def test_a_misspelled_name
    rpc = @erpc.solana.rpc
    { get_slto: "get_slot", getSlto: "getSlot", get_token_acount_balance: "get_token_account_balance" }.each do |name, near|
      error = assert_raises(NoMethodError) { rpc.public_send(name, 1) }
      assert_equal "undefined method '#{name}' for an instance of ERPC::RpcNamespace#{hint(near)}", error.message
      assert_equal [name, [1], rpc], [error.name, error.args, error.receiver]

      error = assert_raises(ERPC::ConfigError) { rpc.request(name) }
      assert_equal "#{name.inspect} is not in this namespace; use raw for forward-compatible methods#{hint(near)}", error.message
    end
  end

  def test_a_method_that_is_called_on_the_chain
    evm = %w[ethereum base arbitrum polygon bsc optimism kaia soneium monad hyperliquid arc robinhood tron]
    index = %w[c_chain_blocks p_chain_blocks x_chain_blocks x_chain_transactions]
    evm.to_h { |chain| ["#{chain}.eth_chain_id", %w[rpc]] }.merge(
      "solana.get_slot" => %w[rpc], "solana.getSlot" => %w[rpc], "solana.get_asset" => %w[das],
      "solana.slot_subscribe" => %w[subscriptions], "avalanche.get_height" => %w[x_chain p_chain],
      "avalanche.index.get_index" => index, "bitcoin.get_block_count" => %w[rpc], "near.status" => %w[rpc],
      "tron.get_now_block" => %w[wallet wallet_solidity], "sui.get_object" => %w[grpc]
    ).each do |call, namespaces|
      *path, name = call.split(".")
      client = path.reduce(@erpc) { |object, part| object.public_send(part) }
      error = assert_raises(NoMethodError) { client.public_send(name) }
      names = namespaces.map { |namespace| "#{namespace}.#{name}" }
      assert_equal "undefined method '#{name}' for an instance of #{client.class}#{hint(*names)}", error.message
    end
  end

  def test_the_error_points_at_the_line_of_the_caller
    [-> { @erpc.solana.rpc.get_slto }, -> { @erpc.solana.get_slot }].each do |call|
      error = assert_raises(NoMethodError, &call)
      assert_equal "#{__FILE__}:#{__LINE__ - 2}", error.backtrace.first[/\A.+?:\d+/]
    end
  end

  # Before Ruby 3.4, such an error prints the object.
  def test_an_error_without_a_near_name_does_not_list_every_method
    [@erpc, @erpc.solana, @erpc.avalanche, @erpc.solana.rpc, @erpc.ethereum.rpc].each do |object|
      message = assert_raises(NoMethodError) { object.qqqqqqqq }.message
      refute_match(/Did you mean|getBalance/, message, object.class)
    end
    assert_equal '#<ERPC::RpcNamespace endpoint="https://edge.erpc.global/">', @erpc.solana.rpc.inspect
  end

  def test_the_errors_without_the_spell_checker_of_ruby
    script = <<~RUBY
      erpc = ERPC::Client.new(api_key: "key")
      [-> { erpc.solana.rpc.get_slto }, -> { erpc.solana.rpc.request("getSlto") }, -> { erpc.solana.get_slot }].each do |call|
        call.call
      rescue NoMethodError, ERPC::ConfigError => error
        puts error.message.lines.length
      end
    RUBY
    library = File.expand_path("../lib", __dir__)
    output, status = Open3.capture2e(RbConfig.ruby, "--disable-did_you_mean", "-I", library, "-r", "erpc_sdk", "-e", script)
    assert status.success?, output
    assert_equal "1\n1\n2\n", output
  end
end
