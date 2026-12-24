package erpc

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

type restTransport struct {
	token                hidden[string]
	endpoint             hidden[*url.URL]
	headers              hidden[http.Header]
	timeout              time.Duration
	client               *http.Client
	unavailableNamespace string
}

func newRESTTransport(token string, endpoint *url.URL, config resolvedConfig) *restTransport {
	return &restTransport{token: hide(token), endpoint: hide(cloneURL(endpoint)), headers: hide(config.headers.Clone()), timeout: config.timeout, client: config.httpClient}
}

func newUnavailableRESTTransport(namespace string, config resolvedConfig) *restTransport {
	return &restTransport{
		timeout: config.timeout,
		client:  config.httpClient, unavailableNamespace: namespace,
	}
}

func (t *restTransport) getJSON(ctx context.Context, path string, query url.Values, result any) error {
	if t.unavailableNamespace != "" {
		return notConfiguredError(t.unavailableNamespace)
	}
	u := endpointPath(t.endpoint.get(), path)
	u.RawQuery = query.Encode()
	requestContext, cancel := context.WithTimeout(ctx, t.timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(requestContext, http.MethodGet, u.String(), nil)
	if err != nil {
		return sdkError(ErrorConfig, "unable to create REST request")
	}
	request.Header = t.headers.get().Clone()
	setHeader(request.Header, "Authorization", "Bearer "+t.token.get())
	setHeader(request.Header, "Accept", "application/json")
	response, err := t.client.Do(request)
	if err != nil {
		if requestContext.Err() != nil {
			return requestContext.Err()
		}
		return unsentRequestError(request, err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return httpError(requestContext, response, hostedRedactionVariants(t.token.get(), t.headers.get(), t.endpoint.get()), false)
	}
	return decodeResponse(requestContext, response.Body, result)
}

func (t *restTransport) String() string {
	return fmt.Sprintf("RESTTransport{Endpoint:%q}", c1OriginRoot(t.endpoint.get()))
}

func (t *restTransport) GoString() string { return t.String() }
