package erpc

import (
	"testing"
	"time"
)

// The record of the public API does not show what a zero field of the bridge
// config stands for.
func TestABridgeConfigWithoutValuesUsesTheDocumentedOnes(t *testing.T) {
	config, err := normalizeBridgeConfig(MayanSwiftV2BridgeConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if config.timeout != 30*time.Second || config.quoteValidity != 60 {
		t.Errorf("timeout = %v, quote validity = %v, want 30s and 60", config.timeout, config.quoteValidity)
	}
}
