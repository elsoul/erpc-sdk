package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"math/big"
	"net/http"
	"strings"
	"testing"
	"time"
)

// These tests hold the edges of the checks that more than one part of the SDK
// uses. Each part has its own tests for what it does with them.

func TestADecimalHasOneSpelling(t *testing.T) {
	over := new(big.Int).Add(uint256Max, big.NewInt(1)).String()
	for _, entry := range []struct {
		value                              string
		integer, uint64, positive, uint256 bool
	}{
		{"0", true, true, false, false},
		{"1", true, true, true, true},
		{"10", true, true, true, true},
		{"18446744073709551615", true, true, true, true},
		{"18446744073709551616", true, false, false, true},
		{uint256Max.String(), true, false, false, true},
		{over, true, false, false, false},
		{"", false, false, false, false},
		{"00", false, false, false, false},
		{"01", false, false, false, false},
		{"1a", false, false, false, false},
		{"1.0", false, false, false, false},
		{"+1", false, false, false, false},
		{"-1", false, false, false, false},
		{" 1", false, false, false, false},
	} {
		_, uint64Err := parseCanonicalUint64(entry.value, BridgeInvalidArgument)
		_, positiveErr := parsePositiveUint64(entry.value, BridgeInvalidArgument)
		_, uint256Err := parsePositiveUint256(entry.value, errors.New("invalid"))
		got := [4]bool{isDecimalInteger(entry.value), uint64Err == nil, positiveErr == nil, uint256Err == nil}
		if want := [4]bool{entry.integer, entry.uint64, entry.positive, entry.uint256}; got != want {
			t.Errorf("%q: integer, uint64, positive uint64, positive uint256 = %v, want %v", entry.value, got, want)
		}
	}
}

func TestAZeroFromAProviderIsANumberOrDigits(t *testing.T) {
	for _, entry := range []struct {
		value               any
		zero, zeroOrHexZero bool
	}{
		{json.Number("0"), true, true},
		{json.Number("0.0"), true, true},
		{"0", true, true},
		{"0x0", false, true},
		{"0X00", false, true},
		{"0x", false, false},
		{"0x01", false, false},
		{"00", false, false},
		{"", false, false},
		{json.Number("0.1"), false, false},
		{json.Number("1"), false, false},
		{false, false, false},
		{nil, false, false},
	} {
		if got := bridgeIsZeroNumber(entry.value); got != entry.zero {
			t.Errorf("bridgeIsZeroNumber(%#v) = %v", entry.value, got)
		}
		if got := isNumericZero(entry.value); got != entry.zeroOrHexZero {
			t.Errorf("isNumericZero(%#v) = %v", entry.value, got)
		}
	}
}

func TestSlippageIsAWholeNumberOfBasisPoints(t *testing.T) {
	for value, want := range map[any]int64{0: 0, 9999: 9999, 50.0: 50, json.Number("5e1"): 50, 10000: -1, -1: -1, 0.5: -1, math.Inf(1): -1, "50": -1} {
		got, err := normalizeExecutionSlippage(value)
		if want < 0 && err == nil || want >= 0 && (err != nil || got != uint64(want)) {
			t.Errorf("slippage %#v = %d, %v", value, got, err)
		}
	}
	if _, err := normalizeExecutionSlippage(math.NaN()); err == nil {
		t.Error("slippage NaN was accepted")
	}
}

func TestHexadecimalHasItsExactSize(t *testing.T) {
	address := strings.Repeat("a1", 20)
	for value, want := range map[string]bool{
		"0x" + address:                  true,
		"0x" + strings.ToUpper(address): true,
		"0X" + address:                  false,
		address:                         false,
		address + "00":                  false,
		"0x" + address[1:]:              false,
		"0x" + address + "a":            false,
		"0x" + address[1:] + "g":        false,
		"0x":                            false,
		"":                              false,
	} {
		if got := isHexSized(value, 40); got != want {
			t.Errorf("isHexSized(%q) = %v", value, got)
		}
	}
	invalid := errors.New("invalid")
	for raw, want := range map[string]string{
		`"0x"`: "0x", `"0xAbC0"`: "0xabc0",
		`"0xabc"`: "", `"0Xabc0"`: "", `"abc0"`: "", `"0xabcg"`: "", `42`: "", `null`: "",
	} {
		if got, err := parseSwapHexBytes(json.RawMessage(raw), 0, invalid); got != want || (err == nil) != (want != "") {
			t.Errorf("parseSwapHexBytes(%s) = %q, %v", raw, got, err)
		}
	}
	zeros := strings.Repeat("0", 24)
	for word, want := range map[string]string{
		zeros + address:           "0x" + address,
		"1" + zeros[1:] + address: "",
		zeros + address + "00":    "",
		zeros[2:] + address:       "",
	} {
		if got, err := parseSwapAddressWord(json.RawMessage(`"0x`+word+`"`), invalid); got != want || (err == nil) != (want != "") {
			t.Errorf("parseSwapAddressWord(%s) = %q, %v", word, got, err)
		}
	}
	for value, want := range map[string]bool{"ff": true, "0100": false} {
		word := json.RawMessage(`"0x` + strings.Repeat("0", 64-len(value)) + value + `"`)
		if _, err := parseSwapWords(word, invalid, big.NewInt(255)); (err == nil) != want {
			t.Errorf("a word of %s with the maximum 255: %v", value, err)
		}
	}
}

