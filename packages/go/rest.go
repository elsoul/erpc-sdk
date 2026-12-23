package erpc

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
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
	response, err := t.get(ctx, path, query, "application/json")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if err := json.NewDecoder(io.LimitReader(response.Body, 16<<20)).Decode(result); err != nil {
		return sdkError(ErrorInvalidResponse, "ERPC returned malformed JSON")
	}
	return nil
}

func (t *restTransport) get(ctx context.Context, path string, query url.Values, accept string) (*http.Response, error) {
	if t.unavailableNamespace != "" {
		return nil, notConfiguredError(t.unavailableNamespace)
	}
	u := endpointPath(t.endpoint.get(), path)
	u.RawQuery = query.Encode()
	requestContext, cancel := context.WithTimeout(ctx, t.timeout)
	request, err := http.NewRequestWithContext(requestContext, http.MethodGet, u.String(), nil)
	if err != nil {
		cancel()
		return nil, sdkError(ErrorConfig, "unable to create REST request")
	}
	request.Header = t.headers.get().Clone()
	request.Header.Set("Authorization", "Bearer "+t.token.get())
	request.Header.Set("Accept", accept)
	response, err := t.client.Do(request)
	if err != nil {
		contextErr := requestContext.Err()
		cancel()
		if contextErr != nil {
			return nil, contextErr
		}
		return nil, unsentRequestError(request, err)
	}
	response.Body = &cancelReadCloser{ReadCloser: response.Body, cancel: cancel}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		defer response.Body.Close()
		return nil, httpError(requestContext, response, hostedRedactionVariants(t.token.get(), t.headers.get(), t.endpoint.get()))
	}
	return response, nil
}

type cancelReadCloser struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelReadCloser) Close() error {
	c.cancel()
	return c.ReadCloser.Close()
}

func (t *restTransport) String() string {
	return fmt.Sprintf("RESTTransport{Endpoint:%q}", c1OriginRoot(t.endpoint.get()))
}

func (t *restTransport) GoString() string { return t.String() }
