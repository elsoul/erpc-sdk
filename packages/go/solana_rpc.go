package erpc

import (
	"context"
	"encoding/json"
)

// GetBlock calls getBlock.
// Options, in order: config.
// The result is JSON null for a block that is not confirmed.
func (c *SolanaRPCClient) GetBlock(ctx context.Context, slot uint64, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getBlock", append([]any{slot}, options...))
}

// GetBlockCommitment calls getBlockCommitment.
func (c *SolanaRPCClient) GetBlockCommitment(ctx context.Context, slot uint64) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getBlockCommitment", []any{slot})
}

// GetBlockHeight calls getBlockHeight.
// Options, in order: config.
func (c *SolanaRPCClient) GetBlockHeight(ctx context.Context, options ...any) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "getBlockHeight", positional(options))
}

// GetBlockProduction calls getBlockProduction.
// Options, in order: config.
func (c *SolanaRPCClient) GetBlockProduction(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getBlockProduction", positional(options))
}

// GetBlockTime calls getBlockTime.
// The result is nil when the time of the block is not known.
func (c *SolanaRPCClient) GetBlockTime(ctx context.Context, slot uint64) (*int64, error) {
	return requestNullable[int64](ctx, c.RPCNamespace, "getBlockTime", []any{slot})
}

// GetBlocks calls getBlocks.
// Options, in order: end slot, config.
func (c *SolanaRPCClient) GetBlocks(ctx context.Context, startSlot uint64, options ...any) ([]uint64, error) {
	return requestValue[[]uint64](ctx, c.RPCNamespace, "getBlocks", append([]any{startSlot}, options...))
}

// GetBlocksWithLimit calls getBlocksWithLimit.
// Options, in order: config.
func (c *SolanaRPCClient) GetBlocksWithLimit(ctx context.Context, startSlot uint64, limit uint64, options ...any) ([]uint64, error) {
	return requestValue[[]uint64](ctx, c.RPCNamespace, "getBlocksWithLimit", append([]any{startSlot, limit}, options...))
}

// GetClusterNodes calls getClusterNodes.
func (c *SolanaRPCClient) GetClusterNodes(ctx context.Context) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getClusterNodes", []any{})
}

// GetEpochInfo calls getEpochInfo.
// Options, in order: config.
func (c *SolanaRPCClient) GetEpochInfo(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getEpochInfo", positional(options))
}

// GetEpochSchedule calls getEpochSchedule.
func (c *SolanaRPCClient) GetEpochSchedule(ctx context.Context) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getEpochSchedule", []any{})
}

// GetFeeForMessage calls getFeeForMessage.
// Options, in order: config.
// The value can be nil on older endpoints, for example when the blockhash of the
// message has expired.
func (c *SolanaRPCClient) GetFeeForMessage(ctx context.Context, message string, options ...any) (SolanaContextResult[*uint64], error) {
	return requestValue[SolanaContextResult[*uint64]](ctx, c.RPCNamespace, "getFeeForMessage", append([]any{message}, options...))
}

// GetFirstAvailableBlock calls getFirstAvailableBlock.
func (c *SolanaRPCClient) GetFirstAvailableBlock(ctx context.Context) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "getFirstAvailableBlock", []any{})
}

// GetGenesisHash calls getGenesisHash.
func (c *SolanaRPCClient) GetGenesisHash(ctx context.Context) (string, error) {
	return requestValue[string](ctx, c.RPCNamespace, "getGenesisHash", []any{})
}

// GetHealth calls getHealth.
func (c *SolanaRPCClient) GetHealth(ctx context.Context) (string, error) {
	return requestValue[string](ctx, c.RPCNamespace, "getHealth", []any{})
}

// GetHighestSnapshotSlot calls getHighestSnapshotSlot.
func (c *SolanaRPCClient) GetHighestSnapshotSlot(ctx context.Context) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getHighestSnapshotSlot", []any{})
}

// GetIdentity calls getIdentity.
func (c *SolanaRPCClient) GetIdentity(ctx context.Context) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getIdentity", []any{})
}

// GetInflationGovernor calls getInflationGovernor.
// Options, in order: config.
func (c *SolanaRPCClient) GetInflationGovernor(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getInflationGovernor", positional(options))
}

