package erpc

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"strconv"
)

// serviceCall describes how the arguments of one typed method become its
// request parameters. Arguments are checked before anything is sent.
type serviceCall struct {
	fixed      map[string]any
	parameters []serviceParameter
}

type serviceParameter struct{ name, kind string }

type serviceField struct {
	name  string
	value any
}

func (call serviceCall) requestNamed(ctx context.Context, namespace *RPCNamespace, method string, arguments []any) (any, error) {
	params, err := call.object(arguments)
	if err != nil {
		return nil, err
	}
	return requestExact(ctx, namespace, method, params)
}

func (call serviceCall) requestPositional(ctx context.Context, namespace *RPCNamespace, method string, arguments []any) (any, error) {
	fields, err := call.fields(arguments)
	if err != nil {
		return nil, err
	}
	params := make([]any, len(fields))
	for i, field := range fields {
		params[i] = field.value
	}
	return requestExact(ctx, namespace, method, params)
}

func (call serviceCall) postTo(ctx context.Context, transport *tronHTTPTransport, path string, arguments []any) (any, error) {
	if len(call.parameters) == 1 && call.parameters[0].kind == "body" {
		return transport.post(ctx, path, arguments[0])
	}
	body, err := call.object(arguments)
	if err != nil {
		return nil, err
	}
	return transport.post(ctx, path, body)
}

func (call serviceCall) object(arguments []any) (map[string]any, error) {
	fields, err := call.fields(arguments)
	if err != nil {
		return nil, err
	}
	object := make(map[string]any, len(call.fixed)+len(fields))
	for name, value := range call.fixed {
		object[name] = value
	}
	for _, field := range fields {
		object[field.name] = field.value
	}
	return object, nil
}

// fields returns what each argument adds to the request. An omitted or nil
// argument adds nothing, except where a NEAR node expects an explicit null.
func (call serviceCall) fields(arguments []any) ([]serviceField, error) {
	if len(arguments) > len(call.parameters) {
		return nil, sdkError(ErrorConfig, "too many RPC parameters")
	}
	var fields []serviceField
	for i, parameter := range call.parameters {
		var argument any
		if i < len(arguments) {
			argument = arguments[i]
		}
		added, err := parameter.fields(argument)
		if err != nil {
			return nil, err
		}
		fields = append(fields, added...)
	}
	return fields, nil
}

func (parameter serviceParameter) fields(argument any) ([]serviceField, error) {
	if argument == nil {
		switch parameter.kind {
		case "near-block-id":
			return []serviceField{{parameter.name, nil}}, nil
		case "near-epoch":
			return []serviceField{{"latest", nil}}, nil
		}
		return nil, nil
	}
	ok := false
	switch parameter.kind {
	case "string":
		_, ok = argument.(string)
	case "boolean":
		_, ok = argument.(bool)
	case "string-list":
		var values []string
		if values, ok = argument.([]string); ok {
			argument = listOrEmpty(values)
		}
	case "integer":
		argument, ok = unsignedInteger(argument)
	default:
		return nearFields(parameter, argument)
	}
	if !ok {
		return nil, sdkError(ErrorConfig, parameter.name+" is invalid")
	}
	return []serviceField{{parameter.name, argument}}, nil
}

// unsignedInteger accepts any Go integer type and json.Number within uint64.
func unsignedInteger(value any) (uint64, bool) {
	if number, ok := value.(json.Number); ok {
		parsed, err := strconv.ParseUint(number.String(), 10, 64)
		return parsed, err == nil
	}
	integer := reflect.ValueOf(value)
	switch {
	case integer.CanUint():
		return integer.Uint(), true
	case integer.CanInt() && integer.Int() >= 0:
		return uint64(integer.Int()), true
	}
	return 0, false
}

// jsonObject encodes a request body and refuses anything but a JSON object.
func jsonObject(value any) ([]byte, error) {
	payload, err := json.Marshal(value)
	if err != nil {
		return nil, sdkError(ErrorConfig, "request body could not be serialized")
	}
	if !bytes.HasPrefix(payload, []byte("{")) {
		return nil, sdkError(ErrorConfig, "request body must be one JSON object")
	}
	return payload, nil
}
