package swqos

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"
)

type checkVectors struct {
	Vectors []struct {
		Name     string                    `json:"name"`
		Hex      string                    `json:"hex"`
		Expected map[string]map[string]any `json:"expected"`
	} `json:"vectors"`
}

// actualCheckResult renders a check result in the shape of the shared
// vectors' expected field.
func actualCheckResult(transaction []byte) map[string]map[string]any {
	checked, err := CheckTransaction(transaction)
	if err == nil {
		return map[string]map[string]any{"ok": {
			"format":           checked.WireFormat().String(),
			"size":             checked.Size(),
			"signatureCount":   checked.SignatureCount(),
			"firstSignature":   checked.Signature(),
			"recentBlockhash":  checked.RecentBlockhash(),
			"usesDurableNonce": checked.UsesDurableNonce(),
		}}
	}
	var checkError *CheckError
	if !errors.As(err, &checkError) {
		return map[string]map[string]any{"error": {"kind": "not a *CheckError: " + err.Error()}}
	}
	fields := map[string]any{"kind": checkError.Kind.String()}
	if checkError.Format != 0 {
		fields["format"] = checkError.Format.String()
	}
	switch checkError.Kind {
	case CheckTrailingBytes:
		fields["extra"] = checkError.Extra
	case CheckTooLarge:
		fields["size"], fields["limit"] = checkError.Size, checkError.Limit
	case CheckSignatureCountMismatch:
		fields["required"], fields["present"] = checkError.Required, checkError.Present
	case CheckEmptySignature:
		fields["index"] = checkError.Index
	case CheckUnsupportedFormat:
		fields["firstByte"] = int(checkError.FirstByte)
	}
	return map[string]map[string]any{"error": fields}
}

func TestPreSendCheckMatchesEverySharedVector(t *testing.T) {
	raw, err := os.ReadFile("../../../registry/swqos-check-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors checkVectors
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Vectors) < 29 {
		t.Fatalf("read %d vectors, want at least 29", len(vectors.Vectors))
	}
	for _, vector := range vectors.Vectors {
		t.Run(vector.Name, func(t *testing.T) {
			transaction, err := hex.DecodeString(vector.Hex)
			if err != nil {
				t.Fatal(err)
			}
			actual := actualCheckResult(transaction)
			for side, fields := range vector.Expected {
				got, ok := actual[side]
				if !ok {
					t.Fatalf("expected %v, got %v", vector.Expected, actual)
				}
				for key, want := range fields {
					// JSON numbers decode as float64; compare as the value the
					// check returns.
					if number, isNumber := want.(float64); isNumber {
						want = int(number)
					}
					if !reflect.DeepEqual(got[key], want) {
						t.Errorf("%s = %v, want %v (result %v)", key, got[key], want, actual)
					}
				}
			}
		})
	}
}