// GetInflationRate calls getInflationRate.
func (c *SolanaRPCClient) GetInflationRate(ctx context.Context) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getInflationRate", []any{})
}

// GetInflationReward calls getInflationReward.
// Options, in order: config.
func (c *SolanaRPCClient) GetInflationReward(ctx context.Context, addresses []string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getInflationReward", append([]any{listOrEmpty(addresses)}, options...))
}

// GetLargestAccounts calls getLargestAccounts.
// Options, in order: config.
func (c *SolanaRPCClient) GetLargestAccounts(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getLargestAccounts", positional(options))
}

// GetLeaderSchedule calls getLeaderSchedule.
// Options, in order: slot, config.
// The result is JSON null for an epoch that is not found.
func (c *SolanaRPCClient) GetLeaderSchedule(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getLeaderSchedule", positional(options))
}

// GetMaxRetransmitSlot calls getMaxRetransmitSlot.
func (c *SolanaRPCClient) GetMaxRetransmitSlot(ctx context.Context) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "getMaxRetransmitSlot", []any{})
}

// GetMaxShredInsertSlot calls getMaxShredInsertSlot.
func (c *SolanaRPCClient) GetMaxShredInsertSlot(ctx context.Context) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "getMaxShredInsertSlot", []any{})
}

// GetMinimumBalanceForRentExemption calls getMinimumBalanceForRentExemption.
// Options, in order: config.
func (c *SolanaRPCClient) GetMinimumBalanceForRentExemption(ctx context.Context, dataLength uint64, options ...any) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "getMinimumBalanceForRentExemption", append([]any{dataLength}, options...))
}

// GetMultipleAccounts calls getMultipleAccounts.
// Options, in order: config.
// The value holds one entry for each address, in order; a missing account is JSON null.
func (c *SolanaRPCClient) GetMultipleAccounts(ctx context.Context, addresses []string, options ...any) (SolanaContextResult[[]json.RawMessage], error) {
	return requestValue[SolanaContextResult[[]json.RawMessage]](ctx, c.RPCNamespace, "getMultipleAccounts", append([]any{listOrEmpty(addresses)}, options...))
}

// GetParsedTransaction calls getParsedTransaction.
// Options, in order: config.
// The result is JSON null for a transaction that is not found.
func (c *SolanaRPCClient) GetParsedTransaction(ctx context.Context, signature string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getParsedTransaction", append([]any{signature}, options...))
}

// GetPriorityFeeEstimate calls getPriorityFeeEstimate.
func (c *SolanaRPCClient) GetPriorityFeeEstimate(ctx context.Context, request any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getPriorityFeeEstimate", []any{request})
}

// GetProgramAccounts calls getProgramAccounts.
// Options, in order: config.
func (c *SolanaRPCClient) GetProgramAccounts(ctx context.Context, programAddress string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getProgramAccounts", append([]any{programAddress}, options...))
}

// GetProgramAccountsV2 calls getProgramAccountsV2.
func (c *SolanaRPCClient) GetProgramAccountsV2(ctx context.Context, programAddress string, config any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getProgramAccountsV2", []any{programAddress, config})
}

// GetRecentPerformanceSamples calls getRecentPerformanceSamples.
// Options, in order: limit.
func (c *SolanaRPCClient) GetRecentPerformanceSamples(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getRecentPerformanceSamples", positional(options))
}

// GetRecentPrioritizationFees calls getRecentPrioritizationFees.
// Options, in order: addresses.
func (c *SolanaRPCClient) GetRecentPrioritizationFees(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getRecentPrioritizationFees", positional(options))
}

// GetSignatureStatuses calls getSignatureStatuses.
// Options, in order: config.
func (c *SolanaRPCClient) GetSignatureStatuses(ctx context.Context, signatures []string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getSignatureStatuses", append([]any{listOrEmpty(signatures)}, options...))
}

// GetSignaturesForAddress calls getSignaturesForAddress.
// Options, in order: config.
func (c *SolanaRPCClient) GetSignaturesForAddress(ctx context.Context, address string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getSignaturesForAddress", append([]any{address}, options...))
}

