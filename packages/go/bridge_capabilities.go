package erpc

// The bridge routes the SDK supports, and the checks against the bridge catalog.

import (
	"encoding/json"
	"reflect"
	"strings"
)

type bridgeDirection struct {
	asset                      string
	capabilityID               string
	sourceChainID              string
	destinationChainID         string
	sourceTokenDeployment      string
	destinationTokenDeployment string
	sourceTokenAddress         string
	destinationTokenAddress    string
	sourceTokenStandard        string
	destinationTokenStandard   string
	sourceTokenName            string
	destinationTokenName       string
	sourceName                 string
	destinationName            string
	sourceProviderChainID      int
	destinationProviderChainID int
	sourceWormholeChainID      int
	destinationWormholeChainID int
	sourceTokenMint            string
	destinationTokenMint       string
	sourceUSDCDeployment       string
	sourceUSDCAddress          string
	sourceUSDCStandard         string
	swiftContract              string
	forwarderFunctionSelector  string
	dependencies               []string
	sourceSwapRequired         bool
}

type bridgeCapabilityRecord struct {
	BridgeCapabilityID           string   `json:"bridgeCapabilityId"`
	ProviderID                   string   `json:"providerId"`
	CapabilityKind               string   `json:"capabilityKind"`
	SourceChainID                string   `json:"sourceChainId"`
	DestinationChainID           string   `json:"destinationChainId"`
	SourceTokenDeploymentID      string   `json:"sourceTokenDeploymentId"`
	DestinationTokenDeploymentID string   `json:"destinationTokenDeploymentId"`
	SourceTokenAddress           string   `json:"sourceTokenAddress"`
	DestinationTokenAddress      string   `json:"destinationTokenAddress"`
	SourceTokenStandard          string   `json:"sourceTokenStandard"`
	DestinationTokenStandard     string   `json:"destinationTokenStandard"`
	SourceTokenDecimals          int      `json:"sourceTokenDecimals"`
	DestinationTokenDecimals     int      `json:"destinationTokenDecimals"`
	SourceProviderChainName      string   `json:"sourceProviderChainName"`
	DestinationProviderChainName string   `json:"destinationProviderChainName"`
	SourceProviderChainID        int      `json:"sourceProviderChainId"`
	DestinationProviderChainID   int      `json:"destinationProviderChainId"`
	SourceWormholeChainID        int      `json:"sourceWormholeChainId"`
	DestinationWormholeChainID   int      `json:"destinationWormholeChainId"`
	SourceUsdcDeploymentID       string   `json:"sourceUsdcDeploymentId"`
	SourceUsdcAddress            string   `json:"sourceUsdcAddress"`
	SourceUsdcStandard           string   `json:"sourceUsdcStandard"`
	SourceUsdcDecimals           int      `json:"sourceUsdcDecimals"`
	SwiftContract                string   `json:"swiftContract"`
	ForwarderAddress             *string  `json:"forwarderAddress"`
	ForwarderFunctionSelector    *string  `json:"forwarderFunctionSelector"`
	JupiterProgramAddress        *string  `json:"jupiterProgramAddress"`
	BuilderEndpoint              string   `json:"builderEndpoint"`
	ExplorerEndpoint             string   `json:"explorerEndpoint"`
	Dependencies                 []string `json:"dependencies"`
	Status                       string   `json:"status"`
}

