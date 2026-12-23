# frozen_string_literal: true

# Loads the hosted bridge at once, and not at its first use.

require_relative "bridge/entry"

ERPC.const_get(:MayanSwiftV2BridgeClient)
