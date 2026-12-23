# frozen_string_literal: true

# Reads a pool at one block, and checks that the block is still fresh.

module ERPC
  class SwapClient
    private

    def read_evm_state(transport, normalized)
      network_chain_id = parse_hex_quantity(
        rpc_request(transport, "eth_chainId", []),
        "SWAP_CHAIN_MISMATCH"
      )
      expected_chain_id = normalized.chain_id == DexChainIDs::ETHEREUM_MAINNET ? 1 : 43_114
      return domain_error("SWAP_CHAIN_MISMATCH") unless network_chain_id == expected_chain_id

      initial = parse_block_header(rpc_request(transport, "eth_getBlockByNumber", ["latest", false]))
      selector = rpc_selector(initial.hash)
      factory_code_raw = rpc_request(
        transport,
        "eth_getCode",
        [normalized.dex.fetch(:program_address), selector]
      )
      pool_code_raw = rpc_request(
        transport,
        "eth_getCode",
        [normalized.pool.fetch(:address), selector]
      )

      token0 = TokenCatalog.get_token_deployment(normalized.pool.fetch(:token0_deployment_id))
      token1 = TokenCatalog.get_token_deployment(normalized.pool.fetch(:token1_deployment_id))
      return domain_error("SWAP_INVALID_POOL_STATE") unless token0 && token1
      token0_address = token0[:address]
      token1_address = token1[:address]
      return domain_error("SWAP_INVALID_POOL_STATE") unless token0_address && token1_address

      pair_data = FACTORY_GET_PAIR_SELECTOR + encode_address_argument(token0_address) + encode_address_argument(token1_address)
      factory_pair_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(normalized.dex.fetch(:program_address), pair_data), selector]
      )
      pair_factory_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(normalized.pool.fetch(:address), PAIR_FACTORY_SELECTOR), selector]
      )
      pair_token0_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(normalized.pool.fetch(:address), PAIR_TOKEN0_SELECTOR), selector]
      )
      pair_token1_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(normalized.pool.fetch(:address), PAIR_TOKEN1_SELECTOR), selector]
      )
      reserves_raw = rpc_request(
        transport,
        "eth_call",
        [abi_call(normalized.pool.fetch(:address), PAIR_GET_RESERVES_SELECTOR), selector]
      )

      latest_after_reads = parse_block_header(rpc_request(transport, "eth_getBlockByNumber", ["latest", false]))
      snapshot_number = "0x#{initial.number.to_s(16)}"
      reread = parse_block_header(rpc_request(transport, "eth_getBlockByNumber", [snapshot_number, false]))
      if reread.number != initial.number || reread.hash != initial.hash || reread.timestamp != initial.timestamp
        return domain_error("SWAP_STATE_STALE")
      end

      # Freshness is checked before decoding any buffered ABI response, so a
      # stale snapshot deterministically wins over malformed pool state.
      assert_freshness(initial, latest_after_reads, normalized.freshness)

      factory_code = parse_hex_bytes(factory_code_raw, expected_bytes: nil, code: "SWAP_INVALID_POOL_STATE")
      return domain_error("SWAP_PROGRAM_MISMATCH") if factory_code.length <= 2
      pool_code = parse_hex_bytes(pool_code_raw, expected_bytes: nil, code: "SWAP_INVALID_POOL_STATE")
      return domain_error("SWAP_INVALID_POOL_STATE") if pool_code.length <= 2

      factory_pair = parse_address_word(factory_pair_raw)
      return domain_error("SWAP_PROGRAM_MISMATCH") unless factory_pair.casecmp?(normalized.pool.fetch(:address))
      pair_factory = parse_address_word(pair_factory_raw)
      return domain_error("SWAP_PROGRAM_MISMATCH") unless pair_factory.casecmp?(normalized.dex.fetch(:program_address))
      pair_token0 = parse_address_word(pair_token0_raw)
      pair_token1 = parse_address_word(pair_token1_raw)
      return domain_error("SWAP_POOL_TOKEN_MISMATCH") unless pair_token0.casecmp?(token0_address) && pair_token1.casecmp?(token1_address)

      reserve0, reserve1 = parse_reserves(reserves_raw)
      EvmState.new(
        initial: initial,
        latest_after_reads: latest_after_reads,
        reserve0: reserve0,
        reserve1: reserve1
      )
    end

    def current_time
      value = @clock.call
      return domain_error("SWAP_INVALID_ARGUMENT") unless value.is_a?(Integer) && value >= 0

      value
    end

    def assert_freshness(initial, latest_after_reads, freshness)
      now = current_time
      timestamps = [initial.timestamp, latest_after_reads.timestamp]
      timestamps.each do |timestamp|
        return domain_error("SWAP_STATE_STALE") if timestamp > now + freshness.max_clock_skew_seconds
        return domain_error("SWAP_STATE_STALE") if now > timestamp && now - timestamp > freshness.max_block_age_seconds
      end

      return domain_error("SWAP_STATE_STALE") if latest_after_reads.number < initial.number
      return domain_error("SWAP_STATE_STALE") if latest_after_reads.number - initial.number > freshness.max_block_lag
      if latest_after_reads.number == initial.number
        return domain_error("SWAP_STATE_STALE") if latest_after_reads.hash != initial.hash
      elsif latest_after_reads.timestamp < initial.timestamp
        return domain_error("SWAP_STATE_STALE")
      end
      if latest_after_reads.number == initial.number && latest_after_reads.hash == initial.hash &&
         latest_after_reads.timestamp != initial.timestamp
        return domain_error("SWAP_STATE_STALE")
      end
      true
    end
  end
end
