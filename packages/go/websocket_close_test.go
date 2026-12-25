package erpc

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestTheErrorSaysWhyTheServerHasClosedTheConnection(t *testing.T) {
	reason := "Tokens used up:\n add some at https://erpc.example/?key=" + failureTestKey
	for _, test := range []struct {
		name  string
		frame []byte
		text  string
		code  int
	}{
		{"a reason", websocket.FormatCloseMessage(1008, reason), " with code 1008: Tokens used up: add some at https://erpc.example/?key=[REDACTED]", 1008},
		{"the words of a time limit", websocket.FormatCloseMessage(1011, "x"+timedOut), " with code 1011: x" + timedOut, 1011},
		{"no reason", websocket.FormatCloseMessage(1013, ""), " with code 1013", 1013},
		{"no code", []byte{}, "", 0},
		{"no frame", nil, "", 0},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			connection, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer connection.Close()
			var request struct {
				ID     uint64
				Method string
			}
			for connection.ReadJSON(&request) == nil {
				switch {
				case request.Method == "slotSubscribe":
					_ = connection.WriteJSON(map[string]any{"id": request.ID, "result": 7})
				case test.frame == nil:
					return
				default:
					_ = connection.WriteControl(websocket.CloseMessage, test.frame, time.Now().Add(10*time.Second))
				}
			}
		}))
		client, err := NewClient(Config{APIKey: failureTestKey, Endpoint: server.URL})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		subscription, err := client.Solana.Subscriptions.SlotSubscribe(ctx)
		if err != nil {
			t.Fatal(err)
		}
		call := client.Solana.Subscriptions.Raw(ctx, "close", nil, nil)
		end := subscription.Next(ctx, nil)
		for want, err := range map[string]error{"connection closed": call, "notification stream closed": end} {
			failure := failureOf(t, err)
			if failure.Error() != "erpc: ERPC WebSocket "+want+test.text || failure.Kind != ErrorTransport || failure.CloseCode != test.code ||
				failure.Reason != "" || errors.Is(err, io.EOF) || errors.Is(err, context.DeadlineExceeded) {
				t.Errorf("%s: error = %q, %#v", test.name, failure, failure)
			}
		}
		cancel()
		_ = client.Close()
		server.Close()
	}
}

func TestTheAnswerToCloseDoesNotSayWhyTheConnectionHasEnded(t *testing.T) {
	client, err := NewClient(Config{APIKey: failureTestKey})
	if err != nil {
		t.Fatal(err)
	}
	conn, reply := &websocket.Conn{}, make(chan wsResult, 1)
	transport := client.Solana.Subscriptions.transport
	transport.conn, transport.closed, transport.pending = conn, conn, map[uint64]wsPending{1: {reply: reply}}
	transport.connectionClosed(conn, &websocket.CloseError{Code: websocket.CloseNormalClosure})
	if failure := failureOf(t, (<-reply).err); failure.Message != closedMessage || failure.CloseCode != 0 {
		t.Errorf("error = %#v", failure)
	}
}