func TestEncodedBytesHaveOneSpelling(t *testing.T) {
	for _, entry := range []struct {
		value   string
		maximum int
		want    string
		ok      bool
	}{
		{"", 0, "", true},
		{"YWJj", 3, "abc", true},
		{"YWI=", 2, "ab", true},
		{"YWJj", 2, "", false},   // more than the maximum
		{"YWJ=", 2, "", false},   // bits after the last byte
		{"YWI", 2, "", false},    // no padding
		{"YW\nI=", 3, "", false}, // a line break
	} {
		if got, err := localBase64Decode(entry.value, entry.maximum); string(got) != entry.want || (err == nil) != entry.ok {
			t.Errorf("localBase64Decode(%q, %d) = %q, %v", entry.value, entry.maximum, got, err)
		}
	}
	for value, want := range map[string]string{"0x00": "\x00", "0xAb": "\xab", "ab": "", "0x": "", "": "", "0xabc": "", "0xag": ""} {
		if got, err := localCanonicalHexBytes(value); string(got) != want || (err == nil) != (want != "") {
			t.Errorf("localCanonicalHexBytes(%q) = %q, %v", value, got, err)
		}
	}
}

func TestAnAbsoluteURLHasASchemeAndAHostOnly(t *testing.T) {
	for value, want := range map[string]bool{
		"https://node.example":            true,
		"HTTP://node.example:8545/v1?k=v": true,
		"https://[::1]:8545":              true,
		"https://node.example/a@b":        true,
		"ws://node.example":               false,
		"node.example":                    false,
		"https://":                        false,
		"https:///path":                   false,
		"https://:8545":                   false,
		"https://user@node.example":       false,
		"https://@node.example":           false,
		"https://node.example#part":       false,
		"https://node.example/%zz":        false,
	} {
		if _, ok := parseAbsoluteURL(value, []string{"http", "https"}); ok != want {
			t.Errorf("parseAbsoluteURL(%q) = %v", value, ok)
		}
	}
}

func TestHeaderChecksAndCopies(t *testing.T) {
	for value, want := range map[string]bool{"a b": false, "a\tb": false, "é": false, "": false, "a\nb": true, "a\x7fb": true, "\x00": true} {
		if got := hasControlCharacter(value); got != want {
			t.Errorf("hasControlCharacter(%q) = %v", value, got)
		}
	}
	for value, want := range map[string]bool{"X-Api-Key": true, "a.b_c~1": true, "": false, "a b": false, "a:b": false, "é": false} {
		if got := c1ValidHeaderToken(value); got != want {
			t.Errorf("c1ValidHeaderToken(%q) = %v", value, got)
		}
	}
	original := http.Header{"X-Key": {"one"}}
	cloned := cloneHeaders(original)
	cloned.Set("X-Key", "two")
	cloned.Add("X-Other", "three")
	cloneHeaders(nil).Set("X-Key", "two")
	if len(original) != 1 || original.Get("X-Key") != "one" {
		t.Errorf("a change of the copy reached the original: %v", original)
	}
}

func TestReadBodyStopsAtTheLimitAndWithTheContext(t *testing.T) {
	for size, want := range map[int]error{0: nil, 40_000: nil, 40_001: errBodyLimit} {
		body, err := readBody(context.Background(), io.NopCloser(strings.NewReader(strings.Repeat("x", size))), 40_000)
		if err != want || err == nil && len(body) != size {
			t.Errorf("%d bytes with the limit 40000: read %d, %v", size, len(body), err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
	defer cancel()
	waiting := &goLocalStreamBody{ctx: context.Background(), chunks: [][]byte{[]byte("{")}, waitAfter: true, closed: make(chan struct{})}
	if _, err := readBody(ctx, waiting, 40_000); err != context.DeadlineExceeded {
		t.Errorf("a read that waits when the context ends: %v", err)
	}
	select {
	case <-waiting.closed:
	default:
		t.Error("the body was not closed")
	}
}

func TestNamedReadsOutsideTheContractAreNotSent(t *testing.T) {
	client, err := NewClient(Config{APIKey: "key", HTTPClient: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		t.Errorf("sent %s", request.URL)
		return nil, errors.New("not reached")
	})}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	var sdkErr *Error
	if _, err := client.Bitcoin.RPC.transport.requestBitcoin(context.Background(), "stop", nil); !errors.As(err, &sdkErr) || sdkErr.Kind != ErrorConfig {
		t.Errorf("error = %v", err)
	}
}

func TestAnOptionalNEARNumberIsMissingOrNull(t *testing.T) {
	for raw, want := range map[string]string{`{}`: "none", `{"n":null}`: "none", `{"n":0}`: "0", `{"n":7}`: "7", `{"n":"7"}`: "refused", `{"n":7.0}`: "refused", `{"n":-7}`: "refused"} {
		decoded, err := decodeC1JSON([]byte(raw))
		if err != nil {
			t.Fatal(err)
		}
		got := "none"
		if value, err := nearOptionalUint64(decoded.(map[string]any), "n"); err != nil {
			got = "refused"
		} else if value != nil {
			got = new(big.Int).SetUint64(*value).String()
		}
		if got != want {
			t.Errorf("%s = %s, want %s", raw, got, want)
		}
	}
}
