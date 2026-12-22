package erpc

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
