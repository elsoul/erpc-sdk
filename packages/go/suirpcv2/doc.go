// Package suirpcv2 holds the messages of the Sui RPC v2 methods that the Sui
// gRPC-Web client of the erpc package sends and returns whole.
//
// A nil field is absent. Write a present scalar with new, as in
// new("0x5") or new(uint64(7)). An empty list or map is the same as an absent
// one. The fields of [Timestamp] and [Duration] are always present.
//
// A oneof is a set of fields of which at most one may be set. Each message that
// has one names its fields, and a request that sets two of them is refused
// before it is sent.
//
// An enum may hold a number this package has no constant for.
package suirpcv2

import "strconv"

func enumName[Enum ~int32](value Enum, names map[Enum]string) string {
	if name, ok := names[value]; ok {
		return name
	}
	return strconv.Itoa(int(value))
}
