package erpc

import (
	"context"
	"reflect"

	"github.com/elsoul/erpc-sdk/packages/go/suirpcv2"
)

// The methods below send one suirpcv2 message and return the whole response.
// A gRPC status other than 0 is an [Error] of kind [ErrorRPC] with the status
// number as its code.

func requestSuiMessage[Response, Request any](ctx context.Context, client *SuiGRPCWebClient, methodPath string, request *Request) (*Response, error) {
	message := reflect.ValueOf(request)
	payload, err := encodeSuiMessage(message, message.Type().Elem().Name(), 0)
	if err != nil {
		return nil, err
	}
	frame, err := frameSuiRequest(payload)
	if err != nil {
		return nil, err
	}
	payload, err = client.transport.post(ctx, methodPath, frame, true)
	if err != nil {
		return nil, err
	}
	response := new(Response)
	messages := suiMaxMessages
	if err := decodeSuiMessage(payload, reflect.ValueOf(response).Elem(), 0, &messages); err != nil {
		return nil, err
	}
	return response, nil
}

// GetCheckpoint calls /sui.rpc.v2.LedgerService/GetCheckpoint.
func (client *SuiGRPCWebClient) GetCheckpoint(ctx context.Context, request *suirpcv2.GetCheckpointRequest) (*suirpcv2.GetCheckpointResponse, error) {
	return requestSuiMessage[suirpcv2.GetCheckpointResponse](ctx, client, "/sui.rpc.v2.LedgerService/GetCheckpoint", request)
}

// GetEpoch calls /sui.rpc.v2.LedgerService/GetEpoch.
func (client *SuiGRPCWebClient) GetEpoch(ctx context.Context, request *suirpcv2.GetEpochRequest) (*suirpcv2.GetEpochResponse, error) {
	return requestSuiMessage[suirpcv2.GetEpochResponse](ctx, client, "/sui.rpc.v2.LedgerService/GetEpoch", request)
}

// GetObjectWithReadMask calls /sui.rpc.v2.LedgerService/GetObject.
// It returns every field the read mask asks for; GetObject returns a summary.
func (client *SuiGRPCWebClient) GetObjectWithReadMask(ctx context.Context, request *suirpcv2.GetObjectRequest) (*suirpcv2.GetObjectResponse, error) {
	return requestSuiMessage[suirpcv2.GetObjectResponse](ctx, client, "/sui.rpc.v2.LedgerService/GetObject", request)
}

// GetTransaction calls /sui.rpc.v2.LedgerService/GetTransaction.
func (client *SuiGRPCWebClient) GetTransaction(ctx context.Context, request *suirpcv2.GetTransactionRequest) (*suirpcv2.GetTransactionResponse, error) {
	return requestSuiMessage[suirpcv2.GetTransactionResponse](ctx, client, "/sui.rpc.v2.LedgerService/GetTransaction", request)
}

// GetDatatype calls /sui.rpc.v2.MovePackageService/GetDatatype.
func (client *SuiGRPCWebClient) GetDatatype(ctx context.Context, request *suirpcv2.GetDatatypeRequest) (*suirpcv2.GetDatatypeResponse, error) {
	return requestSuiMessage[suirpcv2.GetDatatypeResponse](ctx, client, "/sui.rpc.v2.MovePackageService/GetDatatype", request)
}

// GetFunction calls /sui.rpc.v2.MovePackageService/GetFunction.
func (client *SuiGRPCWebClient) GetFunction(ctx context.Context, request *suirpcv2.GetFunctionRequest) (*suirpcv2.GetFunctionResponse, error) {
	return requestSuiMessage[suirpcv2.GetFunctionResponse](ctx, client, "/sui.rpc.v2.MovePackageService/GetFunction", request)
}

// GetPackage calls /sui.rpc.v2.MovePackageService/GetPackage.
func (client *SuiGRPCWebClient) GetPackage(ctx context.Context, request *suirpcv2.GetPackageRequest) (*suirpcv2.GetPackageResponse, error) {
	return requestSuiMessage[suirpcv2.GetPackageResponse](ctx, client, "/sui.rpc.v2.MovePackageService/GetPackage", request)
}

// ListPackageVersions calls /sui.rpc.v2.MovePackageService/ListPackageVersions.
func (client *SuiGRPCWebClient) ListPackageVersions(ctx context.Context, request *suirpcv2.ListPackageVersionsRequest) (*suirpcv2.ListPackageVersionsResponse, error) {
	return requestSuiMessage[suirpcv2.ListPackageVersionsResponse](ctx, client, "/sui.rpc.v2.MovePackageService/ListPackageVersions", request)
}

