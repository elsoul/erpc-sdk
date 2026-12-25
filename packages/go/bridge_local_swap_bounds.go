package erpc

// Bounds what a source swap can do, whatever its route is: the least USDC against an independent
// price, and what a Solana wallet must still hold at the end of the transaction.

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/big"
	"slices"
)

// localSolanaRoutePrograms are the programs that a route may name. A program can call only the
// programs that its instruction names, so no exchange of a route can use the wallet's signature
// anywhere else.
var localSolanaRoutePrograms = []string{
	localSolanaTokenProgram,
	bridgeSolanaJupiterV6,
	"whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",  // Orca Whirlpool
	"CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
}

// localCheckMinimum refuses a quote whose least USDC is too far below the price: an order is sure
// of no more.
func localCheckMinimum(quote MayanSwiftV2Quote, minimumIntermediate string, price int64) error {
	share := 10_000 - int64(quote.SlippageBps) - localPriceAllowanceBPS
	wanted := new(big.Int).Mul(big.NewInt(price), big.NewInt(share))
	wanted.Mul(wanted, localBigUint64(quote.AmountIn))
	least := new(big.Int).Mul(localBigUint64(minimumIntermediate), big.NewInt(100_000_000*10_000))
	if least.Cmp(wanted) < 0 {
		return localMinimumTooLow
	}
	return nil
}

// localFreshPrice returns a price in US dollars, with eight decimals. It is of no use when it is
// too old.
func localFreshPrice(value, publishedAt, oldest int64) (int64, error) {
	if value <= 0 || publishedAt < oldest {
		return 0, localPriceUnavailable
	}
	return value, nil
}

// localReadChainlinkPrice reads the answer of latestRoundData(), five words: the price is the
// second, and its time the fourth.
func localReadChainlinkPrice(answer string, now int64) (int64, error) {
	if !isHexSized(answer, 5*64) {
		return 0, localPriceUnavailable
	}
	words := mustLocalHexBytes(answer)
	value, publishedAt := new(big.Int).SetBytes(words[32:64]), new(big.Int).SetBytes(words[96:128])
	// A price below zero does not fit either: its first bit is set.
	if !value.IsInt64() || !publishedAt.IsInt64() {
		return 0, localPriceUnavailable
	}
	return localFreshPrice(value.Int64(), publishedAt.Int64(), now-localEthereumPriceMaxAgeSeconds)
}

// localReadPythPrice reads a PriceUpdateV2 account: checked in full, for EURC / USD, with eight
// decimals.
func localReadPythPrice(account *localAccountStart, now int64) (int64, error) {
	if account == nil || account.owner != localSolanaPythReceiverProgram || len(account.data) < 101 {
		return 0, localPriceUnavailable
	}
	data := account.data
	if hex.EncodeToString(data[:8]) != localSolanaPriceDiscriminator || data[40] != 1 ||
		hex.EncodeToString(data[41:73]) != localSolanaEURCPriceFeed || int32(binary.LittleEndian.Uint32(data[89:])) != -8 {
		return 0, localPriceUnavailable
	}
	value, publishedAt := int64(binary.LittleEndian.Uint64(data[73:])), int64(binary.LittleEndian.Uint64(data[93:]))
	return localFreshPrice(value, publishedAt, now-localSolanaPriceMaxAgeSeconds)
}

// localAccountStart is the start of an account on Solana. It is nil when there is none at an
// address.
type localAccountStart struct {
	data       []byte
	owner      string
	executable bool
	lamports   uint64
}

func localReadAccountStart(node *bridgeJSONNode) (*localAccountStart, error) {
	if node.value == nil {
		return nil, nil
	}
	data, owner, executable, err := localParseRPCAccount(node, localSolanaAccountReadBytes)
	if err != nil {
		return nil, err
	}
	lamports, err := localParseRPCInteger(node, "lamports")
	if err != nil {
		return nil, err
	}
	return &localAccountStart{data: data, owner: owner, executable: executable, lamports: lamports}, nil
}

// localSwapWallet is the wallet of a source swap on Solana, its two token accounts, and what they
// hold before the swap.
type localSwapWallet struct {
	address, sourceMint, usdcMint      string
	sourceAccount, usdcAccount         string
	lamports, sourceAmount, usdcAmount uint64
}