// bridgeDirectionFacts resolves the complete four-field route tuple.  A
// chain-only lookup is intentionally unavailable: Ethereum<->Solana has both
// EURC and USDC capabilities and must never select one arbitrarily.
func bridgeDirectionFacts(source, destination, sourceTokenDeployment, destinationTokenDeployment string) (bridgeDirection, error) {
	if source == bridgeEthereumChainID && destination == bridgeSolanaChainID {
		isEURC := sourceTokenDeployment == bridgeEthereumEURCDeployment && destinationTokenDeployment == bridgeSolanaEURCDeployment
		isUSDC := sourceTokenDeployment == bridgeEthereumUSDCDeployment && destinationTokenDeployment == bridgeSolanaUSDCDeployment
		if !isEURC && !isUSDC {
			return bridgeDirection{}, bridgeError(BridgeUnsupportedRoute)
		}
		asset := "eurc"
		capabilityID := "bridge-mayan-swift-v2-eurc-eth-sol"
		sourceAddress, destinationAddress := bridgeEthereumEURCAddress, bridgeSolanaEURCAddress
		sourceName, destinationName := "EuroC", "EuroC"
		sourceMint, destinationMint := "", bridgeSolanaEURCAddress
		selector := bridgeEthereumEURCForwarderSel
		dependencies := bridgeBaseDependencies
		sourceSwapRequired := true
		if isUSDC {
			asset = "usdc"
			capabilityID = "bridge-mayan-swift-v2-usdc-eth-sol"
			sourceAddress, destinationAddress = bridgeEthereumUSDCAddress, bridgeSolanaUSDCAddress
			sourceName, destinationName = "USD Coin", "USD Coin"
			sourceMint, destinationMint = bridgeMayanUSDCMint, bridgeSolanaUSDCAddress
			selector = bridgeEthereumUSDCForwarderSel
			dependencies = bridgeDirectUSDCDependencies
			sourceSwapRequired = false
		}
		return bridgeDirection{
			asset: asset, capabilityID: capabilityID, sourceChainID: source, destinationChainID: destination,
			sourceTokenDeployment: sourceTokenDeployment, destinationTokenDeployment: destinationTokenDeployment,
			sourceTokenAddress: sourceAddress, destinationTokenAddress: destinationAddress,
			sourceTokenStandard: "erc20", destinationTokenStandard: "spl-token",
			sourceName: bridgeEthereumName, destinationName: bridgeSolanaName,
			sourceTokenName: sourceName, destinationTokenName: destinationName,
			sourceProviderChainID: 1, destinationProviderChainID: 0,
			sourceWormholeChainID: 2, destinationWormholeChainID: 1,
			sourceTokenMint: sourceMint, destinationTokenMint: destinationMint,
			sourceUSDCDeployment: bridgeEthereumUSDCDeployment, sourceUSDCAddress: bridgeEthereumUSDCAddress,
			sourceUSDCStandard: "erc20", swiftContract: bridgeEthereumSwiftContract,
			forwarderFunctionSelector: selector, dependencies: append([]string(nil), dependencies...),
			sourceSwapRequired: sourceSwapRequired,
		}, nil
	}
	if source == bridgeSolanaChainID && destination == bridgeEthereumChainID {
		isEURC := sourceTokenDeployment == bridgeSolanaEURCDeployment && destinationTokenDeployment == bridgeEthereumEURCDeployment
		isUSDC := sourceTokenDeployment == bridgeSolanaUSDCDeployment && destinationTokenDeployment == bridgeEthereumUSDCDeployment
		if !isEURC && !isUSDC {
			return bridgeDirection{}, bridgeError(BridgeUnsupportedRoute)
		}
		asset := "eurc"
		capabilityID := "bridge-mayan-swift-v2-eurc-sol-eth"
		sourceAddress, destinationAddress := bridgeSolanaEURCAddress, bridgeEthereumEURCAddress
		sourceName, destinationName := "EuroC", "EuroC"
		sourceMint, destinationMint := bridgeSolanaEURCAddress, ""
		dependencies := append(append([]string(nil), bridgeBaseDependencies...), "jupiter-v6-source-swap")
		sourceSwapRequired := true
		if isUSDC {
			asset = "usdc"
			capabilityID = "bridge-mayan-swift-v2-usdc-sol-eth"
			sourceAddress, destinationAddress = bridgeSolanaUSDCAddress, bridgeEthereumUSDCAddress
			sourceName, destinationName = "USD Coin", "USD Coin"
			sourceMint, destinationMint = bridgeSolanaUSDCAddress, bridgeMayanUSDCMint
			dependencies = append([]string(nil), bridgeDirectUSDCDependencies...)
			sourceSwapRequired = false
		}
		return bridgeDirection{
			asset: asset, capabilityID: capabilityID, sourceChainID: source, destinationChainID: destination,
			sourceTokenDeployment: sourceTokenDeployment, destinationTokenDeployment: destinationTokenDeployment,
			sourceTokenAddress: sourceAddress, destinationTokenAddress: destinationAddress,
			sourceTokenStandard: "spl-token", destinationTokenStandard: "erc20",
			sourceName: bridgeSolanaName, destinationName: bridgeEthereumName,
			sourceTokenName: sourceName, destinationTokenName: destinationName,
			sourceProviderChainID: 0, destinationProviderChainID: 1,
			sourceWormholeChainID: 1, destinationWormholeChainID: 2,
			sourceTokenMint: sourceMint, destinationTokenMint: destinationMint,
			sourceUSDCDeployment: bridgeSolanaUSDCDeployment, sourceUSDCAddress: bridgeSolanaUSDCAddress,
			sourceUSDCStandard: "spl-token", swiftContract: bridgeSolanaSwiftProgram,
			forwarderFunctionSelector: "", dependencies: dependencies,
			sourceSwapRequired: sourceSwapRequired,
		}, nil
	}
	return bridgeDirection{}, bridgeError(BridgeUnsupportedRoute)
}

