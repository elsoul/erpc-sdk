package erpc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// goBridgeCheckBase holds documents that pass as they are: what the caller
// gives, and what the servers answer.
type goBridgeCheckBase struct {
	BaseID  string
	Method  string
	Answers []string
	Texts   map[string]string
}

// goBridgeCheckCase changes the documents of a base.
type goBridgeCheckCase struct {
	CaseID   string
	Base     string
	Replace  []goBridgeCheckChange
	Status   int
	Untyped  bool
	Expected string
	Reason   string
	Requests int
}

type goBridgeCheckChange struct {
	Text, From, To string
	Times          int
}

func (c goBridgeCheckCase) texts(t *testing.T, base goBridgeCheckBase) map[string]string {
	t.Helper()
	texts := maps.Clone(base.Texts)
	for _, change := range c.Replace {
		if strings.Count(texts[change.Text], change.From) != 1 {
			t.Fatalf("%s does not have the text to replace once", change.Text)
		}
		to := strings.Repeat(change.To, max(change.Times, 1))
		texts[change.Text] = strings.Replace(texts[change.Text], change.From, to, 1)
	}
	return texts
}

// goBridgeCheckRead reads a document into what a caller of the package fills in.
func goBridgeCheckRead[T any](t *testing.T, text string) T {
	t.Helper()
	var value T
	if err := json.Unmarshal([]byte(text), &value); err != nil {
		t.Fatal(err)
	}
	return value
}

// goBridgeCheckAnswer is what the client says to a case, and after how many requests.
type goBridgeCheckAnswer struct {
	answer, reason string
	requests       int
}

func (c goBridgeCheckCase) run(t *testing.T, base goBridgeCheckBase, now int64) goBridgeCheckAnswer {
	t.Helper()
	texts, requests := c.texts(t, base), 0
	config := goBridgeCheckRead[MayanSwiftV2BridgeConfig](t, texts["config"])
	config.HTTPClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		requests++
		if requests > len(base.Answers) {
			return nil, errors.New("one request too many")
		}
		response, err := goBridgeAnswer(io.NopCloser(strings.NewReader(texts[base.Answers[requests-1]])))
		if c.Status != 0 && requests == c.Requests {
			response.StatusCode = c.Status
		}
		return response, err
	})}
	client, err := NewMayanSwiftV2BridgeClient(config)
	if err == nil {
		client.clock = func() int64 { return now }
		err = goBridgeCheckCall(t, client, base.Method, texts["request"], texts["signedQuote"])
	}
	if err == nil {
		return goBridgeCheckAnswer{answer: "success", requests: requests}
	}
	var refused *BridgeError
	if !errors.As(err, &refused) {
		return goBridgeCheckAnswer{answer: err.Error(), requests: requests}
	}
	return goBridgeCheckAnswer{string(refused.Code), refused.Reason, requests}
}

func goBridgeCheckCall(t *testing.T, client *MayanSwiftV2BridgeClient, method, text, signedQuote string) (err error) {
	t.Helper()
	switch method {
	case "quote":
		_, err = client.QuoteExactInput(context.Background(), goBridgeCheckRead[MayanSwiftV2QuoteRequest](t, text))
	case "build":
		request := goBridgeCheckRead[MayanSwiftV2BuildRequest](t, text)
		request.Quote.RawSignedQuoteJSON = signedQuote
		_, err = client.BuildUnsigned(context.Background(), request)
	case "status":
		_, err = client.GetStatus(context.Background(), goBridgeCheckRead[MayanSwiftV2StatusRequest](t, text))
	case "prepareSourceSwap":
		request := goBridgeCheckRead[MayanSwiftV2LocalContext](t, text)
		request.Quote.RawSignedQuoteJSON = signedQuote
		_, err = client.PrepareSourceSwap(context.Background(), request)
	case "buildLocalUnsigned":
		request := goBridgeCheckRead[MayanSwiftV2LocalBuildRequest](t, text)
		request.Quote.RawSignedQuoteJSON = signedQuote
		_, err = client.BuildLocalUnsigned(context.Background(), request)
	default:
		t.Fatalf("no method %s", method)
	}
	return err
}

func TestEveryBridgeCheckCaseGetsTheSharedAnswer(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(filepath.Dir(goBridgeFixturePath()), "mayan-swift-v2-check-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	fixture := goBridgeCheckRead[struct {
		NowSeconds int64
		Bases      []goBridgeCheckBase
		Cases      []goBridgeCheckCase
	}](t, string(data))
	bases := map[string]goBridgeCheckBase{}
	for _, base := range fixture.Bases {
		bases[base.BaseID] = base
	}
	for _, entry := range fixture.Cases {
		// The types of this package cannot hold such a value.
		if entry.Untyped {
			continue
		}
		t.Run(entry.CaseID, func(t *testing.T) {
			want := goBridgeCheckAnswer{entry.Expected, entry.Reason, entry.Requests}
			if got := entry.run(t, bases[entry.Base], fixture.NowSeconds); got != want {
				t.Errorf("got %+v, want %+v", got, want)
			}
		})
	}
}
