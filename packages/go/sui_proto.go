package erpc

// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// Copyright (c) Mysten Labs, Inc.
//
// This file, sui_proto_decode.go, and sui_proto_reader.go are a modified,
// handwritten, dependency-free bounded projection of the pinned MystenLabs Sui
// API schema at commit aa9ba2c13b2a9348059b38110e64af39849a0377. They retain
// only the nine message shapes required by the three read-only gRPC-Web methods.
// Pinned upstream schema paths:
// - proto/sui/rpc/v2/ledger_service.proto
// - proto/sui/rpc/v2/state_service.proto
// - proto/sui/rpc/v2/object.proto
// - proto/google/protobuf/timestamp.proto
// The component terms are also recorded in THIRD_PARTY_NOTICES.md.
//
// This file holds the message shapes, the Timestamp decoder, and the requests.

import "encoding/binary"

const (
	suiMaxRequestBytes  = 1_048_576
	suiMaxResponseBytes = 8_388_608
	suiMaxTrailerBytes  = 8_192
	suiMaxProtoDepth    = 100
)

// SuiServiceInfo is the chain of a node and its newest checkpoint.
type SuiServiceInfo struct {
	ChainID                          string
	Chain                            string
	Epoch                            uint64
	CheckpointHeight                 uint64
	TimestampSeconds                 int64
	TimestampNanos                   int32
	LowestAvailableCheckpoint        uint64
	LowestAvailableCheckpointObjects uint64
	Server                           *string
}

// SuiObjectSummary names one version of an object.
type SuiObjectSummary struct {
	ObjectID string
	Version  uint64
	Digest   string
}

// SuiBalance is a balance in the smallest unit of its coin type.
type SuiBalance struct {
	CoinType       string
	Balance        uint64
	AddressBalance uint64
	CoinBalance    uint64
}

/*
 * Google Timestamp source-license header (retained in full for the adapted projection):
 * Protocol Buffers - Google's data interchange format
 * Copyright 2008 Google Inc.  All rights reserved.
 * https://developers.google.com/protocol-buffers/
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are
 * met:
 *
 *     * Redistributions of source code must retain the above copyright
 * notice, this list of conditions and the following disclaimer.
 *     * Redistributions in binary form must reproduce the above
 * copyright notice, this list of conditions and the following disclaimer
 * in the documentation and/or other materials provided with the
 * distribution.
 *     * Neither the name of Google Inc. nor the names of its
 * contributors may be used to endorse or promote products derived from
 * this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
 * OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
 * SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
 * LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
 * DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
 * THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
type suiTimestamp struct {
	seconds    int64
	secondsSet bool
	nanos      int32
	nanosSet   bool
}

type suiServiceInfo struct {
	chainID          string
	chainIDSet       bool
	chain            string
	epoch            uint64
	epochSet         bool
	checkpoint       uint64
	checkpointSet    bool
	timestamp        suiTimestamp
	timestampSet     bool
	lowest           uint64
	lowestSet        bool
	lowestObjects    uint64
	lowestObjectsSet bool
	server           *string
	serverSet        bool
}

type suiObject struct {
	objectID    string
	objectIDSet bool
	version     uint64
	versionSet  bool
	digest      string
	digestSet   bool
}

type suiBalance struct {
	coinType       string
	coinTypeSet    bool
	balance        uint64
	balanceSet     bool
	addressBalance uint64
	coinBalance    uint64
}

func decodeSuiTimestamp(data []byte, target *suiTimestamp, depth int) error {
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
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			value, err := reader.varint()
			if err != nil {
				return err
			}
			target.seconds = int64(value)
			target.secondsSet = true
		case 2:
			if err := suiRequireWire(wire, 0); err != nil {
				return err
			}
			value, err := reader.varint()
			if err != nil {
				return err
			}
			target.nanos = int32(value)
			target.nanosSet = true
		default:
			if err := reader.skip(field, wire, depth); err != nil {
				return err
			}
		}
	}
	return nil
}

func encodeSuiVarint(value uint64, target *[]byte) {
	for value >= 0x80 {
		*target = append(*target, byte(value)|0x80)
		value >>= 7
	}
	*target = append(*target, byte(value))
}

func encodeSuiString(field int, value string, target *[]byte) {
	encodeSuiVarint(uint64(field<<3|2), target)
	encodeSuiVarint(uint64(len(value)), target)
	*target = append(*target, value...)
}

func encodeSuiRequest(kind string, objectID string, version *uint64, owner string, coinType string) ([]byte, error) {
	var payload []byte
	switch kind {
	case "GetServiceInfo":
	case "GetObject":
		encodeSuiString(1, objectID, &payload)
		if version != nil {
			encodeSuiVarint(uint64(2<<3), &payload)
			encodeSuiVarint(*version, &payload)
		}
	case "GetBalance":
		encodeSuiString(1, owner, &payload)
		encodeSuiString(2, coinType, &payload)
	default:
		return nil, bitcoinInvalidResponse()
	}
	return frameSuiRequest(payload)
}

func frameSuiRequest(payload []byte) ([]byte, error) {
	if len(payload) > suiMaxRequestBytes-5 {
		return nil, suiRequestTooLarge()
	}
	frame := make([]byte, 5+len(payload))
	frame[0] = 0
	binary.BigEndian.PutUint32(frame[1:5], uint32(len(payload)))
	copy(frame[5:], payload)
	return frame, nil
}

func suiRequestTooLarge() error {
	return sdkError(ErrorConfig, "Sui request exceeds the supported size")
}
