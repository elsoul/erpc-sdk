# frozen_string_literal: true

# The WebSocket connection, JSON-RPC over it, and the subscriptions.

require "base64"
require "digest/sha1"
require "json"
require "openssl"
require "securerandom"
require "socket"
require "thread"
require "timeout"
require "uri"
require "uri/wss" # Ruby 3.1.2 does not load it with "uri"

require_relative "websocket/connection"
require_relative "websocket/transport"
require_relative "websocket/subscriptions"
