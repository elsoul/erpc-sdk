package swqos

// Errors, one type per stage: configuration (*ConfigError), check
// (*CheckError), connect (*ConnectError), send (*SendError) and landing read
// (*ConfirmError). Separate them with errors.As. Every one names the next
// thing to do (NextStep), and none carries the identity's secret key, or the
// file path or variable name an identity was read from.
// Each type has its own errors_*.go file. This file holds what they share.

import (
	"fmt"
	"strings"
)

// peerTextMaxChars is the most characters of entry-supplied text an error
// carries.
const peerTextMaxChars = 256

// peerText returns entry-supplied text as an error carries it: every
// character outside printable ASCII (U+0020 to U+007E) escaped, cut to at
// most 256 characters (then "...").
func peerText(text string) string {
	var out strings.Builder
	count := 0
	for _, character := range text {
		printable := character >= ' ' && character <= '~'
		piece := string(character)
		if !printable {
			piece = escapeCharacter(character)
		}
		if count+len(piece) > peerTextMaxChars {
			out.WriteString("...")
			break
		}
		out.WriteString(piece)
		count += len(piece)
	}
	return out.String()
}

// escapeCharacter escapes one character the way Rust's char::escape_default
// does: \t, \r, \n, or \u{hex}.
func escapeCharacter(character rune) string {
	switch character {
	case '\t':
		return `\t`
	case '\r':
		return `\r`
	case '\n':
		return `\n`
	}
	return fmt.Sprintf(`\u{%x}`, character)
}

// withNextStep renders an error message followed by its next step.
func withNextStep(message, nextStep string) string {
	return message + ". " + nextStep
}
