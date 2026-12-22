package erpc

import (
	"fmt"
	"io"
)

// hidden holds a value that carries a credential. The fmt package prints
// unexported fields without calling their String method, so a client that is
// itself a field of the caller's struct would print them. Of a func, every verb
// prints the address only.
type hidden[T any] func() T

func hide[T any](value T) hidden[T] { return func() T { return value } }

// get returns the held value, or the zero value when none was set.
func (h hidden[T]) get() T {
	if h == nil {
		var zero T
		return zero
	}
	return h()
}

// formatText writes the printed form of a configuration for every fmt verb.
// Without a Format method, a verb such as %d prints the fields instead.
func formatText(state fmt.State, verb rune, text string) {
	switch verb {
	case 's', 'q', 'x', 'X':
		_, _ = fmt.Fprintf(state, fmt.FormatString(state, verb), text)
	default:
		_, _ = io.WriteString(state, text)
	}
}