func localNewSwapWallet(address string, facts bridgeDirection) (*localSwapWallet, error) {
	sourceAccount, sourceErr := localAssociatedTokenAddress(address, facts.sourceTokenAddress, false)
	usdcAccount, usdcErr := localAssociatedTokenAddress(address, facts.sourceUSDCAddress, false)
	return &localSwapWallet{
		address: address, sourceMint: facts.sourceTokenAddress, usdcMint: facts.sourceUSDCAddress,
		sourceAccount: sourceAccount, usdcAccount: usdcAccount,
	}, errors.Join(sourceErr, usdcErr)
}

// readAddresses returns the accounts to read for a swap, each once: the wallet, its two token
// accounts, the price, and the route.
func (w *localSwapWallet) readAddresses(swap MayanSwiftV2LocalSourceSwapInstruction) []string {
	addresses := []string{w.address, w.sourceAccount, w.usdcAccount, localSolanaEURCPriceAccount}
	for _, account := range swap.Accounts {
		if !slices.Contains(addresses, account.Pubkey) {
			addresses = append(addresses, account.Pubkey)
		}
	}
	return addresses
}

// read checks the accounts of a route, and reads what the wallet holds. The programs of a route get
// the wallet's signature. So a route may name only the reviewed programs, and no other account of
// the wallet: no comparison at the end would see what happens there.
func (w *localSwapWallet) read(accounts map[string]*localAccountStart, amountIn uint64) error {
	key := mustBase58Bytes(w.address)
	for address, account := range accounts {
		if account == nil || address == w.address || address == w.sourceAccount || address == w.usdcAccount {
			continue
		}
		if account.executable && !slices.Contains(localSolanaRoutePrograms, address) ||
			!account.executable && bytes.Contains(account.data, key) {
			return localRouteNotSupported
		}
	}
	own := accounts[w.address]
	if own == nil {
		return localInsufficientBalance
	}
	if own.owner != localSolanaSystemProgram || len(own.data) != 0 {
		return localWalletNotSupported
	}
	w.lamports = own.lamports
	var err error
	if w.sourceAmount, err = localReadTokenAmount(accounts[w.sourceAccount], w.sourceMint, key); err != nil {
		return err
	}
	if w.usdcAmount, err = localReadTokenAmount(accounts[w.usdcAccount], w.usdcMint, key); err != nil {
		return err
	}
	if w.sourceAmount < amountIn {
		return localInsufficientBalance
	}
	return nil
}

func localReadTokenAmount(account *localAccountStart, mint string, wallet []byte) (uint64, error) {
	if account == nil {
		return 0, nil
	}
	data := account.data
	if account.owner != localSolanaTokenProgram || len(data) != 165 ||
		!bytes.Equal(data[:32], mustBase58Bytes(mint)) || !bytes.Equal(data[32:64], wallet) || data[108] != 1 {
		return 0, localWalletNotSupported
	}
	// The comparisons at the end would fail for a delegate or a close authority.
	if !bridgeAllZero(data[72:76]) || !bridgeAllZero(data[129:133]) {
		return 0, localWalletNotSupported
	}
	return binary.LittleEndian.Uint64(data[64:]), nil
}

// checks returns the last instructions of the transaction. They only compare. The whole transaction
// fails when the wallet then holds less than it should, when somebody else owns, may spend from or
// may close one of its two token accounts, or when the wallet is no plain account any more.
func (w *localSwapWallet) checks(amountIn uint64) []MayanSwiftV2LocalSourceSwapInstruction {
	compare := func(account string, data ...[]byte) MayanSwiftV2LocalSourceSwapInstruction {
		return localWrapCPIProxy(MayanSwiftV2LocalSourceSwapInstruction{
			ProgramID:  localSolanaLighthouseProgram,
			Accounts:   []MayanSwiftV2LocalSourceSwapInstructionAccount{{Pubkey: account}},
			DataBase64: base64.StdEncoding.EncodeToString(localConcat(data...)),
		})
	}
	// Four facts: the amount or more, no delegate, no close authority, and the owner of its address.
	holds := func(account string, amount uint64) MayanSwiftV2LocalSourceSwapInstruction {
		return compare(account, []byte{10, 0, 4, 2}, localWriteUint64LE(amount), []byte{4, 3, 0, 0, 7, 0, 0, 8})
	}
	lamports := w.lamports - min(w.lamports, localSolanaLamportBudget)
	return []MayanSwiftV2LocalSourceSwapInstruction{
		holds(w.sourceAccount, w.sourceAmount-amountIn),
		holds(w.usdcAccount, w.usdcAmount),
		// Three facts: the lamports or more, no data, and the System program as the owner.
		compare(w.address, []byte{6, 0, 3, 0}, localWriteUint64LE(lamports), []byte{4, 1}, localWriteUint64LE(0), []byte{0, 3, 0, 0}),
	}
}
