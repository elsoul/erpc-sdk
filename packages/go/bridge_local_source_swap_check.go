package erpc

// Checks on the instructions a source swap returns.

import (
	"encoding/binary"
	"errors"
	"strconv"
)

func localInstructionFromNode(node *bridgeJSONNode) (MayanSwiftV2LocalSourceSwapInstruction, error) {
	if !localExactObjectKeys(node, "programId", "accounts", "data") {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("instruction")
	}
	programValue, err := localString(node, "programId", false)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	program, _, err := localCanonicalSolanaAddress(programValue)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	accountsNode, err := localRequiredNode(node, "accounts")
	if err != nil || accountsNode.arrayItems == nil || len(accountsNode.arrayItems) > localMaxSolanaSwapAccounts {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("instruction")
	}
	accounts := make([]MayanSwiftV2LocalSourceSwapInstructionAccount, len(accountsNode.arrayItems))
	for index, accountNode := range accountsNode.arrayItems {
		if !localExactObjectKeys(accountNode, "pubkey", "isSigner", "isWritable") {
			return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("account")
		}
		pubkey, err := localString(accountNode, "pubkey", false)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapInstruction{}, err
		}
		canonical, _, err := localCanonicalSolanaAddress(pubkey)
		if err != nil {
			return MayanSwiftV2LocalSourceSwapInstruction{}, err
		}
		isSigner, err := localBool(accountNode, "isSigner")
		if err != nil {
			return MayanSwiftV2LocalSourceSwapInstruction{}, err
		}
		isWritable, err := localBool(accountNode, "isWritable")
		if err != nil {
			return MayanSwiftV2LocalSourceSwapInstruction{}, err
		}
		accounts[index] = MayanSwiftV2LocalSourceSwapInstructionAccount{Pubkey: canonical, IsSigner: isSigner, IsWritable: isWritable}
	}
	data, err := localString(node, "data", true)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	if _, err := localBase64Decode(data, localMaxSolanaSwapDataBytes, true); err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	return MayanSwiftV2LocalSourceSwapInstruction{ProgramID: program, Accounts: accounts, DataBase64: data}, nil
}

func localInstructionAccount(instruction MayanSwiftV2LocalSourceSwapInstruction, index int) (MayanSwiftV2LocalSourceSwapInstructionAccount, error) {
	if index < 0 || index >= len(instruction.Accounts) {
		return MayanSwiftV2LocalSourceSwapInstructionAccount{}, errors.New("account")
	}
	return instruction.Accounts[index], nil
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
		data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes, true)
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
		payer, _ := localInstructionAccount(instruction, 0)
		if err := localAssertInstructionAccount(payer, swapper, true, true); err != nil {
			return err
		}
		owner, _ := localInstructionAccount(instruction, 2)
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
			account, _ := localInstructionAccount(instruction, check.index)
			if err := localAssertInstructionAccount(account, check.pubkey, check.signer, check.writable); err != nil {
				return err
			}
		}
		data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes, true)
		if err != nil || len(data) != 0 && (len(data) != 1 || data[0] != 1) {
			return errors.New("setup")
		}
	}
	if _, ok := seenOwners[state]; !ok {
		return errors.New("setup")
	}
	return nil
}

