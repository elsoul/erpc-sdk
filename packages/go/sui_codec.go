package erpc

import (
	"bytes"
	"encoding/binary"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

// suiField is one field of a suirpcv2 message, read from its struct tags. How
// the field is encoded follows from its Go type.
type suiField struct {
	number int
	name   string
	oneof  string
}

// suiMaxMemory limits the structs, maps and bytes values of one response: an empty
// message is two bytes on the wire and a whole struct in memory.
const suiMaxMemory = 256 << 20

var suiFieldTables sync.Map

func suiFields(message reflect.Type) []suiField {
	if fields, ok := suiFieldTables.Load(message); ok {
		return fields.([]suiField)
	}
	fields := make([]suiField, message.NumField())
	for i := range fields {
		field := message.Field(i)
		number, _ := strconv.Atoi(field.Tag.Get("sui"))
		fields[i] = suiField{number: number, name: field.Name, oneof: field.Tag.Get("oneof")}
	}
	suiFieldTables.Store(message, fields)
	return fields
}

func suiWireType(field reflect.Type) int {
	switch field.Kind() {
	case reflect.Pointer:
		return suiWireType(field.Elem())
	case reflect.Float64:
		return 1
	case reflect.String, reflect.Slice, reflect.Struct:
		return 2
	default:
		return 0
	}
}

func suiRepeated(field reflect.Type) bool {
	return field.Kind() == reflect.Slice && field.Elem().Kind() != reflect.Uint8
}

func suiRequestError(path, expected string) error {
	return sdkError(ErrorConfig, "Sui "+path+" must be "+expected)
}

// encodeSuiMessage writes the message a suirpcv2 pointer refers to.
func encodeSuiMessage(message reflect.Value, path string, depth int) ([]byte, error) {
	if message.IsNil() {
		return nil, suiRequestError(path, "a message, not nil")
	}
	if depth > suiMaxProtoDepth {
		return nil, suiRequestError(path, "nested at most 100 levels deep")
	}
	message = message.Elem()
	var payload []byte
	chosen := make(map[string]string)
	for i, field := range suiFields(message.Type()) {
		value := message.Field(i)
		if value.IsZero() {
			continue
		}
		if field.oneof != "" {
			if other, set := chosen[field.oneof]; set {
				return nil, suiRequestError(path, "given only one of "+other+" and "+field.name)
			}
			chosen[field.oneof] = field.name
		}
		if err := encodeSuiField(field.number, value, path+"."+field.name, depth, &payload); err != nil {
			return nil, err
		}
	}
	return payload, nil
}

func encodeSuiField(number int, value reflect.Value, path string, depth int, target *[]byte) error {
	switch {
	case value.Kind() == reflect.Map:
		keys := value.MapKeys()
		slices.SortFunc(keys, func(left, right reflect.Value) int { return strings.Compare(left.String(), right.String()) })
		for _, key := range keys {
			at := path + "[" + strconv.Quote(key.String()) + "]"
			var entry []byte
			if err := encodeSuiValue(1, key, at, depth+1, &entry); err != nil {
				return err
			}
			if err := encodeSuiValue(2, value.MapIndex(key), at, depth+1, &entry); err != nil {
				return err
			}
			if err := encodeSuiBytes(number, entry, target); err != nil {
				return err
			}
		}
		return nil
	case !suiRepeated(value.Type()):
		return encodeSuiValue(number, value, path, depth, target)
	case suiWireType(value.Type().Elem()) == 2:
		for i := range value.Len() {
			if err := encodeSuiValue(number, value.Index(i), path+"["+strconv.Itoa(i)+"]", depth, target); err != nil {
				return err
			}
		}
		return nil
	case value.Len() == 0:
		return nil
	default:
		var packed []byte
		for i := range value.Len() {
			encodeSuiScalar(value.Index(i), &packed)
		}
		return encodeSuiBytes(number, packed, target)
	}
}

func encodeSuiValue(number int, value reflect.Value, path string, depth int, target *[]byte) error {
	switch element := reflect.Indirect(value); element.Kind() {
	case reflect.Invalid, reflect.Struct:
		message, err := encodeSuiMessage(value, path, depth+1)
		if err != nil {
			return err
		}
		return encodeSuiBytes(number, message, target)
	case reflect.String:
		if !utf8.ValidString(element.String()) {
			return suiRequestError(path, "valid UTF-8")
		}
		return encodeSuiBytes(number, []byte(element.String()), target)
	case reflect.Slice:
		return encodeSuiBytes(number, element.Bytes(), target)
	default:
		encodeSuiVarint(uint64(number<<3|suiWireType(element.Type())), target)
		encodeSuiScalar(element, target)
		return nil
	}
}

// encodeSuiBytes refuses a request as soon as it cannot fit.
func encodeSuiBytes(number int, value []byte, target *[]byte) error {
	if len(*target)+len(value) > suiMaxRequestBytes {
		return suiRequestTooLarge()
	}
	encodeSuiVarint(uint64(number<<3|2), target)
	encodeSuiVarint(uint64(len(value)), target)
	*target = append(*target, value...)
	return nil
}

func encodeSuiScalar(value reflect.Value, target *[]byte) {
	switch {
	case value.CanFloat():
		*target = binary.LittleEndian.AppendUint64(*target, math.Float64bits(value.Float()))
	case value.CanInt():
		encodeSuiVarint(uint64(value.Int()), target)
	case value.CanUint():
		encodeSuiVarint(value.Uint(), target)
	case value.Bool():
		encodeSuiVarint(1, target)
	default:
		encodeSuiVarint(0, target)
	}
}

// decodeSuiMessage reads data into a suirpcv2 struct. Fields already set are
// merged, as protobuf requires of a message sent in several parts.
func decodeSuiMessage(data []byte, message reflect.Value, depth int, memory *int) error {
	reader := suiReader{data: data, memory: memory}
	if depth > suiMaxProtoDepth || !reader.reserve(message.Type().Size()) {
		return bitcoinInvalidResponse()
	}
	fields := suiFields(message.Type())
	for reader.remaining() > 0 {
		number, wire, err := reader.key()
		if err != nil {
			return err
		}
		index := slices.IndexFunc(fields, func(field suiField) bool { return field.number == number })
		if index < 0 {
			if err := reader.skip(number, wire, depth); err != nil {
				return err
			}
			continue
		}
		for i, field := range fields {
			if i != index && field.oneof != "" && field.oneof == fields[index].oneof {
				message.Field(i).SetZero()
			}
		}
		if err := decodeSuiField(&reader, wire, message.Field(index), depth); err != nil {
			return err
		}
	}
	return nil
}

func decodeSuiField(reader *suiReader, wire int, target reflect.Value, depth int) error {
	if target.Kind() == reflect.Map {
		if wire != 2 {
			return bitcoinInvalidResponse()
		}
		return decodeSuiMapEntry(reader, target, depth+1)
	}
	if !suiRepeated(target.Type()) {
		if err := suiRequireWire(wire, suiWireType(target.Type())); err != nil {
			return err
		}
		return decodeSuiValue(reader, target, depth)
	}
	element := target.Type().Elem()
	if wire == 2 && suiWireType(element) != 2 {
		data, err := reader.bytesValue()
		if err != nil {
			return err
		}
		packed := suiReader{data: data, memory: reader.memory}
		for packed.remaining() > 0 {
			if err := appendSuiElement(&packed, target, depth); err != nil {
				return err
			}
		}
		return nil
	}
	if err := suiRequireWire(wire, suiWireType(element)); err != nil {
		return err
	}
	return appendSuiElement(reader, target, depth)
}

func appendSuiElement(reader *suiReader, target reflect.Value, depth int) error {
	element := reflect.New(target.Type().Elem()).Elem()
	if err := decodeSuiValue(reader, element, depth); err != nil {
		return err
	}
	target.Set(reflect.Append(target, element))
	return nil
}

func decodeSuiMapEntry(reader *suiReader, target reflect.Value, depth int) error {
	data, err := reader.bytesValue()
	if err != nil {
		return err
	}
	// A map starts with room for eight entries and then doubles.
	size, entries := target.Type().Key().Size()+target.Type().Elem().Size(), uintptr(2)
	if target.IsNil() {
		entries = 8
	}
	if depth > suiMaxProtoDepth || !reader.reserve(entries*size+64) {
		return bitcoinInvalidResponse()
	}
	var key string
	value := reflect.New(target.Type().Elem()).Elem()
	if value.Kind() == reflect.Pointer {
		value.Set(reflect.New(value.Type().Elem()))
	}
	entry := suiReader{data: data, memory: reader.memory}
	for entry.remaining() > 0 {
		number, wire, err := entry.key()
		if err != nil {
			return err
		}
		switch {
		case number == 1 && wire == 2:
			key, err = entry.stringValue()
		case number == 2 && wire == suiWireType(value.Type()):
			err = decodeSuiValue(&entry, value, depth)
		case number <= 2:
			err = bitcoinInvalidResponse()
		default:
			err = entry.skip(number, wire, depth)
		}
		if err != nil {
			return err
		}
	}
	if target.IsNil() {
		target.Set(reflect.MakeMap(target.Type()))
	}
	target.SetMapIndex(reflect.ValueOf(key), value)
	return nil
}

func decodeSuiValue(reader *suiReader, target reflect.Value, depth int) error {
	if target.Kind() == reflect.Pointer {
		if target.IsNil() {
			target.Set(reflect.New(target.Type().Elem()))
		}
		target = target.Elem()
	}
	switch target.Kind() {
	case reflect.Struct:
		data, err := reader.bytesValue()
		if err != nil {
			return err
		}
		return decodeSuiMessage(data, target, depth+1, reader.memory)
	case reflect.String:
		value, err := reader.stringValue()
		target.SetString(value)
		return err
	case reflect.Slice:
		value, err := reader.bytesValue()
		if err == nil && !reader.reserve(target.Type().Size()) {
			err = bitcoinInvalidResponse()
		}
		target.SetBytes(bytes.Clone(value))
		return err
	case reflect.Float64:
		start := reader.offset
		if err := reader.skip(0, 1, depth); err != nil {
			return err
		}
		target.SetFloat(math.Float64frombits(binary.LittleEndian.Uint64(reader.data[start:])))
		return nil
	}
	// A value wider than its field keeps the low bits, as protobuf requires.
	value, err := reader.varint()
	switch {
	case target.CanInt():
		target.SetInt(int64(value))
	case target.CanUint():
		target.SetUint(value)
	default:
		target.SetBool(value != 0)
	}
	return err
}