func bridgeOptionalString(value string) *string {
	copy := value
	return &copy
}

func expectedBridgeCapability(f bridgeDirection) bridgeCapabilityRecord {
	dependencies := append([]string(nil), f.dependencies...)
	var forwarder, selector, jupiter *string
	if f.sourceChainID == bridgeEthereumChainID {
		forwarder, selector = bridgeOptionalString(bridgeEthereumForwarder), bridgeOptionalString(f.forwarderFunctionSelector)
	} else if f.asset == "eurc" {
		jupiter = bridgeOptionalString(bridgeSolanaJupiterV6)
	}
	return bridgeCapabilityRecord{
		BridgeCapabilityID: f.capabilityID, ProviderID: "mayan-swift-v2", CapabilityKind: "external-provider-dynamic",
		SourceChainID: f.sourceChainID, DestinationChainID: f.destinationChainID,
		SourceTokenDeploymentID: f.sourceTokenDeployment, DestinationTokenDeploymentID: f.destinationTokenDeployment,
		SourceTokenAddress: f.sourceTokenAddress, DestinationTokenAddress: f.destinationTokenAddress,
		SourceTokenStandard: f.sourceTokenStandard, DestinationTokenStandard: f.destinationTokenStandard,
		SourceTokenDecimals: 6, DestinationTokenDecimals: 6,
		SourceProviderChainName: f.sourceName, DestinationProviderChainName: f.destinationName,
		SourceProviderChainID: f.sourceProviderChainID, DestinationProviderChainID: f.destinationProviderChainID,
		SourceWormholeChainID: f.sourceWormholeChainID, DestinationWormholeChainID: f.destinationWormholeChainID,
		SourceUsdcDeploymentID: f.sourceUSDCDeployment, SourceUsdcAddress: f.sourceUSDCAddress,
		SourceUsdcStandard: f.sourceUSDCStandard, SourceUsdcDecimals: 6,
		SwiftContract: f.swiftContract, ForwarderAddress: forwarder,
		ForwarderFunctionSelector: selector, JupiterProgramAddress: jupiter,
		BuilderEndpoint: bridgeDefaultBuilderEndpoint, ExplorerEndpoint: bridgeDefaultExplorerEndpoint,
		Dependencies: dependencies, Status: "active",
	}
}

var bridgeCapabilities lazy[[]bridgeCapabilityRecord]

// readBridgeCapabilities reads the bridge catalog for bridgeCapabilities, which
// every call shares, so nothing may change its records.
func readBridgeCapabilities() []bridgeCapabilityRecord {
	var records []bridgeCapabilityRecord
	if err := json.Unmarshal([]byte(bridgeCapabilitiesJSON), &records); err != nil {
		return nil
	}
	return records
}

func bridgeCapabilityFor(f bridgeDirection) (bridgeCapabilityRecord, error) {
	for _, record := range bridgeCapabilities.get(readBridgeCapabilities) {
		if record.BridgeCapabilityID == f.capabilityID &&
			record.SourceChainID == f.sourceChainID && record.DestinationChainID == f.destinationChainID &&
			record.SourceTokenDeploymentID == f.sourceTokenDeployment && record.DestinationTokenDeploymentID == f.destinationTokenDeployment {
			return record, nil
		}
	}
	return bridgeCapabilityRecord{}, bridgeError(BridgeUnsupportedRoute)
}

func validateBridgeCapability(f bridgeDirection) error {
	capability, err := bridgeCapabilityFor(f)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(capability, expectedBridgeCapability(f)) {
		return bridgeError(BridgeUnsupportedRoute)
	}
	checkDeployment := func(id, chain, address, standard string) bool {
		deployment, ok := TokenDeploymentByID(id)
		if !ok || string(deployment.ChainID) != chain || deployment.Decimals != 6 || string(deployment.Standard) != standard || deployment.Status != TokenStatusActive || deployment.Address == nil {
			return false
		}
		if chain == bridgeEthereumChainID {
			return strings.EqualFold(*deployment.Address, address)
		}
		return *deployment.Address == address
	}
	if !checkDeployment(f.sourceTokenDeployment, f.sourceChainID, f.sourceTokenAddress, f.sourceTokenStandard) ||
		!checkDeployment(f.destinationTokenDeployment, f.destinationChainID, f.destinationTokenAddress, f.destinationTokenStandard) ||
		!checkDeployment(f.sourceUSDCDeployment, f.sourceChainID, f.sourceUSDCAddress, f.sourceUSDCStandard) {
		return bridgeError(BridgeUnsupportedRoute)
	}
	return nil
}