func localValidateJupiterInstruction(instruction MayanSwiftV2LocalSourceSwapInstruction, facts bridgeDirection, quote MayanSwiftV2Quote, stateTokenAccount, swapper, minimumIntermediate string, sourceRoot *bridgeJSONNode) error {
	if instruction.ProgramID != bridgeSolanaJupiterV6 || len(instruction.Accounts) < 8 || len(instruction.Accounts) > localMaxSolanaSwapAccounts {
		return errors.New("jupiter")
	}
	data, err := localBase64Decode(instruction.DataBase64, localMaxSolanaSwapDataBytes, true)
	if err != nil || len(data) < 8 || localBytesToHex(data[:8]) != localSolanaRouteV2Discriminator {
		return errors.New("jupiter")
	}
	quoteResponse, err := localRequiredNode(sourceRoot, "quoteResponse")
	if err != nil || quoteResponse.objectEntries == nil {
		return errors.New("jupiter")
	}
	quoteResponseRaw, err := localRequiredNode(quoteResponse, "raw")
	if err != nil || quoteResponseRaw.objectEntries == nil {
		return errors.New("jupiter")
	}
	routePlan, err := localRequiredNode(quoteResponseRaw, "routePlan")
	if err != nil || routePlan.arrayItems == nil || len(routePlan.arrayItems) != 1 {
		return errors.New("jupiter")
	}
	routeEntry, err := localArrayNode(routePlan, 0)
	if err != nil {
		return err
	}
	swapInfo, err := localRequiredNode(routeEntry, "swapInfo")
	if err != nil || swapInfo.objectEntries == nil {
		return errors.New("jupiter")
	}
	quoteInput, err := localString(quoteResponse, "inputMint", false)
	if err != nil || !providerAddressEquals(quoteInput, facts.sourceTokenAddress) {
		return errors.New("jupiter")
	}
	quoteOutput, err := localString(quoteResponse, "outputMint", false)
	if err != nil || !providerAddressEquals(quoteOutput, facts.sourceUSDCAddress) {
		return errors.New("jupiter")
	}
	rawInput, err := localString(quoteResponseRaw, "inputMint", false)
	if err != nil || !providerAddressEquals(rawInput, facts.sourceTokenAddress) {
		return errors.New("jupiter")
	}
	rawOutput, err := localString(quoteResponseRaw, "outputMint", false)
	if err != nil || !providerAddressEquals(rawOutput, facts.sourceUSDCAddress) {
		return errors.New("jupiter")
	}
	swapInput, err := localString(swapInfo, "inputMint", false)
	if err != nil || !providerAddressEquals(swapInput, facts.sourceTokenAddress) {
		return errors.New("jupiter")
	}
	swapOutput, err := localString(swapInfo, "outputMint", false)
	if err != nil || !providerAddressEquals(swapOutput, facts.sourceUSDCAddress) {
		return errors.New("jupiter")
	}
	inAmount, err := localString(swapInfo, "inAmount", false)
	if err != nil {
		return errors.New("jupiter")
	}
	outAmount, err := localString(swapInfo, "outAmount", false)
	if err != nil {
		return errors.New("jupiter")
	}
	_, inputValue, err := localUint64String(inAmount, true)
	if err != nil {
		return errors.New("jupiter")
	}
	_, outputValue, err := localUint64String(outAmount, true)
	if err != nil {
		return errors.New("jupiter")
	}
	quoteAmount, err := strconv.ParseUint(quote.AmountIn, 10, 64)
	if err != nil {
		return errors.New("jupiter")
	}
	minimumValue, err := strconv.ParseUint(minimumIntermediate, 10, 64)
	if err != nil || inputValue != quoteAmount || outputValue < minimumValue {
		return errors.New("jupiter")
	}
	label, err := localString(swapInfo, "label", false)
	if err != nil {
		return errors.New("jupiter")
	}
	var expectedTail string
	var expectedCount int
	var expectedDex, expectedPool string
	switch label {
	case "Whirlpool":
		expectedTail, expectedCount, expectedDex, expectedPool = localSolanaWhirlpoolTail, 22, localSolanaWhirlpoolProgram, localSolanaWhirlpoolPool
	case "Raydium CLMM":
		expectedTail, expectedCount, expectedDex, expectedPool = localSolanaRaydiumTail, 25, localSolanaRaydiumProgram, localSolanaRaydiumPool
	default:
		return errors.New("jupiter")
	}
	tailBytes, err := localHexToBytes(expectedTail)
	if err != nil || len(data) != 28+len(tailBytes) || localBytesToHex(data[28:]) != expectedTail {
		return errors.New("jupiter")
	}
	if len(instruction.Accounts) != expectedCount {
		return errors.New("jupiter")
	}
	dex, err := localInstructionAccount(instruction, 10)
	if err != nil {
		return err
	}
	if err := localAssertInstructionAccount(dex, expectedDex, false, false); err != nil {
		return err
	}
	pool, err := localInstructionAccount(instruction, 13)
	if err != nil {
		return err
	}
	if err := localAssertInstructionAccount(pool, expectedPool, false, true); err != nil {
		return err
	}
	ammKey, err := localString(swapInfo, "ammKey", false)
	if err != nil || ammKey != expectedPool {
		return errors.New("jupiter")
	}
	if len(data) < 28 {
		return errors.New("jupiter")
	}
	inputAmount := binary.LittleEndian.Uint64(data[8:16])
	quotedOutput := binary.LittleEndian.Uint64(data[16:24])
	slippageBPS := binary.LittleEndian.Uint16(data[24:26])
	platformBPS := binary.LittleEndian.Uint16(data[26:28])
	if inputAmount != quoteAmount || quotedOutput < minimumValue || platformBPS != 0 || slippageBPS > 10_000 {
		return errors.New("jupiter")
	}
	traderEURC, err := localAssociatedTokenAddress(swapper, facts.sourceTokenAddress, false)
	if err != nil {
		return err
	}
	traderUSDC, err := localAssociatedTokenAddress(swapper, facts.sourceUSDCAddress, false)
	if err != nil {
		return err
	}
	expected := make([]MayanSwiftV2LocalSourceSwapInstructionAccount, 0, expectedCount)
	appendExpected := func(pubkey string, signer, writable bool) {
		expected = append(expected, MayanSwiftV2LocalSourceSwapInstructionAccount{Pubkey: pubkey, IsSigner: signer, IsWritable: writable})
	}
	appendExpected(swapper, true, false)
	appendExpected(traderEURC, false, true)
	appendExpected(traderUSDC, false, true)
	appendExpected(facts.sourceTokenAddress, false, false)
	appendExpected(facts.sourceUSDCAddress, false, false)
	appendExpected(localSolanaTokenProgram, false, false)
	appendExpected(localSolanaTokenProgram, false, false)
	appendExpected(stateTokenAccount, false, true)
	appendExpected(localSolanaAnchorEventAuthority, false, false)
	appendExpected(bridgeSolanaJupiterV6, false, false)
	if label == "Whirlpool" {
		appendExpected(localSolanaWhirlpoolProgram, false, false)
		appendExpected(localSolanaTokenProgram, false, false)
		appendExpected(swapper, false, false)
		appendExpected(localSolanaWhirlpoolPool, false, true)
		appendExpected(traderUSDC, false, true)
		appendExpected("6i68TM44UYSawGAS4Bx1vX31Af7QNZaRNBLUbc4r8exB", false, true)
		appendExpected(traderEURC, false, true)
		appendExpected("8aq9zUXe37KLtXSaEYt7oq65oNAJiu1my2kRNMRPhTD5", false, true)
		appendExpected("7qscKXFXCd1WQinZJvSDLsGLTTEwjmd88a871pz2V3Ja", false, true)
		appendExpected("CaohZGaBaLmXyFQ4cLc83wGZTET7Mt9xMtUqR9EGaMHF", false, true)
		appendExpected("7Mr4WYMiGPAXkyt9ePsHHmV6ust3U6dHwBmyfMRiHPA7", false, true)
		appendExpected("9BjNZYSCZ3ac3XUYVKte4YYtmBGd7ATKfRshTGN99NxQ", false, false)
	} else {
		appendExpected(localSolanaRaydiumProgram, false, false)
		appendExpected(swapper, false, false)
		appendExpected("9iFER3bpjf1PTTCQCfTRu17EJgvsxo9pVyA9QWwEuX4x", false, false)
		appendExpected(localSolanaRaydiumPool, false, true)
		appendExpected(traderEURC, false, true)
		appendExpected(traderUSDC, false, true)
		appendExpected("GFwsANMCPK8W3WhqTnwVP8JiwHaAr3cNDe5TJqgHHSPe", false, true)
		appendExpected("ECw2X1TYbsrqFgdiYApNpn2ggznbj8pL5tREpY9Fb8jY", false, true)
		appendExpected("2UQncszfVU7igwDiGN3jq2sUKzziLxDZqNsJEXzEob5x", false, true)
		appendExpected(localSolanaTokenProgram, false, false)
		appendExpected("BVvv13QAQjPYKTWrpX7wQbhBAu3pbWwTb8P9SAqgRNKQ", false, true)
		appendExpected("4HSR9WBSHgw7n5V8WGYYhLW8g92RPSrgnf2CHzbeQrrr", false, true)
		appendExpected("HssFpWsQcNbJXBro1NVWCFAYEh8jp6NJV2nyFhE1zMGj", false, true)
		appendExpected("DKcmVcrXuiF5FZre6h8GqurR2sKChUGBakxdTX7dSDw9", false, true)
		appendExpected(bridgeSolanaJupiterV6, false, false)
	}
	if len(expected) != len(instruction.Accounts) {
		return errors.New("jupiter")
	}
	for index, want := range expected {
		if err := localAssertInstructionAccount(instruction.Accounts[index], want.Pubkey, want.IsSigner, want.IsWritable); err != nil {
			return err
		}
	}
	return nil
}
