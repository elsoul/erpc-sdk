package erpc

// NearFinality selects the newest block with the given finality.
type NearFinality string

const (
	NearFinal      NearFinality = "final"
	NearOptimistic NearFinality = "optimistic"
)

// NearBlockID names one block. Set exactly one field.
type NearBlockID struct {
	Height *uint64
	Hash   *string
}

// NearBlockReference selects a block. Set exactly one field.
type NearBlockReference struct {
	Finality *NearFinality
	BlockID  *NearBlockID
}

// NearChunkReference selects a chunk. Set either ChunkID, or BlockID and ShardID.
type NearChunkReference struct {
	ChunkID *string
	BlockID *NearBlockID
	ShardID *uint64
}

// NearEpochReference selects an epoch by its ID or by its last block. Set
// exactly one field.
type NearEpochReference struct {
	EpochID *string
	BlockID *NearBlockID
}

// NearTransactionReference selects a transaction. Set either Hash and
// SenderAccountID, or SignedTxBase64.
type NearTransactionReference struct {
	Hash            *string
	SenderAccountID *string
	SignedTxBase64  *string
}

// NearAccessKeyReference names one access key of an account. Set both fields.
type NearAccessKeyReference struct {
	AccountID string
	PublicKey string
}

// NearWaitUntil is how far a transaction must have come before the node answers.
type NearWaitUntil string

const (
	NearWaitNone               NearWaitUntil = "NONE"
	NearWaitIncluded           NearWaitUntil = "INCLUDED"
	NearWaitExecutedOptimistic NearWaitUntil = "EXECUTED_OPTIMISTIC"
	NearWaitIncludedFinal      NearWaitUntil = "INCLUDED_FINAL"
	NearWaitExecuted           NearWaitUntil = "EXECUTED"
	NearWaitFinal              NearWaitUntil = "FINAL"
)

// nearFields checks one NEAR argument and returns the parameters it stands for.
func nearFields(parameter serviceParameter, argument any) ([]serviceField, error) {
	switch value := argument.(type) {
	case []NearAccessKeyReference:
		keys := make([]map[string]string, len(value))
		for i, key := range value {
			if key.AccountID == "" || key.PublicKey == "" {
				return nil, invalidNearReference("access key")
			}
			keys[i] = map[string]string{"account_id": key.AccountID, "public_key": key.PublicKey}
		}
		return []serviceField{{parameter.name, keys}}, nil
	case NearBlockReference:
		return nearBlockFields(value)
	case NearBlockID:
		if parameter.kind == "near-block-id" {
			return nearBlockIDFields(value)
		}
	case NearChunkReference:
		return nearChunkFields(value)
	case NearEpochReference:
		if parameter.kind == "near-epoch" {
			return nearEpochFields(value)
		}
	case NearTransactionReference:
		return nearTransactionFields(value)
	case string:
		if parameter.kind == "near-wait-until" {
			return nearWaitFields(parameter, NearWaitUntil(value))
		}
	case NearWaitUntil:
		if parameter.kind == "near-wait-until" {
			return nearWaitFields(parameter, value)
		}
	}
	return nil, sdkError(ErrorConfig, parameter.name+" is invalid")
}

func nearBlockFields(reference NearBlockReference) ([]serviceField, error) {
	if (reference.Finality == nil) == (reference.BlockID == nil) {
		return nil, invalidNearReference("block")
	}
	if reference.BlockID != nil {
		return nearBlockIDFields(*reference.BlockID)
	}
	if *reference.Finality != NearFinal && *reference.Finality != NearOptimistic {
		return nil, invalidNearReference("block")
	}
	return []serviceField{{"finality", string(*reference.Finality)}}, nil
}

func nearBlockIDFields(id NearBlockID) ([]serviceField, error) {
	if (id.Height == nil) == (id.Hash == nil) {
		return nil, invalidNearReference("block")
	}
	if id.Height != nil {
		return []serviceField{{"block_id", *id.Height}}, nil
	}
	return []serviceField{{"block_id", *id.Hash}}, nil
}

func nearChunkFields(reference NearChunkReference) ([]serviceField, error) {
	switch {
	case nearText(reference.ChunkID) && reference.BlockID == nil && reference.ShardID == nil:
		return []serviceField{{"chunk_id", *reference.ChunkID}}, nil
	case reference.ChunkID == nil && reference.BlockID != nil && reference.ShardID != nil:
		fields, err := nearBlockIDFields(*reference.BlockID)
		return append(fields, serviceField{"shard_id", *reference.ShardID}), err
	}
	return nil, invalidNearReference("chunk")
}

func nearEpochFields(reference NearEpochReference) ([]serviceField, error) {
	switch {
	case nearText(reference.EpochID) && reference.BlockID == nil:
		return []serviceField{{"epoch_id", *reference.EpochID}}, nil
	case reference.EpochID == nil && reference.BlockID != nil:
		return nearBlockIDFields(*reference.BlockID)
	}
	return nil, invalidNearReference("epoch")
}

func nearTransactionFields(reference NearTransactionReference) ([]serviceField, error) {
	switch {
	case nearText(reference.SignedTxBase64) && reference.Hash == nil && reference.SenderAccountID == nil:
		return []serviceField{{"signed_tx_base64", *reference.SignedTxBase64}}, nil
	case nearText(reference.Hash) && nearText(reference.SenderAccountID) && reference.SignedTxBase64 == nil:
		return []serviceField{{"tx_hash", *reference.Hash}, {"sender_account_id", *reference.SenderAccountID}}, nil
	}
	return nil, invalidNearReference("transaction")
}

func nearWaitFields(parameter serviceParameter, status NearWaitUntil) ([]serviceField, error) {
	switch status {
	case NearWaitNone, NearWaitIncluded, NearWaitExecutedOptimistic, NearWaitIncludedFinal, NearWaitExecuted, NearWaitFinal:
		return []serviceField{{parameter.name, string(status)}}, nil
	}
	return nil, sdkError(ErrorConfig, "invalid NEAR wait status")
}

func nearText(value *string) bool { return value != nil && *value != "" }

func invalidNearReference(kind string) error {
	return sdkError(ErrorConfig, "invalid NEAR "+kind+" reference")
}
