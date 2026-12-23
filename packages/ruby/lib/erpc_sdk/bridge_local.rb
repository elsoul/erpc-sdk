# frozen_string_literal: true

# Loads the hosted bridge and its local construction at once, and not at their
# first use.

require_relative "bridge"

ERPC.const_get(:MayanSwiftV2BridgeLocal)
