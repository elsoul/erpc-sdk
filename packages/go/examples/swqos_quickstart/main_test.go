package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestHelpPrintsTheUsageAndSucceeds(t *testing.T) {
	for _, flag := range []string{"-h", "--help"} {
		var out bytes.Buffer
		if err := run(t.Context(), []string{flag}, &out); err != nil {
			t.Fatalf("%s returned %v, want nil so the example exits 0", flag, err)
		}
		if !strings.Contains(out.String(), "--nearest") {
			t.Errorf("%s printed %q, want the usage naming --nearest", flag, out.String())
		}
	}
}
