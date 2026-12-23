package erpc

import (
	"encoding/json"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestTheMethodNamesAndDefaultEndpointsAreTheOnesOfTheContract(t *testing.T) {
	for methodSetID, facts := range map[string]c1MethodFacts{
		"bitcoin-read12": bitcoinReadFacts, "near-read3": nearReadFacts, "sui-unary3": suiReadFacts,
	} {
		if want, err := generatedC1Facts(methodSetID); err != nil || !reflect.DeepEqual(facts, want) {
			t.Errorf("%s = %v, want %v, %v", methodSetID, facts, want, err)
		}
	}
	client, err := NewClient(Config{APIKey: "key"})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	endpoints := map[string]string{
		"client-arbitrum-rpc": client.Arbitrum.RPC.Endpoint(), "client-arc-rpc": client.Arc.RPC.Endpoint(),
		"client-base-rpc": client.Base.RPC.Endpoint(), "client-bsc-rpc": client.Bsc.RPC.Endpoint(),
		"client-hyperliquid-rpc": client.Hyperliquid.RPC.Endpoint(), "client-kaia-rpc": client.Kaia.RPC.Endpoint(),
		"client-monad-rpc": client.Monad.RPC.Endpoint(), "client-near-rpc": client.Near.RPC.Endpoint(),
		"client-optimism-rpc": client.Optimism.RPC.Endpoint(), "client-polygon-rpc": client.Polygon.RPC.Endpoint(),
		"client-robinhood-rpc": client.Robinhood.RPC.Endpoint(), "client-soneium-rpc": client.Soneium.RPC.Endpoint(),
		"client-sui-grpc": client.Sui.GRPC.Endpoint(), "client-tron-rpc": client.Tron.RPC.Endpoint(),
	}
	contract, err := rpcNetworkContract()
	if err != nil {
		t.Fatal(err)
	}
	for _, known := range contract.ClientContracts {
		want, err := generatedC1PublicDefault(known.ClientContractID)
		if err != nil {
			continue
		}
		if got := strings.TrimSuffix(endpoints[known.ClientContractID], "/"); got != want {
			t.Errorf("%s = %q, want %q", known.ClientContractID, got, want)
		}
		delete(endpoints, known.ClientContractID)
	}
	if len(endpoints) != 0 {
		t.Errorf("the contract has no default for %v", endpoints)
	}
}

// What follows reads the generated contract, which only tests do.

type generatedC1MethodSet struct {
	MethodSetID  string                  `json:"methodSetId"`
	Capabilities []generatedC1Capability `json:"capabilities"`
}

type generatedC1Capability struct {
	PublicOperation string `json:"publicOperation"`
	WireOperation   string `json:"wireOperation"`
	PublicNames     struct {
		Go string `json:"go"`
	} `json:"publicNames"`
}

type generatedC1Contract struct {
	MethodSets      []generatedC1MethodSet      `json:"methodSets"`
	ClientContracts []generatedC1ClientContract `json:"clientContracts"`
}

var rpcNetworkContract = sync.OnceValues(func() (contract generatedC1Contract, err error) {
	err = json.Unmarshal([]byte(rpcNetworkContractJSON), &contract)
	return contract, err
})

type generatedC1ClientContract struct {
	ClientContractID string                    `json:"clientContractId"`
	MethodSetID      string                    `json:"methodSetId"`
	EndpointModes    []generatedC1EndpointMode `json:"endpointModes"`
}

type generatedC1EndpointMode struct {
	Mode          string  `json:"mode"`
	DefaultTarget *string `json:"defaultTarget"`
	PublicDefault *string `json:"publicDefault"`
}

func generatedC1Facts(methodSetID string) (c1MethodFacts, error) {
	contract, err := rpcNetworkContract()
	if err != nil {
		return c1MethodFacts{}, sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
	}
	for _, methodSet := range contract.MethodSets {
		if methodSet.MethodSetID != methodSetID {
			continue
		}
		methods := make(map[string]string, len(methodSet.Capabilities))
		for _, capability := range methodSet.Capabilities {
			publicName := capability.PublicNames.Go
			if publicName == "" {
				publicName = generatedGoName(capability.PublicOperation, capability.WireOperation)
			}
			if capability.WireOperation == "" || publicName == "" {
				return c1MethodFacts{}, sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
			}
			methods[publicName] = capability.WireOperation
		}
		if len(methods) == 0 {
			return c1MethodFacts{}, sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
		}
		return c1MethodFacts{methods: methods}, nil
	}
	return c1MethodFacts{}, sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
}

func generatedGoName(publicOperation, wireOperation string) string {
	if publicOperation == "view_account" || wireOperation == "query" {
		return "ViewAccount"
	}
	if publicOperation == "getServiceInfo" || publicOperation == "getObject" || publicOperation == "getBalance" {
		return strings.ToUpper(publicOperation[:1]) + publicOperation[1:]
	}
	if publicOperation == "status" || publicOperation == "block" {
		return strings.ToUpper(publicOperation[:1]) + publicOperation[1:]
	}
	return ""
}

func generatedC1PublicDefault(clientContractID string) (string, error) {
	contract, err := rpcNetworkContract()
	if err != nil {
		return "", sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
	}
	for _, client := range contract.ClientContracts {
		if client.ClientContractID != clientContractID {
			continue
		}
		for _, mode := range client.EndpointModes {
			if mode.Mode == "hosted" && mode.PublicDefault != nil && *mode.PublicDefault != "" {
				return *mode.PublicDefault, nil
			}
		}
		return "", sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
	}
	return "", sdkError(ErrorConfig, "generated RPC contract facts are unavailable")
}
