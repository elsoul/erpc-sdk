package erpc

// The names of the read methods whose result has a Go type.

// c1MethodFacts holds the name that a node knows a method by, for each Go name.
type c1MethodFacts struct {
	methods map[string]string
}

// The names are the ones of the generated RPC network contract. The contract is
// 90 KB of JSON, so a program does not read it: a test compares it with these
// names and with the default endpoints.
var (
	bitcoinReadFacts = c1MethodFacts{methods: map[string]string{
		"EstimateSmartFee":  "estimatesmartfee",
		"GetBestBlockHash":  "getbestblockhash",
		"GetBlock":          "getblock",
		"GetBlockCount":     "getblockcount",
		"GetBlockHash":      "getblockhash",
		"GetBlockHeader":    "getblockheader",
		"GetBlockchainInfo": "getblockchaininfo",
		"GetMempoolInfo":    "getmempoolinfo",
		"GetNetworkInfo":    "getnetworkinfo",
		"GetRawMempool":     "getrawmempool",
		"GetRawTransaction": "getrawtransaction",
		"GetTxOut":          "gettxout",
	}}
	nearReadFacts = c1MethodFacts{methods: map[string]string{
		"Block":       "block",
		"Status":      "status",
		"ViewAccount": "query",
	}}
	suiReadFacts = c1MethodFacts{methods: map[string]string{
		"GetBalance":     "/sui.rpc.v2.StateService/GetBalance",
		"GetObject":      "/sui.rpc.v2.LedgerService/GetObject",
		"GetServiceInfo": "/sui.rpc.v2.LedgerService/GetServiceInfo",
	}}
)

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