// GetSlotLeader calls getSlotLeader.
// Options, in order: config.
func (c *SolanaRPCClient) GetSlotLeader(ctx context.Context, options ...any) (string, error) {
	return requestValue[string](ctx, c.RPCNamespace, "getSlotLeader", positional(options))
}

// GetSlotLeaders calls getSlotLeaders.
func (c *SolanaRPCClient) GetSlotLeaders(ctx context.Context, startSlot uint64, limit uint64) ([]string, error) {
	return requestStrings(ctx, c.RPCNamespace, "getSlotLeaders", []any{startSlot, limit})
}

// GetStakeMinimumDelegation calls getStakeMinimumDelegation.
// Options, in order: config.
func (c *SolanaRPCClient) GetStakeMinimumDelegation(ctx context.Context, options ...any) (SolanaContextResult[uint64], error) {
	return requestValue[SolanaContextResult[uint64]](ctx, c.RPCNamespace, "getStakeMinimumDelegation", positional(options))
}

// GetSupply calls getSupply.
// Options, in order: config.
func (c *SolanaRPCClient) GetSupply(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getSupply", positional(options))
}

// GetTokenAccountBalance calls getTokenAccountBalance.
// Options, in order: config.
func (c *SolanaRPCClient) GetTokenAccountBalance(ctx context.Context, address string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getTokenAccountBalance", append([]any{address}, options...))
}

// GetTokenAccountsByDelegate calls getTokenAccountsByDelegate.
// Options, in order: config.
func (c *SolanaRPCClient) GetTokenAccountsByDelegate(ctx context.Context, delegate string, filter any, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getTokenAccountsByDelegate", append([]any{delegate, filter}, options...))
}

// GetTokenAccountsByOwner calls getTokenAccountsByOwner.
// Options, in order: config.
func (c *SolanaRPCClient) GetTokenAccountsByOwner(ctx context.Context, owner string, filter any, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getTokenAccountsByOwner", append([]any{owner, filter}, options...))
}

// GetTokenLargestAccounts calls getTokenLargestAccounts.
// Options, in order: config.
func (c *SolanaRPCClient) GetTokenLargestAccounts(ctx context.Context, mint string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getTokenLargestAccounts", append([]any{mint}, options...))
}

// GetTokenSupply calls getTokenSupply.
// Options, in order: config.
func (c *SolanaRPCClient) GetTokenSupply(ctx context.Context, mint string, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getTokenSupply", append([]any{mint}, options...))
}

// GetTransactionCount calls getTransactionCount.
// Options, in order: config.
func (c *SolanaRPCClient) GetTransactionCount(ctx context.Context, options ...any) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "getTransactionCount", positional(options))
}

// GetVersion calls getVersion.
func (c *SolanaRPCClient) GetVersion(ctx context.Context) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getVersion", []any{})
}

// GetVoteAccounts calls getVoteAccounts.
// Options, in order: config.
func (c *SolanaRPCClient) GetVoteAccounts(ctx context.Context, options ...any) (json.RawMessage, error) {
	return requestJSON(ctx, c.RPCNamespace, "getVoteAccounts", positional(options))
}

// IsBlockhashValid calls isBlockhashValid.
// Options, in order: config.
func (c *SolanaRPCClient) IsBlockhashValid(ctx context.Context, blockhash string, options ...any) (SolanaContextResult[bool], error) {
	return requestValue[SolanaContextResult[bool]](ctx, c.RPCNamespace, "isBlockhashValid", append([]any{blockhash}, options...))
}

// MinimumLedgerSlot calls minimumLedgerSlot.
func (c *SolanaRPCClient) MinimumLedgerSlot(ctx context.Context) (uint64, error) {
	return requestValue[uint64](ctx, c.RPCNamespace, "minimumLedgerSlot", []any{})
}

// RequestAirdrop calls requestAirdrop.
// Options, in order: config.
// It is sent exactly once; the SDK never retries it. Mainnet has no airdrop.
func (c *SolanaRPCClient) RequestAirdrop(ctx context.Context, address string, lamports uint64, options ...any) (string, error) {
	return requestValue[string](ctx, c.RPCNamespace, "requestAirdrop", append([]any{address, lamports}, options...))
}
