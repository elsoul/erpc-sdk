# frozen_string_literal: true

# Constants of swap requests, and the checks of the values a caller passes.

module ERPC
  class SwapClient
    UINT256_MAX = (1 << 256) - 1
    UINT256_DECIMAL_MAX_LENGTH = 78
    UINT112_MAX = (1 << 112) - 1
    UINT32_MAX = (1 << 32) - 1

    FACTORY_GET_PAIR_SELECTOR = "0xe6a43905"
    PAIR_FACTORY_SELECTOR = "0xc45a0155"
    PAIR_TOKEN0_SELECTOR = "0x0dfe1681"
    PAIR_TOKEN1_SELECTOR = "0xd21220a7"
    PAIR_GET_RESERVES_SELECTOR = "0x0902f1ac"
    ROUTER_FACTORY_SELECTOR = "0xc45a0155"
    ROUTER_GET_AMOUNTS_OUT_SELECTOR = "0xd06ca61f"
    ERC20_ALLOWANCE_SELECTOR = "0xdd62ed3e"

    REQUEST_KEY_ALIASES = {
      "chainId" => :chain_id,
      :chainId => :chain_id,
      "chain_id" => :chain_id,
      :chain_id => :chain_id,
      "poolDefinitionId" => :pool_definition_id,
      :poolDefinitionId => :pool_definition_id,
      "pool_definition_id" => :pool_definition_id,
      :pool_definition_id => :pool_definition_id,
      "inputTokenDeploymentId" => :input_token_deployment_id,
      :inputTokenDeploymentId => :input_token_deployment_id,
      "input_token_deployment_id" => :input_token_deployment_id,
      :input_token_deployment_id => :input_token_deployment_id,
      "outputTokenDeploymentId" => :output_token_deployment_id,
      :outputTokenDeploymentId => :output_token_deployment_id,
      "output_token_deployment_id" => :output_token_deployment_id,
      :output_token_deployment_id => :output_token_deployment_id,
      "amountIn" => :amount_in,
      :amountIn => :amount_in,
      "amount_in" => :amount_in,
      :amount_in => :amount_in,
      "freshness" => :freshness,
      :freshness => :freshness
    }.freeze

    FRESHNESS_KEY_ALIASES = {
      "maxBlockAgeSeconds" => :max_block_age_seconds,
      :maxBlockAgeSeconds => :max_block_age_seconds,
      "max_block_age_seconds" => :max_block_age_seconds,
      :max_block_age_seconds => :max_block_age_seconds,
      "maxBlockLag" => :max_block_lag,
      :maxBlockLag => :max_block_lag,
      "max_block_lag" => :max_block_lag,
      :max_block_lag => :max_block_lag,
      "maxClockSkewSeconds" => :max_clock_skew_seconds,
      :maxClockSkewSeconds => :max_clock_skew_seconds,
      "max_clock_skew_seconds" => :max_clock_skew_seconds,
      :max_clock_skew_seconds => :max_clock_skew_seconds
    }.freeze

    EXECUTION_REQUEST_KEY_ALIASES = REQUEST_KEY_ALIASES.merge(
      "sender" => :sender,
      :sender => :sender,
      "recipient" => :recipient,
      :recipient => :recipient,
      "slippageBps" => :slippage_bps,
      :slippageBps => :slippage_bps,
      "slippage_bps" => :slippage_bps,
      :slippage_bps => :slippage_bps,
      "deadline" => :deadline,
      :deadline => :deadline
    ).freeze

    EXECUTION_UNSUPPORTED_QUOTE_CODES = %w[
      SWAP_UNKNOWN_POOL
      SWAP_UNSUPPORTED_ADAPTER
      SWAP_UNSUPPORTED_TOKEN
      SWAP_UNSUPPORTED_TOKEN_STANDARD
    ].freeze

    REQUIRED_REQUEST_KEYS = %i[
      chain_id
      pool_definition_id
      input_token_deployment_id
      output_token_deployment_id
      amount_in
    ].freeze

    private_constant :REQUEST_KEY_ALIASES
    private_constant :FRESHNESS_KEY_ALIASES
    private_constant :EXECUTION_REQUEST_KEY_ALIASES
    private_constant :EXECUTION_UNSUPPORTED_QUOTE_CODES
    private_constant :REQUIRED_REQUEST_KEYS

    private

    def normalize_request(request)
      return domain_error("SWAP_INVALID_ARGUMENT") unless request.is_a?(Hash)

      values = {}
      request.each do |key, value|
        canonical = REQUEST_KEY_ALIASES[key]
        return domain_error("SWAP_INVALID_ARGUMENT") unless canonical
        return domain_error("SWAP_INVALID_ARGUMENT") if values.key?(canonical)

        values[canonical] = value
      end
      return domain_error("SWAP_INVALID_ARGUMENT") unless REQUIRED_REQUEST_KEYS.all? { |key| values.key?(key) }
      return domain_error("SWAP_INVALID_ARGUMENT") if values.key?(:freshness) && values[:freshness].nil?

      chain_id = copy_request_string(values[:chain_id])
      pool_definition_id = copy_request_string(values[:pool_definition_id])
      input_token_deployment_id = copy_request_string(values[:input_token_deployment_id])
      output_token_deployment_id = copy_request_string(values[:output_token_deployment_id])
      amount_in_text = copy_request_string(values[:amount_in])
      return domain_error("SWAP_INVALID_ARGUMENT") unless [
        chain_id,
        pool_definition_id,
        input_token_deployment_id,
        output_token_deployment_id,
        amount_in_text
      ].all?

      [pool_definition_id, input_token_deployment_id, output_token_deployment_id].each do |identifier|
        return domain_error("SWAP_INVALID_ARGUMENT") unless opaque_id?(identifier)
      end
      amount_in = parse_canonical_decimal(amount_in_text, positive: true, code: "SWAP_INVALID_ARGUMENT")
      freshness = normalize_freshness(values[:freshness])

      return domain_error("SWAP_UNSUPPORTED_CHAIN") unless known_chain_id?(chain_id)

      pool = DexCatalog.get_pool_definition(pool_definition_id)
      return domain_error("SWAP_UNKNOWN_POOL") unless pool
      return domain_error("SWAP_CHAIN_MISMATCH") unless pool.fetch(:chain_id) == chain_id
      return domain_error("SWAP_INVALID_POOL_STATE") unless pool.fetch(:status) == "active"

      dex = DexCatalog.get_dex_deployment(pool.fetch(:dex_deployment_id))
      return domain_error("SWAP_INVALID_POOL_STATE") unless dex && dex.fetch(:status) == "active"

      input = TokenCatalog.get_token_deployment(input_token_deployment_id)
      return domain_error("SWAP_UNKNOWN_TOKEN") unless input
      output = TokenCatalog.get_token_deployment(output_token_deployment_id)
      return domain_error("SWAP_UNKNOWN_TOKEN") unless output
      return domain_error("SWAP_CHAIN_MISMATCH") unless input.fetch(:chain_id) == chain_id && output.fetch(:chain_id) == chain_id
      return domain_error("SWAP_TOKEN_NOT_ACTIVE") unless input.fetch(:status) == "active" && output.fetch(:status) == "active"

      [input, output].each do |token|
        standard = token.fetch(:standard)
        return domain_error("SWAP_UNSUPPORTED_TOKEN_STANDARD") unless %w[erc20 spl-token].include?(standard)
      end

      return domain_error("SWAP_POOL_TOKEN_MISMATCH") if input_token_deployment_id == output_token_deployment_id

      requested_pair = [input_token_deployment_id, output_token_deployment_id].sort
      pool_pair = [pool.fetch(:token0_deployment_id), pool.fetch(:token1_deployment_id)].sort
      return domain_error("SWAP_POOL_TOKEN_MISMATCH") unless requested_pair == pool_pair

      unless pool.fetch(:adapter).fetch(:kind) == SUPPORTED_QUOTE_ADAPTER &&
             dex.fetch(:adapter_kind) == SUPPORTED_QUOTE_ADAPTER
        return domain_error("SWAP_UNSUPPORTED_ADAPTER")
      end
      return domain_error("SWAP_UNSUPPORTED_TOKEN_STANDARD") unless input.fetch(:standard) == "erc20" && output.fetch(:standard) == "erc20"
      return domain_error("SWAP_UNSUPPORTED_TOKEN") unless supported_quote_capability?(pool, dex, input, output)

      NormalizedRequest.new(
        chain_id: chain_id,
        pool_definition_id: pool_definition_id,
        input_token_deployment_id: input_token_deployment_id,
        output_token_deployment_id: output_token_deployment_id,
        amount_in_text: amount_in_text,
        amount_in: amount_in,
        freshness: freshness,
        pool: pool,
        dex: dex,
        input: input,
        output: output
      )
    end

    def snapshot_execution_request(request)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless request.is_a?(Hash)

      values = {}
      request.each do |key, value|
        canonical = EXECUTION_REQUEST_KEY_ALIASES[key]
        return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless canonical
        return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) if values.key?(canonical)

        values[canonical] = snapshot_request_value(value)
      end

      quote_request = {}
      %i[chain_id pool_definition_id input_token_deployment_id output_token_deployment_id amount_in].each do |key|
        quote_request[key] = values[key] if values.key?(key)
      end
      quote_request[:freshness] = values[:freshness] if values.key?(:freshness)

      ExecutionRequestSnapshot.new(
        quote_request: quote_request.freeze,
        sender: values[:sender],
        recipient: values[:recipient],
        slippage_bps: values[:slippage_bps],
        deadline: values[:deadline]
      ).freeze
    end

    def snapshot_request_value(value)
      case value
      when String
        value.dup.freeze
      when Hash
        value.each_with_object({}) do |(key, child), copy|
          copy[snapshot_request_value(key)] = snapshot_request_value(child)
        end.freeze
      when Array
        value.map { |child| snapshot_request_value(child) }.freeze
      else
        value
      end
    end

    def normalize_execution_request(request)
      snapshot = snapshot_execution_request(request)
      sender = normalize_execution_address(snapshot.sender)
      recipient = normalize_execution_address(snapshot.recipient)
      slippage_bps = normalize_execution_slippage(snapshot.slippage_bps)
      deadline_value = parse_execution_deadline(snapshot.deadline)

      # Reject an already elapsed deadline before any RPC call. It is checked
      # again against the quote block and at completion below.
      initial_clock = execution_current_time
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) if deadline_value <= initial_clock

      normalized = begin
        normalize_request(snapshot.quote_request)
      rescue SwapQuoteError => error
        if EXECUTION_UNSUPPORTED_QUOTE_CODES.include?(error.code)
          execution_domain_error(SwapExecutionErrorCode::UNSUPPORTED_EXECUTION)
        end
        raise
      end

      NormalizedExecutionRequest.new(
        normalized: normalized,
        sender: sender,
        recipient: recipient,
        slippage_bps: slippage_bps,
        deadline: snapshot.deadline,
        deadline_value: deadline_value
      ).freeze
    end

    def normalize_execution_address(value)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless evm_address?(value)

      normalized = value.downcase
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) if normalized == "0x#{'0' * 40}"

      normalized.freeze
    end

    def normalize_execution_slippage(value)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless value.is_a?(Integer)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless value.between?(0, 9_999)

      value
    end

    def parse_execution_deadline(value)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless value.is_a?(String) &&
        value.length.between?(1, UINT256_DECIMAL_MAX_LENGTH) &&
        value.match?(/\A[0-9]+\z/) &&
        (value.length == 1 || value[0] != "0")

      parsed = Integer(value, 10)
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) if parsed.zero? || parsed > UINT256_MAX

      parsed
    rescue ArgumentError
      execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT)
    end

    def execution_current_time
      value = @clock.call
      return execution_domain_error(SwapExecutionErrorCode::INVALID_ARGUMENT) unless value.is_a?(Integer) && value >= 0

      value
    end

    def copy_request_string(value)
      return nil unless value.is_a?(String)
      return nil if value.empty? || value.strip != value

      value.dup.freeze
    end

    def normalize_freshness(value)
      values = {
        max_block_age_seconds: 120,
        max_block_lag: 3,
        max_clock_skew_seconds: 5
      }
      return NormalizedFreshness.new(**values) if value.nil?
      return domain_error("SWAP_INVALID_ARGUMENT") unless value.is_a?(Hash)

      seen = {}
      value.each do |key, child|
        canonical = FRESHNESS_KEY_ALIASES[key]
        return domain_error("SWAP_INVALID_ARGUMENT") unless canonical
        return domain_error("SWAP_INVALID_ARGUMENT") if seen[canonical]
        return domain_error("SWAP_INVALID_ARGUMENT") unless child.is_a?(Integer)

        maximum = {
          max_block_age_seconds: 86_400,
          max_block_lag: 1_024,
          max_clock_skew_seconds: 300
        }.fetch(canonical)
        return domain_error("SWAP_INVALID_ARGUMENT") unless child.between?(0, maximum)

        seen[canonical] = true
        values[canonical] = child
      end
      NormalizedFreshness.new(**values)
    end

    def known_chain_id?(chain_id)
      DexCatalog::KNOWN_CHAIN_IDS.include?(chain_id)
    end

    def opaque_id?(value)
      value.match?(/\A[A-Za-z0-9][A-Za-z0-9._:-]*\z/)
    end

    def parse_canonical_decimal(value, positive:, code:)
      return domain_error(code) unless value.is_a?(String) &&
        value.length.between?(1, UINT256_DECIMAL_MAX_LENGTH) &&
        value.match?(/\A[0-9]+\z/) &&
        (value.length == 1 || value[0] != "0")

      parsed = Integer(value, 10)
      return domain_error(code) if parsed > UINT256_MAX || (positive && parsed.zero?)

      parsed
    rescue ArgumentError
      domain_error(code)
    end
  end
end
