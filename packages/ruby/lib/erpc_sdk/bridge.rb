# frozen_string_literal: true

# The standalone Mayan Swift v2 adapter: hosted quotes, unsigned builds and
# status. Each file in bridge/ holds one part of ERPC::MayanSwiftV2BridgeClient.

require "base64"
require "json"
require "net/http"
require "openssl"
require "socket"
require "timeout"
require "uri"

require_relative "errors"
require_relative "config"
require_relative "transport"
require_relative "token_catalog"
require_relative "generated/bridge_capabilities"
require_relative "internal/base58"
require_relative "internal/cancellation"
require_relative "internal/nested"

require_relative "bridge/errors"
require_relative "bridge/http"
require_relative "bridge/types"
require_relative "bridge/strict_json"
require_relative "bridge/request"
require_relative "bridge/capabilities"
require_relative "bridge/wire"
require_relative "bridge/provider_quote"
require_relative "bridge/quote"
require_relative "bridge/build"
require_relative "bridge/status"
require_relative "bridge/client"
