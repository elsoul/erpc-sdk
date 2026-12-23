# frozen_string_literal: true

# Which pools can be quoted and swapped, and the check of the catalog records
# against that list.

module ERPC
  class SwapClient
    SUPPORTED_QUOTE_ADAPTER = "evm-constant-product-v2"
    # Quote eligibility is a handwritten review boundary. Catalog growth may
    # add lookup or ranking records without granting them RPC quote access.
    SUPPORTED_QUOTE_CAPABILITIES = [
      {
        chain_id: "eip155:1",
        dex_deployment_id: "dex-deployment-0001",
        factory_address: "0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f",
        pool_definition_id: "pool-0001",
        pool_address: "0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc",
        token0_deployment_id: "deployment-0008",
        token0_address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        token0_decimals: 6,
        token0_standard: "erc20",
        token1_deployment_id: "deployment-0002",
        token1_address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        token1_decimals: 18,
        token1_standard: "erc20",
        adapter_kind: SUPPORTED_QUOTE_ADAPTER,
        fee_numerator: "3",
        fee_denominator: "1000"
      }.freeze,
      {
        chain_id: "eip155:43114",
        dex_deployment_id: "dex-deployment-0002",
        factory_address: "0x9ad6c38be94206ca50bb0d90783181662f0cfa10",
        pool_definition_id: "pool-0002",
        pool_address: "0xf4003f4efbe8691b60249e6afbd307abe7758adb",
        token0_deployment_id: "deployment-0004",
        token0_address: "0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7",
        token0_decimals: 18,
        token0_standard: "erc20",
        token1_deployment_id: "deployment-0009",
        token1_address: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
        token1_decimals: 6,
        token1_standard: "erc20",
        adapter_kind: SUPPORTED_QUOTE_ADAPTER,
        fee_numerator: "3",
        fee_denominator: "1000"
      }.freeze
    ].freeze

    # The execution capability rows are generated from the canonical
    # registry. Runtime code only parses this immutable string; it never reads
    # the registry or a file at runtime.
    EXECUTION_CAPABILITIES = JSON.parse(SWAP_EXECUTION_CAPABILITIES_JSON).map do |row|
      row.freeze
    end.freeze

    private_constant :SUPPORTED_QUOTE_CAPABILITIES
    private_constant :EXECUTION_CAPABILITIES

    private

    def execution_capability_for(normalized)
      capability = EXECUTION_CAPABILITIES.find do |row|
        row.fetch("poolDefinitionId") == normalized.pool.fetch(:pool_definition_id)
      end
      return execution_domain_error(SwapExecutionErrorCode::UNSUPPORTED_EXECUTION) unless capability
      return execution_domain_error(SwapExecutionErrorCode::UNSUPPORTED_EXECUTION) unless capability.fetch("status") == "active"

      token0 = TokenCatalog.get_token_deployment(capability.fetch("token0DeploymentId"))
      token1 = TokenCatalog.get_token_deployment(capability.fetch("token1DeploymentId"))
      wrapped = TokenCatalog.get_token_deployment(capability.fetch("wrappedNativeTokenDeploymentId"))
      native_wrap = DexCatalog::NATIVE_WRAP_DEFINITIONS.find do |definition|
        definition.fetch(:chain_id) == capability.fetch("chainId") &&
          definition.fetch(:wrapped_token_deployment_id) == capability.fetch("wrappedNativeTokenDeploymentId")
      end

      matches_capability_token = lambda do |token, deployment_key, address_key, standard_key|
        token &&
          token.fetch(:deployment_id) == capability.fetch(deployment_key) &&
          token.fetch(:chain_id) == capability.fetch("chainId") &&
          canonical_evm_address_equal?(token[:address], capability.fetch(address_key)) &&
          token.fetch(:standard) == capability.fetch(standard_key) &&
          token.fetch(:status) == "active"
      end

      input_matches = matches_capability_token.call(
        normalized.input,
        "token0DeploymentId",
        "token0Address",
        "token0Standard"
      ) || matches_capability_token.call(
        normalized.input,
        "token1DeploymentId",
        "token1Address",
        "token1Standard"
      )
      output_matches = matches_capability_token.call(
        normalized.output,
        "token0DeploymentId",
        "token0Address",
        "token0Standard"
      ) || matches_capability_token.call(
        normalized.output,
        "token1DeploymentId",
        "token1Address",
        "token1Standard"
      )

      pool = normalized.pool
      dex = normalized.dex
      pool_adapter = pool.fetch(:adapter)
      capability_matches =
        capability.fetch("chainId") == pool.fetch(:chain_id) &&
        capability.fetch("dexDeploymentId") == pool.fetch(:dex_deployment_id) &&
        capability.fetch("adapterKind") == SUPPORTED_QUOTE_ADAPTER &&
        capability.fetch("functionKind") == "exact-input-erc20-to-erc20" &&
        capability.fetch("functionSignature") == SWAP_EXECUTION_FUNCTION_SIGNATURE &&
        capability.fetch("functionSelector") == SWAP_EXECUTION_FUNCTION_SELECTOR &&
        dex.fetch(:status) == "active" &&
        canonical_evm_address_equal?(dex[:program_address], capability.fetch("factoryAddress")) &&
        dex.fetch(:adapter_kind) == capability.fetch("adapterKind") &&
        pool.fetch(:status) == "active" &&
        pool_adapter.fetch(:kind) == capability.fetch("adapterKind") &&
        pool_adapter.fetch(:fee_numerator) == "3" &&
        pool_adapter.fetch(:fee_denominator) == "1000" &&
        pool.fetch(:token0_deployment_id) == capability.fetch("token0DeploymentId") &&
        pool.fetch(:token1_deployment_id) == capability.fetch("token1DeploymentId") &&
        input_matches && output_matches &&
        token0 && token1 && wrapped &&
        wrapped.fetch(:chain_id) == capability.fetch("chainId") &&
        canonical_evm_address_equal?(wrapped[:address], capability.fetch("wrappedNativeTokenAddress")) &&
        wrapped.fetch(:standard) == "erc20" &&
        wrapped.fetch(:status) == "active" &&
        native_wrap &&
        native_wrap.fetch(:status) == "active" &&
        native_wrap.fetch(:wrapped_token_deployment_id) == capability.fetch("wrappedNativeTokenDeploymentId")

      return execution_domain_error(SwapExecutionErrorCode::UNSUPPORTED_EXECUTION) unless capability_matches

      capability
    end

    def canonical_evm_address_equal?(left, right)
      left.is_a?(String) && right.is_a?(String) && evm_address?(left) && evm_address?(right) && left.casecmp?(right)
    end

    def supported_quote_capability?(pool, dex, input, output)
      capability = SUPPORTED_QUOTE_CAPABILITIES.find do |value|
        value.fetch(:pool_definition_id) == pool.fetch(:pool_definition_id)
      end
      return false unless capability

      input_asset = TokenCatalog.get_token_asset(input.fetch(:asset_id))
      output_asset = TokenCatalog.get_token_asset(output.fetch(:asset_id))
      return false if [input_asset, output_asset].any? do |asset|
        asset && asset.fetch(:representation_kind) == "unclassified"
      end

      matches_token = lambda do |token, deployment_key, address_key, decimals_key, standard_key|
        token.fetch(:chain_id) == capability.fetch(:chain_id) &&
          token.fetch(:deployment_id) == capability.fetch(deployment_key) &&
          token.fetch(:address) == capability.fetch(address_key) &&
          token.fetch(:decimals) == capability.fetch(decimals_key) &&
          token.fetch(:standard) == capability.fetch(standard_key)
      end

      pool.fetch(:chain_id) == capability.fetch(:chain_id) &&
        pool.fetch(:dex_deployment_id) == capability.fetch(:dex_deployment_id) &&
        pool.fetch(:address) == capability.fetch(:pool_address) &&
        pool.fetch(:token0_deployment_id) == capability.fetch(:token0_deployment_id) &&
        pool.fetch(:token1_deployment_id) == capability.fetch(:token1_deployment_id) &&
        dex.fetch(:chain_id) == capability.fetch(:chain_id) &&
        dex.fetch(:dex_deployment_id) == capability.fetch(:dex_deployment_id) &&
        dex.fetch(:program_address) == capability.fetch(:factory_address) &&
        dex.fetch(:adapter_kind) == capability.fetch(:adapter_kind) &&
        pool.fetch(:adapter).fetch(:kind) == capability.fetch(:adapter_kind) &&
        pool.fetch(:adapter).fetch(:fee_numerator) == capability.fetch(:fee_numerator) &&
        pool.fetch(:adapter).fetch(:fee_denominator) == capability.fetch(:fee_denominator) &&
        (matches_token.call(input, :token0_deployment_id, :token0_address, :token0_decimals, :token0_standard) ||
          matches_token.call(input, :token1_deployment_id, :token1_address, :token1_decimals, :token1_standard)) &&
        (matches_token.call(output, :token0_deployment_id, :token0_address, :token0_decimals, :token0_standard) ||
          matches_token.call(output, :token1_deployment_id, :token1_address, :token1_decimals, :token1_standard))
    end
  end
end
