# frozen_string_literal: true

require_relative "test_helper"
require "open3"

# Ruby 3.4 or newer loads the bridge when a program first uses it. The other tests have
# loaded it already, so each program here runs in a Ruby of its own, with all warnings.
class BridgeLoadingTest < Minitest::Test
  LIB = File.expand_path("../lib", __dir__)
  # Fails when a part of the bridge is missing.
  COMPLETE = <<~RUBY
    ERPC.create_mayan_swift_v2_bridge_client
    local = ERPC::MayanSwiftV2BridgeLocal.respond_to?(:build_local_unsigned)
    exit!(false) unless local && ERPC::BridgeClient.method_defined?(:get_status) && ERPC::NormalizedRoute
  RUBY

  def test_when_each_part_is_loaded
    late = RUBY_VERSION >= "3.4"
    assert_equal [!late, !late, !late, true, !late, !late, true, true, true].join(" "), run_program(<<~'RUBY')
      loaded = -> { %w[/bridge/client /bridge_local/build /keccak].map { |file| $LOADED_FEATURES.any? { |path| path.include?(file) } } }
      require "erpc_sdk"
      ERPC::Client.new(ERPC::ClientConfig.new(api_key: "key")).close
      begin
        raise "not an error of the bridge"
      rescue ERPC::BridgeError
      rescue RuntimeError
        start = loaded.call
      end
      client = ERPC.create_mayan_swift_v2_bridge_client
      hosted = loaded.call
      client.build_local_unsigned({}) rescue nil
      print [start, hosted, loaded.call].join(" ")
    RUBY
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
      names = %i[MayanSwiftV2BridgeClient MayanSwiftV2BridgeLocal] | ERPC.constants.select { |name| ERPC.autoload?(name) }
      first_uses = names.map { |name| [name] } + [names, names.reverse]
      first_uses.each do |used|
        Process.wait(fork do
          used.map { |name| Thread.new { ERPC.const_get(name) } }.each(&:value)
          #{COMPLETE}
        end)
        puts "failed after \#{used}" unless $?.success?
      end
    RUBY
  end

  # With the `autoload` of Ruby 3.1 a class loses methods here for good, or Ruby crashes.
  def test_a_first_use_that_is_interrupted_leaves_the_bridge_complete
    assert_equal "", run_program(<<~RUBY)
      require "erpc_sdk"
      require "timeout"
      $VERBOSE = nil # A file that is read again gives warnings, and the bridge is complete all the same.
      (1..20).each do |milliseconds|
        Process.wait(fork do
          uses = [milliseconds / 1000.0, nil].map do |limit|
            Thread.new { Timeout.timeout(limit) { ERPC::BridgeClient } rescue Timeout::Error }
          end
          uses.each(&:value)
          #{COMPLETE}
        end)
        puts "failed after \#{milliseconds} ms" unless $?.success?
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
