package erpc

// A strict JSON reader that keeps each number as it was written and refuses
// duplicate keys.

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// jsonNode retains parsed values, byte offsets, and original number lexemes.
type bridgeJSONNode struct {
	value         any
	start         int
	end           int
	objectEntries map[string]*bridgeJSONNode
	arrayItems    []*bridgeJSONNode
	rawNumber     string
}

type bridgeJSONParser struct {
	source string
	index  int
}

func parseBridgeJSON(source string) (*bridgeJSONNode, error) {
	if !utf8.ValidString(source) {
		return nil, bridgeError(BridgeProviderInvalidResponse)
	}
	parser := bridgeJSONParser{source: source}
	parser.skipWhitespace()
	root, err := parser.value(0)
	if err != nil {
		return nil, err
	}
	parser.skipWhitespace()
	if parser.index != len(source) {
		return nil, bridgeError(BridgeProviderInvalidResponse)
	}
	return root, nil
}

func (p *bridgeJSONParser) invalid() (*bridgeJSONNode, error) {
	return nil, bridgeError(BridgeProviderInvalidResponse)
}

func (p *bridgeJSONParser) value(depth int) (*bridgeJSONNode, error) {
	if depth > bridgeMaxJSONDepth || p.index >= len(p.source) {
		return p.invalid()
	}
	start := p.index
	switch p.source[p.index] {
	case '{':
		return p.object(start, depth)
	case '[':
		return p.array(start, depth)
	case '"':
		value, err := p.string()
		if err != nil {
			return nil, err
		}
		return &bridgeJSONNode{value: value, start: start, end: p.index}, nil
	case 't':
		if strings.HasPrefix(p.source[p.index:], "true") {
			p.index += 4
			return &bridgeJSONNode{value: true, start: start, end: p.index}, nil
		}
	case 'f':
		if strings.HasPrefix(p.source[p.index:], "false") {
			p.index += 5
			return &bridgeJSONNode{value: false, start: start, end: p.index}, nil
		}
	case 'n':
		if strings.HasPrefix(p.source[p.index:], "null") {
			p.index += 4
			return &bridgeJSONNode{value: nil, start: start, end: p.index}, nil
		}
	case '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
		raw, err := p.number()
		if err != nil {
			return nil, err
		}
		parsed, parseErr := strconv.ParseFloat(raw, 64)
		if parseErr != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
			return p.invalid()
		}
		return &bridgeJSONNode{value: json.Number(raw), rawNumber: raw, start: start, end: p.index}, nil
	}
	return p.invalid()
}

func (p *bridgeJSONParser) object(start, depth int) (*bridgeJSONNode, error) {
	p.index++
	p.skipWhitespace()
	entries := make(map[string]*bridgeJSONNode)
	if p.index < len(p.source) && p.source[p.index] == '}' {
		p.index++
		return &bridgeJSONNode{value: map[string]any{}, objectEntries: entries, start: start, end: p.index}, nil
	}
	for {
		if p.index >= len(p.source) || p.source[p.index] != '"' {
			return p.invalid()
		}
		key, err := p.string()
		if err != nil {
			return nil, err
		}
		if _, exists := entries[key]; exists {
			return p.invalid()
		}
		p.skipWhitespace()
		if p.index >= len(p.source) || p.source[p.index] != ':' {
			return p.invalid()
		}
		p.index++
		p.skipWhitespace()
		child, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		entries[key] = child
		p.skipWhitespace()
		if p.index >= len(p.source) {
			return p.invalid()
		}
		switch p.source[p.index] {
		case '}':
			p.index++
			value := make(map[string]any, len(entries))
			for name, item := range entries {
				value[name] = item.value
			}
			return &bridgeJSONNode{value: value, objectEntries: entries, start: start, end: p.index}, nil
		case ',':
			p.index++
			p.skipWhitespace()
		default:
			return p.invalid()
		}
	}
}

