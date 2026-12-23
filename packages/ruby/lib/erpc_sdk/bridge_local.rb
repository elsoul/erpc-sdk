# frozen_string_literal: true

# Local, unsigned construction for the Mayan Swift v2 bridge.  This file is
# intentionally additive: the hosted quote/build/status path remains in
# bridge.rb and local construction never calls the hosted /build endpoint.
#
# Each file in bridge_local/ holds one part of ERPC::MayanSwiftV2BridgeLocal.

require "base64"
require "digest"
require "digest/keccak"
require "json"
require "thread"
require "uri"
require_relative "bridge"

require_relative "bridge_local/types"
require_relative "bridge_local/encoding"
require_relative "bridge_local/address"
require_relative "bridge_local/route"
require_relative "bridge_local/order"
require_relative "bridge_local/http"
require_relative "bridge_local/source_swap"
require_relative "bridge_local/source_swap_check"
require_relative "bridge_local/solana_message"
require_relative "bridge_local/plan"
require_relative "bridge_local/evidence"
require_relative "bridge_local/evm_order"
require_relative "bridge_local/build"
