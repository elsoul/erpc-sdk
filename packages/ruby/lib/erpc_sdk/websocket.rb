# frozen_string_literal: true

# The WebSocket connection, JSON-RPC over it, and the subscriptions.

require "base64"
require "digest/sha1"
require "io/wait"
require "json"
require "openssl"
require "securerandom"
require "socket"
require "thread"
require "uri"
require "uri/wss" # Ruby 3.1.2 does not load it with "uri"

require_relative "internal/lock"
require_relative "internal/time_limit"
require_relative "internal/turns"

require_relative "websocket/connection"
require_relative "websocket/delivery"
require_relative "websocket/transport"
require_relative "websocket/subscriptions"