func (p *bridgeJSONParser) array(start, depth int) (*bridgeJSONNode, error) {
	p.index++
	p.skipWhitespace()
	items := make([]*bridgeJSONNode, 0)
	if p.index < len(p.source) && p.source[p.index] == ']' {
		p.index++
		return &bridgeJSONNode{value: []any{}, arrayItems: items, start: start, end: p.index}, nil
	}
	for {
		item, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
		p.skipWhitespace()
		if p.index >= len(p.source) {
			return p.invalid()
		}
		switch p.source[p.index] {
		case ']':
			p.index++
			values := make([]any, len(items))
			for i, item := range items {
				values[i] = item.value
			}
			return &bridgeJSONNode{value: values, arrayItems: items, start: start, end: p.index}, nil
		case ',':
			p.index++
			p.skipWhitespace()
		default:
			return p.invalid()
		}
	}
}

func (p *bridgeJSONParser) string() (string, error) {
	start := p.index
	p.index++
	for p.index < len(p.source) {
		character := p.source[p.index]
		switch character {
		case '"':
			p.index++
			var value string
			if err := json.Unmarshal([]byte(p.source[start:p.index]), &value); err != nil {
				return "", bridgeError(BridgeProviderInvalidResponse)
			}
			return value, nil
		case '\\':
			p.index++
			if p.index >= len(p.source) {
				return "", bridgeError(BridgeProviderInvalidResponse)
			}
			if p.source[p.index] == 'u' {
				if p.index+4 >= len(p.source) {
					return "", bridgeError(BridgeProviderInvalidResponse)
				}
				for i := p.index + 1; i <= p.index+4; i++ {
					if !bridgeIsHexDigit(p.source[i]) {
						return "", bridgeError(BridgeProviderInvalidResponse)
					}
				}
				p.index += 5
				continue
			}
			if !strings.ContainsRune("\"\\/bfnrt", rune(p.source[p.index])) {
				return "", bridgeError(BridgeProviderInvalidResponse)
			}
			p.index++
		default:
			if character < 0x20 {
				return "", bridgeError(BridgeProviderInvalidResponse)
			}
			p.index++
		}
	}
	return "", bridgeError(BridgeProviderInvalidResponse)
}

func (p *bridgeJSONParser) number() (string, error) {
	start := p.index
	if p.source[p.index] == '-' {
		p.index++
		if p.index >= len(p.source) {
			return "", bridgeError(BridgeProviderInvalidResponse)
		}
	}
	if p.source[p.index] == '0' {
		p.index++
		if p.index < len(p.source) && p.source[p.index] >= '0' && p.source[p.index] <= '9' {
			return "", bridgeError(BridgeProviderInvalidResponse)
		}
	} else {
		if p.source[p.index] < '1' || p.source[p.index] > '9' {
			return "", bridgeError(BridgeProviderInvalidResponse)
		}
		for p.index < len(p.source) && p.source[p.index] >= '0' && p.source[p.index] <= '9' {
			p.index++
		}
	}
	if p.index < len(p.source) && p.source[p.index] == '.' {
		p.index++
		fractionStart := p.index
		for p.index < len(p.source) && p.source[p.index] >= '0' && p.source[p.index] <= '9' {
			p.index++
		}
		if p.index == fractionStart {
			return "", bridgeError(BridgeProviderInvalidResponse)
		}
	}
	if p.index < len(p.source) && (p.source[p.index] == 'e' || p.source[p.index] == 'E') {
		p.index++
		if p.index < len(p.source) && (p.source[p.index] == '+' || p.source[p.index] == '-') {
			p.index++
		}
		exponentStart := p.index
		for p.index < len(p.source) && p.source[p.index] >= '0' && p.source[p.index] <= '9' {
			p.index++
		}
		if p.index == exponentStart {
			return "", bridgeError(BridgeProviderInvalidResponse)
		}
	}
	return p.source[start:p.index], nil
}

func (p *bridgeJSONParser) skipWhitespace() {
	for p.index < len(p.source) {
		switch p.source[p.index] {
		case ' ', '\n', '\r', '\t':
			p.index++
		default:
			return
		}
	}
}

func bridgeObjectValue(node *bridgeJSONNode, key string) (any, bool) {
	if node == nil || node.objectEntries == nil {
		return nil, false
	}
	child, ok := node.objectEntries[key]
	if !ok {
		return nil, false
	}
	return child.value, true
}

func bridgeObjectNode(node *bridgeJSONNode, key string) (*bridgeJSONNode, bool) {
	if node == nil || node.objectEntries == nil {
		return nil, false
	}
	child, ok := node.objectEntries[key]
	return child, ok
}
