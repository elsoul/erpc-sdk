package swqos

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
)

func TestAnUnregisteredIdentityIsClassifiedAsNotAllowlisted(t *testing.T) {
	// The entry closes the connection with this transport error before it
	// sends HANDSHAKE_DONE.
	rejection := &quic.TransportError{
		Remote:       true,
		ErrorCode:    0x128,
		ErrorMessage: "unexpected error: Pubkey is not present in whitelist",
	}
	// The library wraps what it returns; errors.As still reaches the close.
	got := classifyConnect(Amsterdam, "identity-public-key", time.Second, fmt.Errorf("dial: %w", rejection))
	if got.Kind != ConnectNotAllowlisted || got.Region != Amsterdam || got.Identity != "identity-public-key" {
		t.Fatalf("classified as %+v, want ConnectNotAllowlisted for amsterdam and the identity", got)
	}
	if !strings.Contains(got.Reason, "whitelist") {
		t.Errorf("reason %q lost the entry's text", got.Reason)
	}

	// The message reads the SDK's sentence, then the next step, then the
	// entry's own text last, so the entry's wording does not lead it.
	message := got.Error()
	sentence := strings.Index(message, "this public key is not registered")
	nextStep := strings.Index(message, got.NextStep())
	detail := strings.Index(message, "Detail from the entry: "+got.Reason)
	if sentence != len("region amsterdam rejected identity identity-public-key: ") || !(sentence < nextStep && nextStep < detail) {
		t.Errorf("message %q is not the sentence, the next step, then the entry's text", message)
	}
	if !strings.HasSuffix(message, got.Reason) {
		t.Errorf("message %q does not end with the entry's text", message)
	}

	// The same code with another reason is a plain rejection: the allowlist
	// is recognised by the reason, not by the code.
	other := classifyConnect(Amsterdam, "identity-public-key", time.Second,
		&quic.TransportError{Remote: true, ErrorCode: 0x128, ErrorMessage: "identity suspended"})
	if other.Kind != ConnectRejected || other.Code != 0x128 {
		t.Errorf("classified as %+v, want ConnectRejected with code 0x128", other)
	}
}

// hiddenText is a bidi mark, the line and paragraph separators, zero-width
// characters, a tag character, a soft hyphen, and a variation selector.
const hiddenText = "\u061c\u2028\u2029\u200b\u200c\u200d\u2060\ufeff\U000e0001\u00ad\ufe0f"

func TestAnyOtherRejectionKeepsItsCodeAndAnEscapedBoundedReason(t *testing.T) {
	reason := "identity suspended\n\x1b[2K\u202e" + hiddenText + strings.Repeat("x", 400)
	got := classifyConnect(Frankfurt, "identity-public-key", time.Second,
		&quic.TransportError{Remote: true, ErrorCode: 0x100 + 40, ErrorMessage: reason})
	if got.Kind != ConnectRejected || got.Region != Frankfurt || got.Code != 0x100+40 {
		t.Fatalf("classified as %+v, want ConnectRejected for frankfurt with TLS alert 40", got)
	}
	var escaped strings.Builder
	for _, character := range hiddenText {
		fmt.Fprintf(&escaped, `\u{%x}`, character)
	}
	if want := `identity suspended\n\u{1b}[2K\u{202e}` + escaped.String() + "xx"; !strings.Contains(got.Reason, want) {
		t.Errorf("reason %q does not contain the escaped text %q", got.Reason, want)
	}
	for _, character := range got.Reason {
		if character < ' ' || character > '~' {
			t.Fatalf("reason %q holds the unescaped character %U", got.Reason, character)
		}
	}
	if !strings.HasSuffix(got.Reason, "x...") || len(got.Reason) != 256+len("...") {
		t.Errorf("reason has %d characters and ends %q, want 259 ending in x...", len(got.Reason), got.Reason[len(got.Reason)-4:])
	}
}
