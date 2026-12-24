# frozen_string_literal: true

# From Ruby 3.4 on, the bridge is loaded when a program first uses one of these
# names, because most programs never do. Older versions load it at the start, in
# `erpc_sdk.rb`. Its errors are always loaded: a `rescue` of ERPC::BridgeError
# must not have to load anything.

require_relative "errors"

module ERPC
  %i[
    MayanSwiftV2BridgeClient BridgeClient MayanSwiftV2BridgeConfig MayanBridgeHttpAdapter MayanBridgeBodyTooLarge
    StrictJsonParser JsonNode DirectionFacts NormalizedRoute
    BRIDGE_CAPABILITIES_JSON BRIDGE_CAPABILITIES_CONTENT_DIGEST BRIDGE_CAPABILITIES_AS_OF_DATE
  ].each { |name| autoload name, File.expand_path("parts", __dir__) }
  autoload :MayanSwiftV2BridgeLocal, File.expand_path("../bridge_local/parts", __dir__)

  def self.create_mayan_swift_v2_bridge_client(config = nil, http_adapter: nil, adapter: nil, **config_keywords)
    MayanSwiftV2BridgeClient.new(config, http_adapter: http_adapter, adapter: adapter, **config_keywords)
  end
end
