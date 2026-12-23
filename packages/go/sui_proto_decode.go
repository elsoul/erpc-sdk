package erpc

// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// Copyright (c) Mysten Labs, Inc.
//
// This file decodes the messages of the modified, handwritten projection that
// sui_proto.go describes. The component terms are also recorded in
// THIRD_PARTY_NOTICES.md.

func decodeSuiServiceInfo(data []byte, target *suiServiceInfo, depth int) error {
	if depth > suiMaxProtoDepth {
		return bitcoinInvalidResponse()
	}
	reader := suiReader{data: data}
	for reader.remaining() > 0 {
		field, wire, err := reader.key()
		if err != nil {
			return err
		}
		switch field {
		case 1:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			target.chainID, err = reader.stringValue()
			if err != nil {
				return err
			}
			target.chainIDSet = true
		case 2:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			target.chain, err = reader.stringValue()
			if err != nil {
				return err
			}
		case 3:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.epoch, err = reader.varint()
			if err != nil {
				return err
			}
			target.epochSet = true
		case 4:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.checkpoint, err = reader.varint()
			if err != nil {
				return err
			}
			target.checkpointSet = true
		case 5:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			payload, err := reader.bytesValue()
			if err != nil {
				return err
			}
			if err := decodeSuiTimestamp(payload, &target.timestamp, depth+1); err != nil {
				return err
			}
			target.timestampSet = true
		case 6:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.lowest, err = reader.varint()
			if err != nil {
				return err
			}
			target.lowestSet = true
		case 7:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.lowestObjects, err = reader.varint()
			if err != nil {
				return err
			}
			target.lowestObjectsSet = true
		case 8:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			value, err := reader.stringValue()
			if err != nil {
				return err
			}
			target.server = &value
			target.serverSet = true
		default:
			if err := reader.skip(field, wire, depth); err != nil {
				return err
			}
		}
	}
	if !target.chainIDSet || !target.timestampSet || !target.epochSet || !target.checkpointSet || !target.lowestSet || !target.lowestObjectsSet || target.timestamp.nanos < 0 || target.timestamp.nanos >= 1_000_000_000 {
		return bitcoinInvalidResponse()
	}
	return nil
}

func decodeSuiObject(data []byte, target *suiObject, depth int) error {
	if depth > suiMaxProtoDepth {
		return bitcoinInvalidResponse()
	}
	reader := suiReader{data: data}
	for reader.remaining() > 0 {
		field, wire, err := reader.key()
		if err != nil {
			return err
		}
		switch field {
		case 2:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			target.objectID, err = reader.stringValue()
			if err != nil {
				return err
			}
			target.objectIDSet = true
		case 3:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.version, err = reader.varint()
			if err != nil {
				return err
			}
			target.versionSet = true
		case 4:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			target.digest, err = reader.stringValue()
			if err != nil {
				return err
			}
			target.digestSet = true
		default:
			if err := reader.skip(field, wire, depth); err != nil {
				return err
			}
		}
	}
	return nil
}

func decodeSuiObjectResponse(data []byte) (SuiObjectSummary, error) {
	reader := suiReader{data: data}
	var object suiObject
	present := false
	for reader.remaining() > 0 {
		field, wire, err := reader.key()
		if err != nil {
			return SuiObjectSummary{}, err
		}
		if field == 1 {
			if err := suiRequireWire(wire, 2); err != nil {
				return SuiObjectSummary{}, err
			}
			payload, err := reader.bytesValue()
			if err != nil {
				return SuiObjectSummary{}, err
			}
			if err := decodeSuiObject(payload, &object, 1); err != nil {
				return SuiObjectSummary{}, err
			}
			present = true
		} else if err := reader.skip(field, wire, 0); err != nil {
			return SuiObjectSummary{}, err
		}
	}
	if !present || !object.objectIDSet || !object.versionSet || !object.digestSet {
		return SuiObjectSummary{}, bitcoinInvalidResponse()
	}
	return SuiObjectSummary{ObjectID: object.objectID, Version: object.version, Digest: object.digest}, nil
}

func decodeSuiBalance(data []byte, target *suiBalance, depth int) error {
	if depth > suiMaxProtoDepth {
		return bitcoinInvalidResponse()
	}
	reader := suiReader{data: data}
	for reader.remaining() > 0 {
		field, wire, err := reader.key()
		if err != nil {
			return err
		}
		switch field {
		case 1:
			if err := suiRequireWire(wire, 2); err != nil {
				return err
			}
			target.coinType, err = reader.stringValue()
			if err != nil {
				return err
			}
			target.coinTypeSet = true
		case 3:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.balance, err = reader.varint()
			if err != nil {
				return err
			}
			target.balanceSet = true
		case 4:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.addressBalance, err = reader.varint()
			if err != nil {
				return err
			}
		case 5:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			target.coinBalance, err = reader.varint()
			if err != nil {
				return err
			}
		default:
			if err := reader.skip(field, wire, depth); err != nil {
				return err
			}
		}
	}
	return nil
}

func decodeSuiBalanceResponse(data []byte) (SuiBalance, error) {
	reader := suiReader{data: data}
	var balance suiBalance
	present := false
	for reader.remaining() > 0 {
		field, wire, err := reader.key()
		if err != nil {
			return SuiBalance{}, err
		}
		if field == 1 {
			if err := suiRequireWire(wire, 2); err != nil {
				return SuiBalance{}, err
			}
			payload, err := reader.bytesValue()
			if err != nil {
				return SuiBalance{}, err
			}
			if err := decodeSuiBalance(payload, &balance, 1); err != nil {
				return SuiBalance{}, err
			}
			present = true
		} else if err := reader.skip(field, wire, 0); err != nil {
			return SuiBalance{}, err
		}
	}
	// Sui leaves out a part that is zero. The sum still has to match the total.
	if !present || !balance.coinTypeSet || !balance.balanceSet || balance.addressBalance > ^uint64(0)-balance.coinBalance || balance.addressBalance+balance.coinBalance != balance.balance {
		return SuiBalance{}, bitcoinInvalidResponse()
	}
	return SuiBalance{CoinType: balance.coinType, Balance: balance.balance, AddressBalance: balance.addressBalance, CoinBalance: balance.coinBalance}, nil
}
