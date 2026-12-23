# frozen_string_literal: true

# Exact-input swap quotes, and the unsigned transaction and simulation that
# follow from one. Each file in swap/ holds one part of ERPC::SwapClient.

require "json"

require_relative "dex_catalog"
require_relative "generated/swap_execution_capabilities"
require_relative "internal/cancellation"
require_relative "internal/nested"

require_relative "swap/errors"
require_relative "swap/types"
require_relative "swap/capabilities"
require_relative "swap/request"
require_relative "swap/abi"
require_relative "swap/state"
require_relative "swap/quote"
require_relative "swap/execution"
require_relative "swap/simulation"
require_relative "swap/client"
