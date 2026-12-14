// SWQoS Premium quick start.
//
// Connects with the identity in ERPC_SWQOS_IDENTITY (a Solana keypair JSON
// array, the QUIC credential, never a transaction signer) and prints each
// region's handshake time and server identity.
//
//	go run ./examples/swqos_quickstart frankfurt amsterdam
//	go run ./examples/swqos_quickstart --nearest 2
//	go run ./examples/swqos_quickstart london --endpoint "$ERPC_SWQOS_ENDPOINT"
//
// -h or --help prints these options and exits.
//
// To send one transaction you already signed, pass it as base64 with
// --transaction <base64> or SWQOS_SIGNED_TRANSACTION. The example sends it
// once, waits until whoever answered the connection acknowledges the bytes,
// and, when ERPC_API_KEY is set, reads whether it landed.
package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"

	erpc "github.com/elsoul/erpc-sdk/packages/go"
	"github.com/elsoul/erpc-sdk/packages/go/swqos"
)

const usage = `Usage: swqos_quickstart [region ...] [--nearest N] [--endpoint ADDR] [--transaction BASE64]

Connects with the identity in ERPC_SWQOS_IDENTITY (a Solana keypair JSON array)
and prints each region's handshake time and server identity.

  region           one of %s;
                   repeat it to connect to several
  --nearest N      keep the N regions with the shortest handshake (2 when
                   no region is named)
  --endpoint ADDR  connect the one named region to this address instead of
                   the bundled one (the address your dashboard shows for it)
  --transaction B  a signed transaction as base64, also read from
                   SWQOS_SIGNED_TRANSACTION; it is sent once and acknowledged,
                   and its landing is read when ERPC_API_KEY is set
  -h, --help       print this help and exit
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, arguments []string, stdout io.Writer) error {
	var regions []swqos.Region
	nearest := 0
	endpoint := ""
	transaction := os.Getenv("SWQOS_SIGNED_TRANSACTION")
	for len(arguments) > 0 {
		argument := arguments[0]
		arguments = arguments[1:]
		switch argument {
		case "-h", "--help":
			names := make([]string, 0, len(swqos.AllRegions()))
			for _, region := range swqos.AllRegions() {
				names = append(names, string(region))
			}
			_, err := fmt.Fprintf(stdout, usage, strings.Join(names, ", "))
			return err
		case "--nearest", "--endpoint", "--transaction":
			if len(arguments) == 0 {
				return fmt.Errorf("%s needs a value", argument)
			}
			value := arguments[0]
			arguments = arguments[1:]
			switch argument {
			case "--nearest":
				count, err := strconv.Atoi(value)
				if err != nil || count < 1 {
					return errors.New("--nearest needs a count of 1 or more")
				}
				nearest = count
			case "--endpoint":
				if endpoint != "" {
					return errors.New("supply only one subscription endpoint")
				}
				endpoint = value
			default:
				transaction = value
			}
		default:
			index := slices.IndexFunc(swqos.AllRegions(), func(region swqos.Region) bool { return string(region) == argument })
			if index < 0 {
				return fmt.Errorf("unknown region %s", argument)
			}
			regions = append(regions, swqos.AllRegions()[index])
		}
	}

	config := swqos.Config{IdentityEnv: "ERPC_SWQOS_IDENTITY", Regions: regions, Nearest: nearest}
	if endpoint != "" {
		if len(regions) != 1 {
			return errors.New("--endpoint needs exactly one subscribed region")
		}
		if nearest != 0 {
			return errors.New("--endpoint and --nearest cannot be used together")
		}
		address, err := net.ResolveUDPAddr("udp", endpoint)
		if err != nil {
			return fmt.Errorf("subscription endpoint has no address: %w", err)
		}
		config.Endpoints = map[swqos.Region]netip.AddrPort{regions[0]: address.AddrPort()}
	}
	if len(regions) == 0 && nearest == 0 {
		config.Nearest = 2
	}
	client, err := swqos.Connect(ctx, config)
	if err != nil {
		return err
	}
	defer client.Close()

	fmt.Fprintln(stdout, "identity", client.Identity())
	for _, connection := range client.Connections() {
		server := connection.ServerIdentity
		if server == "" {
			server = "-"
		}
		fmt.Fprintf(stdout, "%-10s %-22s handshake %7.1f ms  server %s\n",
			connection.Region, connection.Address, float64(connection.Handshake.Microseconds())/1e3, server)
	}
	for _, warning := range client.Warnings() {
		fmt.Fprintf(stdout, "warning: %s %s: %s\n", warning.Kind, warning.Region, warning.Reason)
	}
	if transaction == "" {
		return nil
	}

	bytes, err := base64.RawStdEncoding.DecodeString(strings.TrimRight(strings.TrimSpace(transaction), "="))
	if err != nil {
		return errors.New("the transaction is not valid base64")
	}
	receipt, err := client.Send(ctx, bytes)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "sent %s to %s (%d bytes)\n", receipt.Signature(), receipt.Region(), receipt.Size())
	if err := receipt.Acknowledged(ctx); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "whoever answered the connection acknowledged every byte")
	if apiKey := os.Getenv("ERPC_API_KEY"); apiKey != "" {
		rpcClient, err := erpc.NewClient(erpc.Config{APIKey: apiKey})
		if err != nil {
			return err
		}
		defer rpcClient.Close()
		landing, err := swqos.Confirm(ctx, rpcClient.Solana, receipt, swqos.ConfirmOptions{})
		if err != nil {
			return err
		}
		fmt.Fprintf(stdout, "landing: %s", landing.Kind)
		switch landing.Kind {
		case swqos.LandingLanded, swqos.LandingFailed:
			fmt.Fprintf(stdout, " in slot %d at %s", landing.Slot, landing.Commitment)
			if landing.Kind == swqos.LandingFailed {
				fmt.Fprintf(stdout, ", error %s", landing.Error)
			}
		case swqos.LandingTimedOut:
			if landing.SeenInSlot != nil {
				fmt.Fprintf(stdout, " (seen in slot %d)", *landing.SeenInSlot)
			}
		}
		fmt.Fprintln(stdout)
	}
	return nil
}
