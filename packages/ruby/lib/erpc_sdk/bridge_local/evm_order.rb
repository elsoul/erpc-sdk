# frozen_string_literal: true

# Encodes the forwarder call of an order that starts on Ethereum.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def build_evm_order_call(quote, route, plan, swapper_address, destination_address, minimum_intermediate_amount, cancel_fee, refund_fee, mode, order_nonce)
      order_words = [
        word_uint(1),
        word_bytes32(native_address_bytes(swapper_address, route.source_chain_id)),
        word_bytes32(native_address_bytes(destination_address, route.destination_chain_id)),
        word_uint(route.destination_wormhole_chain_id),
        word_bytes32(zero32),
        word_bytes32(native_address_bytes(route.destination_token_address, route.destination_chain_id)),
        word_uint(uint64(quote.fetch("minimumAmountOut"), positive: true)),
        word_uint(0), word_uint(cancel_fee), word_uint(refund_fee),
        word_uint(uint64(quote.fetch("deadline"), positive: true)), word_uint(0), word_uint(mode),
        word_bytes32(swift_random(quote.fetch("quoteId"), order_nonce))
      ]
      swift_data = "\xa3\xa3\x08\x34".b + encode_abi_with_dynamics([
        word_address(route.source_usdc_address), word_uint(uint64(quote.fetch("amountIn"), positive: true)), *order_words
      ], ["".b])
      source_swap = plan.fetch("sourceSwap")
      if source_swap["kind"] == "none"
        return "0xe4269fc4#{encode_abi_with_dynamics([
          word_address(route.source_usdc_address), word_uint(uint64(quote.fetch("amountIn"), positive: true)),
          word_uint(0), word_uint(0), word_uint(0), word_bytes32(zero32), word_bytes32(zero32), word_address(route.swift_contract)
        ], [swift_data]).unpack1("H*")}"
      end
      local_invalid! unless source_swap["kind"] == "evm-router"
      router_data = hex_to_bytes(source_swap.fetch("calldata"))
      router_offset = 13 * 32
      swift_offset = router_offset + 32 + pad32(router_data).bytesize
      head = [
        word_address(route.source_token_address), word_uint(uint64(quote.fetch("amountIn"), positive: true)),
        word_uint(0), word_uint(0), word_uint(0), word_bytes32(zero32), word_bytes32(zero32), word_address(source_swap.fetch("routerAddress")),
        word_uint(router_offset), word_address(route.source_usdc_address), word_uint(uint64(minimum_intermediate_amount, positive: true)),
        word_address(route.swift_contract), word_uint(swift_offset)
      ]
      "0x30dedc57#{(head.join.b + encode_abi_bytes(router_data) + encode_abi_bytes(swift_data)).unpack1('H*')}"
    end
  end
end
