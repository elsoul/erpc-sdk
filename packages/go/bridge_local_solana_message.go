package erpc

// Compiling instructions into an unsigned Solana v0 transaction.

import (
	"bytes"
	"encoding/base64"
	"errors"
)

type localSolanaLookupTable struct {
	Address   string
	Addresses [][]byte
}

type localKeyMeta struct {
	Signer   bool
	Writable bool
	Invoked  bool
}

type localCompiledInstruction struct {
	ProgramIDIndex uint8
	AccountIndexes []uint8
	Data           []byte
}

type localAddressTableLookup struct {
	AccountKey      string
	WritableIndexes []uint8
	ReadonlyIndexes []uint8
}

func localLookupTableContains(table localSolanaLookupTable, address string) (int, bool) {
	_, target, err := localCanonicalSolanaAddress(address)
	if err != nil {
		return 0, false
	}
	for index, candidate := range table.Addresses {
		if bytes.Equal(candidate, target) {
			return index, true
		}
	}
	return 0, false
}

func localEncodeShortVec(value int) ([]byte, error) {
	if value < 0 || value > 0xffff {
		return nil, errors.New("shortvec")
	}
	result := make([]byte, 0, 3)
	current := value
	for {
		element := byte(current & 0x7f)
		current >>= 7
		if current != 0 {
			element |= 0x80
		}
		result = append(result, element)
		if current == 0 {
			return result, nil
		}
	}
}

func localCompileSolanaV0(payer, recentBlockhash string, instructions []MayanSwiftV2LocalSourceSwapInstruction, tables []localSolanaLookupTable) (string, error) {
	keys := make([]string, 0)
	meta := make(map[string]*localKeyMeta)
	getOrInsert := func(address string) *localKeyMeta {
		if existing, ok := meta[address]; ok {
			return existing
		}
		value := &localKeyMeta{}
		meta[address] = value
		keys = append(keys, address)
		return value
	}
	payerMeta := getOrInsert(payer)
	payerMeta.Signer = true
	payerMeta.Writable = true
	for _, instruction := range instructions {
		getOrInsert(instruction.ProgramID).Invoked = true
		for _, account := range instruction.Accounts {
			value := getOrInsert(account.Pubkey)
			if account.IsSigner {
				value.Signer = true
			}
			if account.IsWritable {
				value.Writable = true
			}
		}
	}
	active := make(map[string]bool, len(keys))
	for _, key := range keys {
		active[key] = true
	}
	writableLookupKeys := make([]string, 0)
	readonlyLookupKeys := make([]string, 0)
	lookups := make([]localAddressTableLookup, 0)
	for _, table := range tables {
		writableIndexes := make([]uint8, 0)
		readonlyIndexes := make([]uint8, 0)
		for _, address := range keys {
			if !active[address] {
				continue
			}
			value := meta[address]
			if value == nil || value.Signer || value.Invoked || !value.Writable {
				continue
			}
			index, found := localLookupTableContains(table, address)
			if !found || index > 255 {
				continue
			}
			writableIndexes = append(writableIndexes, uint8(index))
			writableLookupKeys = append(writableLookupKeys, address)
			active[address] = false
		}
		for _, address := range keys {
			if !active[address] {
				continue
			}
			value := meta[address]
			if value == nil || value.Signer || value.Invoked || value.Writable {
				continue
			}
			index, found := localLookupTableContains(table, address)
			if !found || index > 255 {
				continue
			}
			readonlyIndexes = append(readonlyIndexes, uint8(index))
			readonlyLookupKeys = append(readonlyLookupKeys, address)
			active[address] = false
		}
		if len(writableIndexes) > 0 || len(readonlyIndexes) > 0 {
			lookups = append(lookups, localAddressTableLookup{AccountKey: table.Address, WritableIndexes: writableIndexes, ReadonlyIndexes: readonlyIndexes})
		}
	}
	if len(activeKeys(active)) > 256 || len(lookups) > localMaxLookupTables {
		return "", errors.New("keys")
	}
	remaining := make([]string, 0, len(keys))
	for _, key := range keys {
		if active[key] {
			remaining = append(remaining, key)
		}
	}
	writableSigners := make([]string, 0)
	readonlySigners := make([]string, 0)
	writableNonSigners := make([]string, 0)
	readonlyNonSigners := make([]string, 0)
	for _, key := range remaining {
		value := meta[key]
		if value.Signer && value.Writable {
			writableSigners = append(writableSigners, key)
		} else if value.Signer {
			readonlySigners = append(readonlySigners, key)
		} else if value.Writable {
			writableNonSigners = append(writableNonSigners, key)
		} else {
			readonlyNonSigners = append(readonlyNonSigners, key)
		}
	}
	if len(writableSigners) == 0 || writableSigners[0] != payer {
		return "", errors.New("payer")
	}
	staticKeys := append(append(append(append([]string(nil), writableSigners...), readonlySigners...), writableNonSigners...), readonlyNonSigners...)
	allKeys := append(append([]string(nil), staticKeys...), writableLookupKeys...)
	allKeys = append(allKeys, readonlyLookupKeys...)
	if len(allKeys) > 256 {
		return "", errors.New("key indexes")
	}
	keyIndexes := make(map[string]uint8, len(allKeys))
	for index, key := range allKeys {
		keyIndexes[key] = uint8(index)
	}
	compiled := make([]localCompiledInstruction, len(instructions))
	for index, instruction := range instructions {
		programIndex, ok := keyIndexes[instruction.ProgramID]
		if !ok {
			return "", errors.New("program index")
		}
		accountIndexes := make([]uint8, len(instruction.Accounts))
		for accountIndex, account := range instruction.Accounts {
			keyIndex, found := keyIndexes[account.Pubkey]
			if !found {
				return "", errors.New("account index")
			}
			accountIndexes[accountIndex] = keyIndex
		}
		data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes, true)
		if err != nil {
			return "", errors.New("instruction data")
		}
		compiled[index] = localCompiledInstruction{ProgramIDIndex: programIndex, AccountIndexes: accountIndexes, Data: data}
	}
	recentHash, _, err := localCanonicalSolanaAddress(recentBlockhash)
	if err != nil {
		return "", err
	}
	staticBytes := make([]byte, 0)
	for _, key := range staticKeys {
		_, bytesValue, err := localCanonicalSolanaAddress(key)
		if err != nil {
			return "", err
		}
		staticBytes = append(staticBytes, bytesValue...)
	}
	blockhashBytes := mustBase58Bytes(recentHash)
	compiledInstructionBytes, err := localEncodeCompiledInstructions(compiled)
	if err != nil {
		return "", err
	}
	lookupBytes, err := localEncodeAddressTableLookups(lookups)
	if err != nil {
		return "", err
	}
	header := []byte{byte(len(writableSigners) + len(readonlySigners)), byte(len(readonlySigners)), byte(len(readonlyNonSigners))}
	staticCount, err := localEncodeShortVec(len(staticKeys))
	if err != nil {
		return "", err
	}
	message := localConcat([]byte{0x80}, header, staticCount, staticBytes, blockhashBytes, compiledInstructionBytes, lookupBytes)
	signatureCount := len(writableSigners) + len(readonlySigners)
	signaturePrefix, err := localEncodeShortVec(signatureCount)
	if err != nil {
		return "", err
	}
	transaction := localConcat(signaturePrefix, make([]byte, signatureCount*64), message)
	if len(transaction) > localMaxSolanaTransactionBytes {
		return "", errors.New("transaction size")
	}
	return base64.StdEncoding.EncodeToString(transaction), nil
}

