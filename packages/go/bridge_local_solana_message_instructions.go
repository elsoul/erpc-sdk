package erpc

// The Solana instructions a local build adds around the source swap.

import (
	"encoding/base64"
	"errors"
	"strconv"
)

func localWrapCPIProxy(instruction MayanSwiftV2LocalSourceSwapInstruction) MayanSwiftV2LocalSourceSwapInstruction {
	accounts := make([]MayanSwiftV2LocalSourceSwapInstructionAccount, 0, len(instruction.Accounts)+1)
	accounts = append(accounts, MayanSwiftV2LocalSourceSwapInstructionAccount{Pubkey: instruction.ProgramID})
	accounts = append(accounts, instruction.Accounts...)
	return MayanSwiftV2LocalSourceSwapInstruction{ProgramID: localSolanaCPIProxyProgram, Accounts: accounts, DataBase64: instruction.DataBase64}
}

func localMakeATAInstruction(swapper, owner, mint string, allowOwnerOffCurve bool) (MayanSwiftV2LocalSourceSwapInstruction, error) {
	ata, err := localAssociatedTokenAddress(owner, mint, allowOwnerOffCurve)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	return MayanSwiftV2LocalSourceSwapInstruction{
		ProgramID: localSolanaAssociatedTokenProgram,
		Accounts: []MayanSwiftV2LocalSourceSwapInstructionAccount{
			{Pubkey: swapper, IsSigner: true, IsWritable: true},
			{Pubkey: ata, IsWritable: true},
			{Pubkey: owner},
			{Pubkey: mint},
			{Pubkey: localSolanaSystemProgram},
			{Pubkey: localSolanaTokenProgram},
			{Pubkey: localSolanaSysvarRent},
		},
		DataBase64: base64.StdEncoding.EncodeToString([]byte{1}),
	}, nil
}

func localMakeSPLTransferInstruction(source, destination, owner string, amount uint64) MayanSwiftV2LocalSourceSwapInstruction {
	data := append([]byte{3}, localWriteUint64LE(amount)...)
	return MayanSwiftV2LocalSourceSwapInstruction{
		ProgramID: localSolanaTokenProgram,
		Accounts: []MayanSwiftV2LocalSourceSwapInstructionAccount{
			{Pubkey: source, IsWritable: true},
			{Pubkey: destination, IsWritable: true},
			{Pubkey: owner, IsSigner: true},
		},
		DataBase64: base64.StdEncoding.EncodeToString(data),
	}
}

func localMakeComputeUnitPriceInstruction(value uint64) MayanSwiftV2LocalSourceSwapInstruction {
	data := append([]byte{3}, localWriteUint64LE(value)...)
	return MayanSwiftV2LocalSourceSwapInstruction{ProgramID: localSolanaComputeBudgetProgram, DataBase64: base64.StdEncoding.EncodeToString(data)}
}

func localMakeSwiftInitInstruction(quote MayanSwiftV2Quote, facts bridgeDirection, swapper, destination, state, stateToken, minimumIntermediate string, cancelFee, refundFee, submitFee uint64, mode uint8, orderNonce string) (MayanSwiftV2LocalSourceSwapInstruction, error) {
	minimum, err := strconv.ParseUint(minimumIntermediate, 10, 64)
	if err != nil || minimum == 0 {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("init")
	}
	destinationMinimum, err := strconv.ParseUint(quote.MinimumAmountOut, 10, 64)
	if err != nil || destinationMinimum == 0 {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("init")
	}
	deadline, err := strconv.ParseUint(quote.Deadline, 10, 64)
	if err != nil || deadline == 0 {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("init")
	}
	destinationBytes, err := localNativeAddressBytes(destination, facts.destinationChainID)
	if err != nil || len(destinationBytes) != 32 {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("init")
	}
	destinationTokenBytes, err := localNativeAddressBytes(facts.destinationTokenAddress, facts.destinationChainID)
	if err != nil || len(destinationTokenBytes) != 32 {
		return MayanSwiftV2LocalSourceSwapInstruction{}, errors.New("init")
	}
	random, err := localSwiftRandom(quote.QuoteID, orderNonce)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	relayerAccount, err := localAssociatedTokenAddress(swapper, facts.sourceUSDCAddress, false)
	if err != nil {
		return MayanSwiftV2LocalSourceSwapInstruction{}, err
	}
	data := make([]byte, 198)
	discriminator, _ := localHexToBytes(localSolanaInitOrderDiscriminator)
	copy(data[0:8], discriminator)
	copy(data[8:16], localWriteUint64LE(minimum))
	data[16] = 0
	copy(data[17:25], localWriteUint64LE(submitFee))
	copy(data[25:57], destinationBytes)
	copy(data[57:59], localWriteUint16LE(uint16(facts.destinationWormholeChainID)))
	copy(data[59:91], destinationTokenBytes)
	copy(data[91:99], localWriteUint64LE(destinationMinimum))
	copy(data[99:107], localWriteUint64LE(0))
	copy(data[107:115], localWriteUint64LE(cancelFee))
	copy(data[115:123], localWriteUint64LE(refundFee))
	copy(data[123:131], localWriteUint64LE(deadline))
	copy(data[131:163], make([]byte, 32))
	data[163] = 0
	data[164] = 0
	data[165] = mode
	copy(data[166:198], random)
	return MayanSwiftV2LocalSourceSwapInstruction{
		ProgramID: bridgeSolanaSwiftProgram,
		Accounts: []MayanSwiftV2LocalSourceSwapInstructionAccount{
			{Pubkey: swapper},
			{Pubkey: swapper, IsSigner: true, IsWritable: true},
			{Pubkey: state, IsWritable: true},
			{Pubkey: stateToken, IsWritable: true},
			{Pubkey: relayerAccount, IsWritable: true},
			{Pubkey: bridgeSolanaSwiftProgram},
			{Pubkey: facts.sourceUSDCAddress},
			{Pubkey: localSolanaFeeManagerProgram},
			{Pubkey: localSolanaTokenProgram},
			{Pubkey: localSolanaSystemProgram},
		},
		DataBase64: base64.StdEncoding.EncodeToString(data),
	}, nil
}
