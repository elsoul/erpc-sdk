package erpc

// The bridge files contain the deliberately standalone Mayan Swift v2 bridge
// adapter.  It does not use the ERPC Client, its credentials, or any of its
// transports.  The adapter only returns provider-supplied unsigned data and
// indexed status; it never signs, submits, broadcasts, approves, or polls.
// This file holds its client, and the bridge_*.go files beside it do the work.

import (
	"context"
	"fmt"
	"time"
)

// MayanSwiftV2BridgeClient is an explicit opt-in provider adapter.  It is
// independent of Client and owns no caller HTTP resources.
type MayanSwiftV2BridgeClient struct {
	config hidden[normalizedBridgeConfig]
	clock  func() int64
}

// NewMayanSwiftV2BridgeClient validates configuration without doing I/O.
func NewMayanSwiftV2BridgeClient(config MayanSwiftV2BridgeConfig) (*MayanSwiftV2BridgeClient, error) {
	normalized, err := normalizeBridgeConfig(config)
	if err != nil {
		return nil, err
	}
	return &MayanSwiftV2BridgeClient{config: hide(normalized), clock: func() int64 { return time.Now().Unix() }}, nil
}

// String shows the origins of the two endpoints.
func (c *MayanSwiftV2BridgeClient) String() string {
	if c == nil {
		return "MayanSwiftV2BridgeClient{}"
	}
	return fmt.Sprintf("MayanSwiftV2BridgeClient{BuilderEndpoint:%q ExplorerEndpoint:%q}", c1OriginRoot(c.config.get().builderEndpoint), c1OriginRoot(c.config.get().explorerEndpoint))
}

// GoString returns the text of String.
func (c *MayanSwiftV2BridgeClient) GoString() string { return c.String() }

// BuilderEndpoint returns the configured endpoint without credentials.
func (c *MayanSwiftV2BridgeClient) BuilderEndpoint() string {
	if c == nil || c.config.get().builderEndpoint == nil {
		return ""
	}
	return c.config.get().builderEndpoint.String()
}

// ExplorerEndpoint returns the configured endpoint without credentials.
func (c *MayanSwiftV2BridgeClient) ExplorerEndpoint() string {
	if c == nil || c.config.get().explorerEndpoint == nil {
		return ""
	}
	return c.config.get().explorerEndpoint.String()
}

// Close is idempotent.  The client never closes an externally owned HTTP
// client or its transport.
func (c *MayanSwiftV2BridgeClient) Close() error { return nil }

// PrepareSourceSwap creates a local source-swap plan without calling Mayan's
// hosted transaction builder.
func (c *MayanSwiftV2BridgeClient) PrepareSourceSwap(ctx context.Context, context MayanSwiftV2LocalContext) (MayanSwiftV2SourceSwapPlan, error) {
	return localPrepareSourceSwap(ctx, c.localRuntime(), context)
}

// BuildLocalUnsigned constructs an unsigned source-chain transaction using
// only the configured source RPC and the supplied local source-swap plan.
func (c *MayanSwiftV2BridgeClient) BuildLocalUnsigned(ctx context.Context, request MayanSwiftV2LocalBuildRequest) (MayanSwiftV2LocalBuild, error) {
	return localBuildLocalUnsigned(ctx, request, c.localRuntime())
}

// isReady tells whether NewMayanSwiftV2BridgeClient made the client.
func (c *MayanSwiftV2BridgeClient) isReady() bool { return c != nil && c.clock != nil }

func (c *MayanSwiftV2BridgeClient) localRuntime() *mayanSwiftV2LocalRuntime {
	if !c.isReady() {
		return nil
	}
	return &mayanSwiftV2LocalRuntime{client: c, clock: c.clock}
}