func activeKeys(active map[string]bool) []string {
	result := make([]string, 0, len(active))
	for key, value := range active {
		if value {
			result = append(result, key)
		}
	}
	return result
}

func localEncodeCompiledInstructions(instructions []localCompiledInstruction) ([]byte, error) {
	prefix, err := localEncodeShortVec(len(instructions))
	if err != nil {
		return nil, err
	}
	result := append([]byte(nil), prefix...)
	for _, instruction := range instructions {
		accountCount, err := localEncodeShortVec(len(instruction.AccountIndexes))
		if err != nil {
			return nil, err
		}
		dataCount, err := localEncodeShortVec(len(instruction.Data))
		if err != nil {
			return nil, err
		}
		result = append(result, instruction.ProgramIDIndex)
		result = append(result, accountCount...)
		result = append(result, instruction.AccountIndexes...)
		result = append(result, dataCount...)
		result = append(result, instruction.Data...)
	}
	return result, nil
}

func localEncodeAddressTableLookups(lookups []localAddressTableLookup) ([]byte, error) {
	prefix, err := localEncodeShortVec(len(lookups))
	if err != nil {
		return nil, err
	}
	result := append([]byte(nil), prefix...)
	for _, lookup := range lookups {
		address, ok := bridgeBase58Decode(lookup.AccountKey, 32)
		if !ok {
			return nil, errors.New("ALT")
		}
		writableCount, err := localEncodeShortVec(len(lookup.WritableIndexes))
		if err != nil {
			return nil, err
		}
		readonlyCount, err := localEncodeShortVec(len(lookup.ReadonlyIndexes))
		if err != nil {
			return nil, err
		}
		result = append(result, address...)
		result = append(result, writableCount...)
		result = append(result, lookup.WritableIndexes...)
		result = append(result, readonlyCount...)
		result = append(result, lookup.ReadonlyIndexes...)
	}
	return result, nil
}
