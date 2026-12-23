package erpc

// What the SDK reads from the generated RPC network contract: the names of the
// methods and the default endpoints.

import (
	"encoding/json"
	"strings"
	"sync"
)

// c1MethodFacts is supplied by the accepted generated contract projection.
// Keeping the source units parameterized lets codec and transport tests run
// without creating a second production method table.
type c1MethodFacts struct {
	methods map[string]string
}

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

// generatedC1Facts selects language-native method names from the accepted
// generated projection.  It intentionally does not maintain a second Go
// method table.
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

// wire returns the name that a node knows a method by.
func (facts c1MethodFacts) wire(chain, publicName string) (string, error) {
	method := facts.methods[publicName]
	if method == "" {
		return "", sdkError(ErrorConfig, chain+" method is absent from the accepted contract")
	}
	return method, nil
}

func (facts c1MethodFacts) containsWire(method string) bool {
	for _, candidate := range facts.methods {
		if candidate == method {
			return true
		}
	}
	return false
}