// LookupName calls /sui.rpc.v2.NameService/LookupName.
func (client *SuiGRPCWebClient) LookupName(ctx context.Context, request *suirpcv2.LookupNameRequest) (*suirpcv2.LookupNameResponse, error) {
	return requestSuiMessage[suirpcv2.LookupNameResponse](ctx, client, "/sui.rpc.v2.NameService/LookupName", request)
}

// ReverseLookupName calls /sui.rpc.v2.NameService/ReverseLookupName.
func (client *SuiGRPCWebClient) ReverseLookupName(ctx context.Context, request *suirpcv2.ReverseLookupNameRequest) (*suirpcv2.ReverseLookupNameResponse, error) {
	return requestSuiMessage[suirpcv2.ReverseLookupNameResponse](ctx, client, "/sui.rpc.v2.NameService/ReverseLookupName", request)
}

// VerifySignature calls /sui.rpc.v2.SignatureVerificationService/VerifySignature.
func (client *SuiGRPCWebClient) VerifySignature(ctx context.Context, request *suirpcv2.VerifySignatureRequest) (*suirpcv2.VerifySignatureResponse, error) {
	return requestSuiMessage[suirpcv2.VerifySignatureResponse](ctx, client, "/sui.rpc.v2.SignatureVerificationService/VerifySignature", request)
}

// GetCoinInfo calls /sui.rpc.v2.StateService/GetCoinInfo.
func (client *SuiGRPCWebClient) GetCoinInfo(ctx context.Context, request *suirpcv2.GetCoinInfoRequest) (*suirpcv2.GetCoinInfoResponse, error) {
	return requestSuiMessage[suirpcv2.GetCoinInfoResponse](ctx, client, "/sui.rpc.v2.StateService/GetCoinInfo", request)
}

// ListBalances calls /sui.rpc.v2.StateService/ListBalances.
func (client *SuiGRPCWebClient) ListBalances(ctx context.Context, request *suirpcv2.ListBalancesRequest) (*suirpcv2.ListBalancesResponse, error) {
	return requestSuiMessage[suirpcv2.ListBalancesResponse](ctx, client, "/sui.rpc.v2.StateService/ListBalances", request)
}

// ListDynamicFields calls /sui.rpc.v2.StateService/ListDynamicFields.
func (client *SuiGRPCWebClient) ListDynamicFields(ctx context.Context, request *suirpcv2.ListDynamicFieldsRequest) (*suirpcv2.ListDynamicFieldsResponse, error) {
	return requestSuiMessage[suirpcv2.ListDynamicFieldsResponse](ctx, client, "/sui.rpc.v2.StateService/ListDynamicFields", request)
}

// ListOwnedObjects calls /sui.rpc.v2.StateService/ListOwnedObjects.
func (client *SuiGRPCWebClient) ListOwnedObjects(ctx context.Context, request *suirpcv2.ListOwnedObjectsRequest) (*suirpcv2.ListOwnedObjectsResponse, error) {
	return requestSuiMessage[suirpcv2.ListOwnedObjectsResponse](ctx, client, "/sui.rpc.v2.StateService/ListOwnedObjects", request)
}

// ExecuteTransaction calls /sui.rpc.v2.TransactionExecutionService/ExecuteTransaction.
// It is sent exactly once; the SDK never retries it.
func (client *SuiGRPCWebClient) ExecuteTransaction(ctx context.Context, request *suirpcv2.ExecuteTransactionRequest) (*suirpcv2.ExecuteTransactionResponse, error) {
	return requestSuiMessage[suirpcv2.ExecuteTransactionResponse](ctx, client, "/sui.rpc.v2.TransactionExecutionService/ExecuteTransaction", request)
}

// SimulateTransaction calls /sui.rpc.v2.TransactionExecutionService/SimulateTransaction.
func (client *SuiGRPCWebClient) SimulateTransaction(ctx context.Context, request *suirpcv2.SimulateTransactionRequest) (*suirpcv2.SimulateTransactionResponse, error) {
	return requestSuiMessage[suirpcv2.SimulateTransactionResponse](ctx, client, "/sui.rpc.v2.TransactionExecutionService/SimulateTransaction", request)
}
