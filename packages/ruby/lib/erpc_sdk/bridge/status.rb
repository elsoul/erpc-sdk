# frozen_string_literal: true

# The status request and its answer.

module ERPC
  class MayanSwiftV2BridgeClient
    private

    def normalize_status_request(value)
      request = require_record(Nested.deep_dup(value), BridgeErrorCode::INVALID_ARGUMENT)
      exact_keys(request, %w[sourceChainId sourceTransactionHash], BridgeErrorCode::INVALID_ARGUMENT)
      chain_id = require_string(request["sourceChainId"], BridgeErrorCode::INVALID_ARGUMENT)
      tx_hash = require_string(request["sourceTransactionHash"], BridgeErrorCode::INVALID_ARGUMENT)
      if chain_id == ETHEREUM_CHAIN_ID
        fail_bridge(BridgeErrorCode::INVALID_ARGUMENT) unless EVM_HASH.match?(tx_hash)
        return { "sourceChainId" => chain_id, "sourceTransactionHash" => tx_hash.downcase }
      end
      if chain_id == SOLANA_CHAIN_ID
        base58_decode(tx_hash, 64, BridgeErrorCode::INVALID_ARGUMENT)
        return { "sourceChainId" => chain_id, "sourceTransactionHash" => tx_hash }
      end
      fail_bridge(BridgeErrorCode::UNSUPPORTED_ROUTE)
    end

    def status_from_response(root, raw_text, request)
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless root.object_entries && root.value.is_a?(Hash)
      client_status = provider_string(root, "clientStatus")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if client_status.length > 128
      provider_status = object_value(root, "status")
      fail_bridge(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) unless provider_status == :__bridge_missing__ || provider_status.nil? || (provider_status.is_a?(String) && provider_status.length <= 1024)
      provider_status = nil if provider_status == :__bridge_missing__
      state = { "INPROGRESS" => "in-progress", "COMPLETED" => "completed", "REFUNDED" => "refunded" }.fetch(client_status, "unknown")
      {
        "statusKind" => "mayan-explorer-index", "providerId" => "mayan-swift-v2",
        "sourceChainId" => request.fetch("sourceChainId"), "sourceTransactionHash" => request.fetch("sourceTransactionHash"),
        "state" => state, "providerClientStatus" => client_status, "providerStatus" => provider_status,
        "statusVerification" => "provider-indexed-not-locally-verified", "rawProviderStatusJson" => raw_text
      }
    end
  end
end
