package erpc

// Checks on the instructions a source swap returns.

import (
	"encoding/binary"
	"encoding/hex"
	"errors"
	"slices"
)

func localInstructionFromNode(node *bridgeJSONNode) (MayanSwiftV2LocalSourceSwapInstruction, error) {
	if !localExactObjectKeys(node, "programId", "accounts", "data") {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("instruction")
	}
	program, err := bridgeProviderString(node, "programId", false)
	if err != nil || !isCanonicalSolanaAddress(program) {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("instruction")
	}
	accountsNode, err := bridgeRequiredNode(node, "accounts")
	if err != nil || accountsNode.arrayItems == nil || len(accountsNode.arrayItems) > localMaxSolanaSwapAccounts {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("instruction")
	}
	accounts := make([]MayanSwiftV2LocalSourceSwapInstructionAccount, len(accountsNode.arrayItems))
	for index, accountNode := range accountsNode.arrayItems {
		if !localExactObjectKeys(accountNode, "pubkey", "isSigner", "isWritable") {
			return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("account")
		}
		pubkey, err := bridgeProviderString(accountNode, "pubkey", false)
		if err != nil || !isCanonicalSolanaAddress(pubkey) {
			return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("account")
		}
		isSigner, err := bridgeProviderBool(accountNode, "isSigner")
		if err != nil {
			return MayanSwiftV2LocalSourceSwapInstruction{}, err
		}
		isWritable, err := bridgeProviderBool(accountNode, "isWritable")
		if err != nil {
			return MayanSwiftV2LocalSourceSwapInstruction{}, err
		}
		accounts[index] = MayanSwiftV2LocalSourceSwapInstructionAccount{Pubkey: pubkey, IsSigner: isSigner, IsWritable: isWritable}
	}
	data, err := bridgeProviderString(node, "data", true)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	if _, err := localBase64Decode(data, localMaxSolanaSwapDataBytes); err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	return MayanSwiftV2LocalSourceSwapInstruction{ProgramID: program, Accounts: accounts, DataBase64: data}, nil
}

// localInstructionsFromNode reads the list of instructions under key.
func localInstructionsFromNode(node *bridgeJSONNode, key string) ([]MayanSwiftV2LocalSourceSwapInstruction, error) {
	list, err := bridgeRequiredNode(node, key)
	if err != nil || list.arrayItems == nil {
		return nil, errors.New("instructions")
	}
	instructions := make([]MayanSwiftV2LocalSourceSwapInstruction, len(list.arrayItems))
	for index, item := range list.arrayItems {
		instructions[index], err = localInstructionFromNode(item)
		if err != nil {
			return nil, err
		}
	}
	return instructions, nil
}

func localAssertInstructionAccount(account MayanSwiftV2LocalSourceSwapInstructionAccount, pubkey string, signer, writable bool) error {
	if account.Pubkey != pubkey || account.IsSigner != signer || account.IsWritable != writable {
		return errors.New("account")
	}
	return nil
}

func localValidateComputeInstructions(instructions []MayanSwiftV2LocalSourceSwapInstruction) error {
	if len(instructions) > 2 {
		return errors.New("compute")
	}
	seen := make(map[byte]struct{}, len(instructions))
	for _, instruction := range instructions {
		if instruction.ProgramID != localSolanaComputeBudgetProgram || len(instruction.Accounts) != 0 {
			return errors.New("compute")
		}
		data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes)
		if err != nil || len(data) == 0 {
			return errors.New("compute")
		}
		tag := data[0]
		if tag != 2 && tag != 3 {
			return errors.New("compute")
		}
		if _, exists := seen[tag]; exists {
			return errors.New("compute")
		}
		seen[tag] = struct{}{}
		if tag == 2 {
			if len(data) != 5 || binary.LittleEndian.Uint32(data[1:]) > 1_400_000 {
				return errors.New("compute")
			}
		} else if len(data) != 9 || binary.LittleEndian.Uint64(data[1:]) > 100_000 {
			return errors.New("compute")
		}
	}
	return nil
}

