package erpc

import "sync"

// lazy holds a value that is built when it is first read. A package variable of
// this type does no work when a program starts, and a program that never reads it
// does not contain the code and the text that it is built from.
type lazy[T any] struct {
	once  sync.Once
	value T
}

func (l *lazy[T]) get(build func() T) T {
	l.once.Do(func() { l.value = build() })
	return l.value
}
