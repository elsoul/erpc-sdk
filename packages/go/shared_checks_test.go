package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"math/big"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"testing/iotest"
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
	for value, want := range map[string]bool{
		"0x0": true, "0x1": true, "0xfF": true, "0x" + strings.Repeat("f", 64): true, "0x1" + strings.Repeat("0", 64): false,
		"0x": false, "0x00": false, "0x01": false, "0xg": false, "0X1": false, "1": false, "": false,
	} {
		if _, err := parseSwapHexQuantity(json.RawMessage(strconv.Quote(value)), SwapQuoteStateStale); (err == nil) != want {
			t.Errorf("parseSwapHexQuantity(%q): %v", value, err)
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

func TestAnOpaqueIDAndAMonthAreASCII(t *testing.T) {
	for value, want := range map[string]bool{
		"pool-0001": true, "A": true, "z": true, "7": true, "Za9.b_c:d-e": true,
		"": false, "-a": false, ".a": false, "_a": false, ":a": false,
		"a b": false, "a/b": false, "a\n": false, "a@": false, "a[": false, "a`": false, "a{": false, "\u00e9": false, "a\u0131": false, "a\xff": false,
	} {
		if got := isOpaqueID(value); got != want {
			t.Errorf("isOpaqueID(%q) = %v", value, got)
		}
	}
	for value, want := range map[string]bool{
		"2026-01": true, "2026-12": true, "0000-10": true,
		"2026-00": false, "2026-13": false, "2026-1": false, "2026-001": false, "26-01": false, "02026-01": false,
		"2026/01": false, "2026-01-01": false, " 2026-01": false, "2026-01\n": false, "+026-01": false, "": false,
	} {
		if got := isYearMonth(value); got != want {
			t.Errorf("isYearMonth(%q) = %v", value, got)
		}
	}
}

func TestAMonthIsCheckedInTheRequestAndInTheAnswer(t *testing.T) {
	client, err := NewClient(Config{APIKey: "key", HTTPClient: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		month := request.URL.Query().Get("yearMonth")
		if month == "2026-12" {
			month = "2026-13"
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"success":true,"message":{"yearMonth":"` + month + `"}}`))}, nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	for month, want := range map[string]ErrorKind{"2026-11": "", "2026-12": ErrorInvalidResponse, "2026-13": ErrorConfig} {
		var got ErrorKind
		var failure *Error
		if _, err := client.Usage.GetMonthlyAPIKeyUsage(context.Background(), month); errors.As(err, &failure) {
			got = failure.Kind
		}
		if got != want {
			t.Errorf("%s: error kind %q, want %q", month, got, want)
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
	cloned["X-Key"][0] = "two"
	cloned.Add("X-Other", "three")
	cloneHeaders(nil).Set("X-Key", "two")
	if len(original) != 1 || original.Get("X-Key") != "one" {
		t.Errorf("a change of the copy reached the original: %v", original)
	}
	spellings := http.Header{
		"x-only": {"1", "2"}, "X-BOTH": {"0"}, "X-Both": {"3"}, "x-both": {"0"}, "x-SOME": {"0"}, "x-some": {"4"},
		"X-None": nil, "x-none": {"5"}, "X-Blank": {""}, "x-blank": {"6"}, "X-LAST": {"7"}, "x-last": nil, "Cookie": nil,
		"User-Agent": nil, "accept-encoding": {"identity"},
	}
	want := http.Header{
		"x-only": {"1", "2"}, "X-Both": {"3"}, "x-some": {"4"}, "x-none": {"5"}, "x-blank": {"6"}, "X-LAST": {"7"}, "Cookie": nil,
		"User-Agent": nil, "accept-encoding": {"identity"}, // net/http gives these two a meaning.
	}
	for range 100 { // A map has no order.
		if got := cloneHeaders(spellings); !reflect.DeepEqual(got, want) {
			t.Fatalf("headers = %v, want %v", got, want)
		}
	}
}

func TestReadBodyStopsAtTheLimitAndWithTheContext(t *testing.T) {
	text := strings.Repeat("0123456789abc", 3077)
	for size, want := range map[int]error{0: nil, 511: nil, 512: nil, 513: nil, 40_000: nil, 40_001: errBodyLimit} {
		whole := func() io.Reader { return strings.NewReader(text[:size]) }
		for name, answer := range map[string]struct {
			reader io.Reader
			length int64
		}{
			"no length":       {whole(), -1},
			"its length":      {whole(), int64(size)},
			"a larger length": {whole(), math.MaxInt64},
			"byte by byte":    {iotest.OneByteReader(whole()), 1},
		} {
			response := &http.Response{Body: io.NopCloser(answer.reader), ContentLength: answer.length}
			body, err := readBody(context.Background(), response, 40_000)
			if err != want || err == nil && string(body) != text[:size] {
				t.Errorf("%d bytes, %s, with the limit 40000: read %d, %v", size, name, len(body), err)
			}
		}
	}
	if _, err := readBody(context.Background(), &http.Response{Body: io.NopCloser(miscountingReader{})}, 40_000); err != errBodyLimit {
		t.Errorf("a reader that counts more bytes than it was asked for: %v", err)
	}
	expiring, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
	defer cancel()
	for name, ctx := range map[string]context.Context{"while a read waits": expiring, "between two reads": &endingContext{Context: context.Background()}} {
		body := &goLocalStreamBody{ctx: context.Background(), chunks: [][]byte{[]byte("{")}, waitAfter: ctx == expiring, closed: make(chan struct{})}
		if _, err := readBody(ctx, &http.Response{Body: body}, 40_000); err != ctx.Err() {
			t.Errorf("a context that ends %s: %v", name, err)
		}
		select {
		case <-body.closed:
		default:
			t.Errorf("a context that ends %s: the body is still open", name)
		}
	}
}

func TestAnAnnouncedLengthTakesAtMostOneMegabyteBeforeItArrives(t *testing.T) {
	long := strings.Repeat("0123456789abcdef", 3<<16)
	for _, answer := range []struct {
		body   string
		length int64
		limit  int64
		most   int
	}{
		{"ab", 1 << 40, 4 << 20, 1<<20 + 1<<14},
		{long, int64(len(long)), 4 << 20, len(long) + 1<<14},
		{long, 1 << 40, 4 << 20, 4<<20 + 1<<14}, // No more than the limit.
		{long, math.MaxInt64, math.MaxInt64, 64<<20 + 1<<14},
		{"ab", 2, 4 << 20, 64},
	} {
		var output bytes.Buffer
		response := &http.Response{Body: io.NopCloser(strings.NewReader(answer.body)), ContentLength: answer.length}
		if err := fillBuffer(context.Background(), &output, response, answer.limit); err != nil || output.String() != answer.body || output.Cap() > answer.most {
			t.Errorf("%d bytes announced as %d: read %d into a buffer of %d, %v", len(answer.body), answer.length, output.Len(), output.Cap(), err)
		}
	}
}

type miscountingReader struct{}

func (miscountingReader) Read(space []byte) (int, error) { return len(space) + 1, nil }

// endingContext ends after its first check, and does not wake up a waiting select.
type endingContext struct {
	context.Context
	checked bool
}

func (ctx *endingContext) Err() error {
	if ctx.checked {
		return context.Canceled
	}
	ctx.checked = true
	return nil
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