func localValidateATASetup(instructions []MayanSwiftV2LocalSourceSwapInstruction, swapper, state, sourceUSDC string) error {
	if len(instructions) == 0 || len(instructions) > 2 {
		return errors.New("setup")
	}
	seenOwners := make(map[string]struct{}, len(instructions))
	for _, instruction := range instructions {
		if instruction.ProgramID != localSolanaAssociatedTokenProgram || len(instruction.Accounts) != 6 {
			return errors.New("setup")
		}
		if err := localAssertInstructionAccount(instruction.Accounts[0], swapper, true, true); err != nil {
			return err
		}
		owner := instruction.Accounts[2]
		if (owner.Pubkey != swapper && owner.Pubkey != state) || owner.IsSigner || owner.IsWritable {
			return errors.New("setup")
		}
		if _, exists := seenOwners[owner.Pubkey]; exists {
			return errors.New("setup")
		}
		seenOwners[owner.Pubkey] = struct{}{}
		allowOffCurve := owner.Pubkey == state
		expectedATA, err := localAssociatedTokenAddress(owner.Pubkey, sourceUSDC, allowOffCurve)
		if err != nil {
			return err
		}
		checks := []struct {
			index    int
			pubkey   string
			signer   bool
			writable bool
		}{
			{1, expectedATA, false, true},
			{3, sourceUSDC, false, false},
			{4, localSolanaSystemProgram, false, false},
			{5, localSolanaTokenProgram, false, false},
		}
		for _, check := range checks {
			if err := localAssertInstructionAccount(instruction.Accounts[check.index], check.pubkey, check.signer, check.writable); err != nil {
				return err
			}
		}
		data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes)
		if err != nil || len(data) != 0 && (len(data) != 1 || data[0] != 1) {
			return errors.New("setup")
		}
	}
	if _, ok := seenOwners[state]; !ok {
		return errors.New("setup")
	}
	return nil
}

// localValidateJupiterInstruction checks what an order depends on: who signs, how much EURC goes
// from which account, and where the USDC arrives. The pools between them are the provider's choice.
// The order's own minimum and the comparisons at the end of the transaction bound what a route can
// do.
func localValidateJupiterInstruction(instruction MayanSwiftV2LocalSourceSwapInstruction, facts bridgeDirection, quote MayanSwiftV2Quote, stateTokenAccount, swapper, minimumIntermediate string) error {
	wallet, err := localNewSwapWallet(swapper, facts)
	if err != nil {
		return err
	}
	head := []MayanSwiftV2LocalSourceSwapInstructionAccount{
		{Pubkey: swapper, IsSigner: true},
		{Pubkey: wallet.sourceAccount, IsWritable: true},
		{Pubkey: wallet.usdcAccount, IsWritable: true},
		{Pubkey: facts.sourceTokenAddress},
		{Pubkey: facts.sourceUSDCAddress},
		{Pubkey: localSolanaTokenProgram},
		{Pubkey: localSolanaTokenProgram},
		{Pubkey: stateTokenAccount, IsWritable: true},
		{Pubkey: localSolanaAnchorEventAuthority},
		{Pubkey: bridgeSolanaJupiterV6},
	}
	if instruction.ProgramID != bridgeSolanaJupiterV6 || len(instruction.Accounts) < len(head) ||
		!slices.Equal(instruction.Accounts[:len(head)], head) {
		return errors.New("jupiter")
	}
	for _, account := range instruction.Accounts[len(head):] {
		if account.IsSigner {
			return errors.New("jupiter")
		}
	}
	data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes)
	if err != nil || len(data) < 34 || hex.EncodeToString(data[:8]) != localSolanaRouteV2Discriminator {
		return errors.New("jupiter")
	}
	inputAmount := binary.LittleEndian.Uint64(data[8:])
	quotedOutput := binary.LittleEndian.Uint64(data[16:])
	slippageBPS := binary.LittleEndian.Uint16(data[24:])
	// Two fees, of two bytes each: of the platform, and on a better price than the quoted one.
	routeFees := binary.LittleEndian.Uint32(data[26:])
	if inputAmount != mustLocalUint64(quote.AmountIn) || quotedOutput < mustLocalUint64(minimumIntermediate) || routeFees != 0 || slippageBPS > 10_000 {
		return errors.New("jupiter")
	}
	return nil
}
