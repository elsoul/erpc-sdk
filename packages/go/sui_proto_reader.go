package erpc

// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// Copyright (c) Mysten Labs, Inc.
//
// This file reads the protobuf wire format for the modified, handwritten
// projection that sui_proto.go describes. The component terms are also recorded
// in THIRD_PARTY_NOTICES.md.

import (
	"math"
	"unicode/utf8"
)

type suiReader struct {
	data   []byte
	offset int
	// memory counts down the bytes decoding a response may still allocate. Only
	// the suirpcv2 decoder uses it.
	memory *int
}

func (reader *suiReader) reserve(size uintptr) bool {
	*reader.memory -= int(size)
	return *reader.memory >= 0
}

func (reader *suiReader) remaining() int { return len(reader.data) - reader.offset }

func (reader *suiReader) varint() (uint64, error) {
	var value uint64
	for index := 0; index < 10; index++ {
		if reader.offset >= len(reader.data) {
			return 0, bitcoinInvalidResponse()
		}
		byteValue := reader.data[reader.offset]
		reader.offset++
		if index == 9 && byteValue > 1 {
			return 0, bitcoinInvalidResponse()
		}
		value |= uint64(byteValue&0x7f) << (7 * index)
		if byteValue&0x80 == 0 {
			return value, nil
		}
	}
	return 0, bitcoinInvalidResponse()
}

func (reader *suiReader) key() (int, int, error) {
	value, err := reader.varint()
	if err != nil {
		return 0, 0, err
	}
	fieldValue := value >> 3
	wire := int(value & 7)
	if fieldValue == 0 || fieldValue > (1<<29)-1 || wire > 5 {
		return 0, 0, bitcoinInvalidResponse()
	}
	return int(fieldValue), wire, nil
}

func (reader *suiReader) bytesValue() ([]byte, error) {
	length, err := reader.varint()
	if err != nil {
		return nil, err
	}
	if length > uint64(reader.remaining()) || length > uint64(math.MaxInt) {
		return nil, bitcoinInvalidResponse()
	}
	start := reader.offset
	reader.offset += int(length)
	return reader.data[start:reader.offset], nil
}

func (reader *suiReader) stringValue() (string, error) {
	value, err := reader.bytesValue()
	if err != nil {
		return "", err
	}
	if !utf8.Valid(value) {
		return "", bitcoinInvalidResponse()
	}
	return string(value), nil
}

func (reader *suiReader) skip(field, wire int, depth int) error {
	if depth > suiMaxProtoDepth {
		return bitcoinInvalidResponse()
	}
	if wire == 3 && depth >= suiMaxProtoDepth {
		return bitcoinInvalidResponse()
	}
	switch wire {
	case 0:
		_, err := reader.varint()
		return err
	case 1:
		if reader.remaining() < 8 {
			return bitcoinInvalidResponse()
		}
		reader.offset += 8
		return nil
	case 2:
		_, err := reader.bytesValue()
		return err
	case 3:
		for {
			nestedField, nestedWire, err := reader.key()
			if err != nil {
				return err
			}
			if nestedWire == 4 {
				if nestedField != field {
					return bitcoinInvalidResponse()
				}
				return nil
			}
			if err := reader.skip(nestedField, nestedWire, depth+1); err != nil {
				return err
			}
		}
	case 5:
		if reader.remaining() < 4 {
			return bitcoinInvalidResponse()
		}
		reader.offset += 4
		return nil
	default:
		return bitcoinInvalidResponse()
	}
}

func suiRequireWire(actual, expected int) error {
	if actual != expected {
		return bitcoinInvalidResponse()
	}
	return nil
}
