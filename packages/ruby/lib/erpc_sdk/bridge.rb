# frozen_string_literal: true

# Loads the hosted bridge at once, and not at its first use. The local
# construction is still loaded at its first use. Before Ruby 3.4 a program that
# uses it has to require `erpc_sdk` or `erpc_sdk/bridge_local`: an interrupted
# first use can leave it incomplete.

require_relative "bridge/entry"

ERPC.const_get(:MayanSwiftV2BridgeClient)
