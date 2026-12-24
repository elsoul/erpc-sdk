# frozen_string_literal: true

# Loads the hosted bridge and its local construction at once, and not at their
# first use.

require_relative "bridge"
require_relative "internal/time_limit"

ERPC.const_get(:MayanSwiftV2BridgeLocal)
