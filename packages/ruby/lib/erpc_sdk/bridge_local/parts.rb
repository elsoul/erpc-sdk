# frozen_string_literal: true

# Local, unsigned construction for the Mayan Swift v2 bridge. It only adds to the
# hosted quote, build and status in bridge/, and never calls the hosted /build
# endpoint. Each file here holds one part of ERPC::MayanSwiftV2BridgeLocal.
#
# bridge/entry.rb says what loads it. The files are not to be loaded one by one.

require "base64"
require "digest"
require "digest/keccak"
require "json"
require "thread"
require "uri"
require_relative "../bridge"

require_relative "types"
require_relative "refusal"
require_relative "encoding"
require_relative "address"
require_relative "route"
require_relative "order"
require_relative "http"
require_relative "source_swap"
require_relative "source_swap_check"
require_relative "solana_message"
require_relative "swap_bounds"
require_relative "plan"
require_relative "evidence"
require_relative "evm_order"
require_relative "build"
