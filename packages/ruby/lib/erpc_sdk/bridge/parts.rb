# frozen_string_literal: true

# The standalone Mayan Swift v2 adapter: hosted quotes, unsigned builds and
# status. Each file here holds one part of ERPC::MayanSwiftV2BridgeClient.
#
# entry.rb says what loads it. The files are not to be loaded one by one.

require "base64"
require "json"
require "net/http"
require "openssl"
require "socket"
require "timeout"
require "uri"

require_relative "../errors"
require_relative "../config"
require_relative "../transport"
require_relative "../token_catalog"
require_relative "../generated/bridge_capabilities"
require_relative "../internal/base58"
require_relative "../internal/cancellation"
require_relative "../internal/nested"

require_relative "entry"
require_relative "http"
require_relative "types"
require_relative "strict_json"
require_relative "request"
require_relative "capabilities"
require_relative "wire"
require_relative "provider_quote"
require_relative "quote"
require_relative "build"
require_relative "status"
require_relative "client"
