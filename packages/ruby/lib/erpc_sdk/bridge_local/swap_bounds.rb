# frozen_string_literal: true

# Bounds what a source swap can do, whatever its route is: the least USDC against an
# independent price, and what a Solana wallet must still hold at the end of the transaction.

module ERPC
  module MayanSwiftV2BridgeLocal
    # The start of an account on Solana.
    AccountStart = Struct.new(:data, :owner, :executable, :lamports, keyword_init: true)
    # What the wallet holds before the swap.
    WalletBefore = Struct.new(:lamports, :source_amount, :usdc_amount, keyword_init: true)

    module_function

    # Refuses a quote whose least USDC is too far below the price: an order is sure of no more.
    def check_minimum(quote, minimum_intermediate_amount, price)
      share = 10_000 - quote.fetch("slippageBps") - PRICE_ALLOWANCE_BPS
      wanted = uint64(quote.fetch("amountIn"), positive: true) * price * share
      refuse!("minimum-too-low") if uint64(minimum_intermediate_amount, positive: true) * 100_000_000 * 10_000 < wanted
    end

    # A price in US dollars, with eight decimals. It is of no use when it is too old.
    def fresh_price(value, published_at, oldest)
      refuse!("price-unavailable") unless value.positive? && published_at >= oldest
      value
    end

    # Reads the answer of `latestRoundData()`: the price is its second word, the time its fourth.
    def read_chainlink_price(answer, now)
      refuse!("price-unavailable") unless answer.is_a?(String) && CHAINLINK_ANSWER.match?(answer)
      value, published_at = [1, 3].map { |index| answer[2 + index * 64, 64].to_i(16) }
      # Both fit into 63 bits. A negative price does not.
      refuse!("price-unavailable") if value >= 1 << 63 || published_at >= 1 << 63
      fresh_price(value, published_at, now - ETHEREUM_PRICE_MAX_AGE_SECONDS)
    end

    # The accounts to read for a swap: the wallet, its two token accounts, the price, and the route.
    def swap_read_addresses(route, wallet, swap)
      [
        wallet, associated_token_address(wallet, route.source_token_address, false),
        associated_token_address(wallet, route.source_usdc_address, false),
        SOLANA_EURC_PRICE_ACCOUNT, *swap.fetch("accounts").map { |account| account.fetch("pubkey") }
      ].uniq
    end

    # `nil` when there is no account at the address.
    def read_account_start(value)
      return if value.nil?

      local_invalid! unless value.is_a?(Hash)
      data, owner, executable, lamports = value.values_at("data", "owner", "executable", "lamports")
      local_invalid! unless data.is_a?(Array) && data.length == 2 && data[1] == "base64" &&
        [true, false].include?(executable) && lamports.is_a?(Integer) && lamports.between?(0, MAX_SAFE_INTEGER)
      AccountStart.new(
        data: base64_decode(data[0], SOLANA_ACCOUNT_READ_BYTES), owner: canonical_solana_address(owner),
        executable: executable, lamports: lamports
      )
    end

    # Reads a `PriceUpdateV2` account of Pyth: checked in full, for EURC / USD, with eight decimals.
    def read_pyth_price(accounts, now)
      account = accounts[SOLANA_EURC_PRICE_ACCOUNT]
      refuse!("price-unavailable") unless account && account.owner == SOLANA_PYTH_RECEIVER_PROGRAM && account.data.bytesize >= 101
      kind, checked, feed, value, exponent, published_at = account.data.unpack("H16 @40 C H64 q< @89 l< q<")
      refuse!("price-unavailable") unless kind == SOLANA_PRICE_ACCOUNT_KIND && checked == 1 &&
        feed == SOLANA_EURC_PRICE_FEED && exponent == -8
      fresh_price(value, published_at, now - SOLANA_PRICE_MAX_AGE_SECONDS)
    end

    def read_token_amount(account, mint, wallet)
      return 0 if account.nil?

      data = account.data
      refuse!("wallet-not-supported") unless account.owner == SOLANA_TOKEN_PROGRAM && data.bytesize == 165
      account_mint, owner, amount, delegate, state, close_authority = data.unpack("a32 a32 Q< V @108 C @129 V")
      # The comparisons at the end would fail for a delegate or a close authority.
      refuse!("wallet-not-supported") unless account_mint == base58_decode(mint) && owner == base58_decode(wallet) &&
        state == 1 && delegate.zero? && close_authority.zero?
      amount
    end

    # Checks the accounts of a route, and reads what the wallet holds. The programs of a route get
    # the wallet's signature. So a route may name only the reviewed programs, and no other account
    # of the wallet: no comparison at the end would see what happens there.
    def read_wallet(route, wallet, amount_in, accounts)
      source_account = associated_token_address(wallet, route.source_token_address, false)
      usdc_account = associated_token_address(wallet, route.source_usdc_address, false)
      wallet_bytes = base58_decode(wallet)
      accounts.each do |address, account|
        next if account.nil? || [wallet, source_account, usdc_account].include?(address)

        allowed = account.executable ? SOLANA_ROUTE_PROGRAMS.include?(address) : !account.data.include?(wallet_bytes)
        refuse!("route-not-supported") unless allowed
      end
      own = accounts[wallet]
      refuse!("insufficient-balance") if own.nil?
      refuse!("wallet-not-supported") unless own.owner == SOLANA_SYSTEM_PROGRAM && own.data.empty?
      source_amount = read_token_amount(accounts[source_account], route.source_token_address, wallet)
      usdc_amount = read_token_amount(accounts[usdc_account], route.source_usdc_address, wallet)
      refuse!("insufficient-balance") if source_amount < amount_in
      WalletBefore.new(lamports: own.lamports, source_amount: source_amount, usdc_amount: usdc_amount)
    end

    # The last instructions of the transaction. They only compare. The whole transaction fails when
    # the wallet then holds less than it should, when somebody else owns, may spend from or may
    # close one of its two token accounts, or when the wallet is no plain account any more.
    def make_wallet_checks(route, wallet, before, amount_in)
      lamports = [before.lamports - SOLANA_LAMPORT_BUDGET, 0].max
      [
        make_token_check(wallet, route.source_token_address, before.source_amount - amount_in),
        make_token_check(wallet, route.source_usdc_address, before.usdc_amount),
        # Three facts: the lamports or more, no data, and the System program as the owner.
        make_check(wallet, [6, 0, 3, 0, lamports, 4, 1, 0, 0, 3, 0, 0].pack("C4 Q< C2 Q< C4"))
      ]
    end

    # Four facts: the amount or more, no delegate, no close authority, and the owner of its address.
    def make_token_check(wallet, mint, amount)
      make_check(associated_token_address(wallet, mint, false), [10, 0, 4, 2, amount, 4, 3, 0, 0, 7, 0, 0, 8].pack("C4 Q< C8"))
    end

    def make_check(account, data)
      wrap_in_cpi_proxy(
        "programId" => SOLANA_LIGHTHOUSE_PROGRAM,
        "accounts" => [{ "pubkey" => account, "isSigner" => false, "isWritable" => false }],
        "dataBase64" => Base64.strict_encode64(data)
      )
    end

    private_constant :AccountStart, :WalletBefore
    private_class_method :check_minimum, :fresh_price, :read_chainlink_price, :swap_read_addresses, :read_account_start, :read_pyth_price,
                         :read_token_amount, :read_wallet, :make_wallet_checks, :make_token_check, :make_check
  end
end
