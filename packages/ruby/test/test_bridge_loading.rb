# frozen_string_literal: true

require_relative "test_helper"
require "open3"

# The bridge is loaded when a program first uses it. The other tests have loaded
# it already, so each program here runs in a Ruby of its own, with all warnings.
class BridgeLoadingTest < Minitest::Test
  LIB = File.expand_path("../lib", __dir__)
  FILES = '$LOADED_FEATURES.grep(%r{erpc_sdk/bridge|keccak}).map { |file| File.basename(file, ".*") }'

  def test_the_rest_of_the_sdk_does_not_load_the_bridge
    assert_equal %w[errors entry], run_program(<<~RUBY).split
      require "erpc_sdk"
      ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key")).close
      begin
        raise "not an error of the bridge"
      rescue ERPC::BridgeError
      rescue RuntimeError
        puts #{FILES}
      end
    RUBY
  end

  def test_the_hosted_bridge_does_not_load_the_local_one
    refute_includes run_program("require \"erpc_sdk\"; ERPC.create_mayan_swift_v2_bridge_client; puts #{FILES}").split, "keccak"
  end

  # A name that a file of the bridge defines, and that bridge/entry.rb does not
  # list, would appear only after another part has loaded the bridge.
  def test_every_public_name_is_there_from_the_start
    assert_equal "[]", run_program(<<~RUBY)
      require "erpc_sdk"
      names = ERPC.constants
      names.each { |name| ERPC.const_get(name) }
      print (ERPC.constants - names).inspect
    RUBY
  end

  def test_each_name_loads_the_whole_bridge_also_from_many_threads
    assert_equal "", run_program(<<~RUBY)
      require "erpc_sdk"
      lazy = ERPC.constants.select { |name| ERPC.autoload?(name) }
      complete = lambda do
        ERPC::BridgeClient.new.respond_to?(:build_local_unsigned) && ERPC::MayanSwiftV2BridgeLocal.respond_to?(:build_local_unsigned) && ERPC::NormalizedRoute
      end
      first_uses = lazy.map { |name| [name] } + [lazy, lazy.reverse]
      first_uses.each do |names|
        Process.wait(fork do
          names.map { |name| Thread.new { ERPC.const_get(name) } }.each(&:value)
          puts "incomplete after \#{names}" unless complete.call
        end)
        puts "failed after \#{names}" unless $?.success?
      end
    RUBY
  end

  def test_requiring_the_files_loads_the_bridge_at_once
    ["", "require \"erpc_sdk\"; "].each do |before|
      assert_equal "nil nil", run_program("#{before}require \"erpc_sdk/bridge_local\"; print ERPC.autoload?(:BridgeClient).inspect, \" \", ERPC.autoload?(:MayanSwiftV2BridgeLocal).inspect")
    end
  end

  private

  def run_program(program)
    output, status = Open3.capture2e(RbConfig.ruby, "-w", "-I", LIB, "-e", program)
    assert status.success?, output
    output.lines.grep_v(/bundler|rubygems/).join
  end
end
