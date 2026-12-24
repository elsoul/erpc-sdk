package erpc

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// CloudConfig configures a CloudClient. Only AccessToken is required.
type CloudConfig struct {
	AccessToken string
	Endpoint    string
	Headers     http.Header
	Timeout     time.Duration
	HTTPClient  *http.Client
}

// String shows the configuration without the token, the header values, and the path of the
// endpoint.
func (config CloudConfig) String() string {
	token := ""
	if strings.TrimSpace(config.AccessToken) != "" {
		token = "[REDACTED]"
	}
	return fmt.Sprintf("CloudConfig{AccessToken:%q, Endpoint:%q, HeaderNames:%q, Timeout:%s}",
		token, publicOriginEndpoint(defaultString(config.Endpoint, DefaultUserEndpoint)), headerNames(config.Headers), config.Timeout)
}

// GoString returns the text of String.
func (config CloudConfig) GoString() string { return config.String() }

// Format writes the text of String for every fmt verb.
func (config CloudConfig) Format(state fmt.State, verb rune) {
	formatText(state, verb, config.String())
}

// CloudClient uses a scoped access token and never accepts refresh credentials.
// The server does not have the routes of Catalog, Credit, and Resources yet, so those calls
// fail.
type CloudClient struct {
	Catalog   *CloudCatalogClient
	Credit    *CloudCreditClient
	Resources *CloudResourcesClient
	Usage     *UsageClient
}

// NewCloudClient checks the configuration, and sends nothing.
func NewCloudClient(config CloudConfig) (*CloudClient, error) {
	token := strings.TrimSpace(config.AccessToken)
	if token == "" {
		return nil, sdkError(ErrorConfig, "AccessToken must not be empty; create an API key at https://dashboard.erpc.global/en/user/settings/api-keys")
	}
	timeout := config.Timeout
	if timeout == 0 {
		timeout = DefaultTimeout
	}
	if timeout < 0 {
		return nil, sdkError(ErrorConfig, "timeout must be positive")
	}
	endpoint, err := parseEndpoint(defaultString(config.Endpoint, DefaultUserEndpoint), true)
	if err != nil {
		return nil, err
	}
	resolved := resolvedConfig{headers: cloneHeaders(config.Headers), timeout: timeout, httpClient: withoutRedirects(config.HTTPClient)}
	transport := newRESTTransport(token, endpoint, resolved)
	return &CloudClient{
		Catalog: &CloudCatalogClient{transport: transport}, Credit: &CloudCreditClient{transport: transport},
		Resources: &CloudResourcesClient{transport: transport}, Usage: &UsageClient{transport: transport},
	}, nil
}

// CloudOfferingBilling is the price of a CloudOffering.
type CloudOfferingBilling struct {
	AmountCents uint64 `json:"amountCents"`
	Unit        string `json:"unit"`
}

// CloudOffering is a server or a service that ERPC Cloud offers.
type CloudOffering struct {
	Billing      *CloudOfferingBilling `json:"billing,omitempty"`
	Capabilities []string              `json:"capabilities"`
	Compute      map[string]string     `json:"compute,omitempty"`
	Description  string                `json:"description"`
	ID           string                `json:"id"`
	Kind         string                `json:"kind"`
	Mode         string                `json:"mode,omitempty"`
	Name         string                `json:"name"`
	Regions      []string              `json:"regions"`
	Solana       map[string]string     `json:"solana,omitempty"`
}

// CloudCredit is the credit of an account, and how fast the account uses it.
type CloudCredit struct {
	AlertLevel           string   `json:"alertLevel"`
	BalanceCents         int64    `json:"balanceCents"`
	BurnRateCentsPerHour uint64   `json:"burnRateCentsPerHour"`
	QuoteExpiresAt       string   `json:"quoteExpiresAt"`
	QuoteTimestamp       string   `json:"quoteTimestamp"`
	TimeToZeroHours      *float64 `json:"timeToZeroHours"`
}

// CloudResource is a server or a service of an account.
type CloudResource struct {
	CreatedAt *string `json:"createdAt"`
	ID        string  `json:"id"`
	Kind      string  `json:"kind"`
	Mode      string  `json:"mode,omitempty"`
	Name      *string `json:"name"`
	Region    *string `json:"region"`
	Status    string  `json:"status"`
}

// CloudResourceStatusBilling is the state of the billing of a CloudResource.
type CloudResourceStatusBilling struct {
	GraceEndsAt   *string  `json:"graceEndsAt"`
	HourlyCredits *float64 `json:"hourlyCredits"`
	NextChargeAt  *string  `json:"nextChargeAt"`
	Status        string   `json:"status"`
}

// CloudResourceStatus is the state of a CloudResource.
type CloudResourceStatus struct {
	Billing *CloudResourceStatusBilling `json:"billing,omitempty"`
	ID      string                      `json:"id"`
	Status  string                      `json:"status"`
}

// CloudCatalogClient reads what ERPC Cloud offers.
type CloudCatalogClient struct{ transport *restTransport }

// CloudCreditClient reads the credit of the account.
type CloudCreditClient struct{ transport *restTransport }

// CloudResourcesClient reads the resources of the account.
type CloudResourcesClient struct{ transport *restTransport }

// List returns what ERPC Cloud offers.
func (c *CloudCatalogClient) List(ctx context.Context) ([]CloudOffering, error) {
	var envelope struct {
		Success bool `json:"success"`
		Message struct {
			Offerings []CloudOffering `json:"offerings"`
		} `json:"message"`
	}
	if err := c.transport.getJSON(ctx, "/v4/cloud/catalog", nil, &envelope); err != nil {
		return nil, err
	}
	if !envelope.Success {
		return nil, sdkError(ErrorInvalidResponse, "ERPC returned an invalid Cloud catalog")
	}
	for _, offering := range envelope.Message.Offerings {
		if offering.Billing != nil && offering.Billing.Unit != "cents-per-hour" {
			return nil, sdkError(ErrorInvalidResponse, "ERPC returned an invalid Cloud catalog")
		}
	}
	return envelope.Message.Offerings, nil
}

// Get returns the credit of the account.
func (c *CloudCreditClient) Get(ctx context.Context) (CloudCredit, error) {
	var envelope struct {
		Success bool        `json:"success"`
		Message CloudCredit `json:"message"`
	}
	if err := c.transport.getJSON(ctx, "/v4/cloud/credit", nil, &envelope); err != nil {
		return CloudCredit{}, err
	}
	if !envelope.Success {
		return CloudCredit{}, sdkError(ErrorInvalidResponse, "ERPC returned an invalid Cloud credit snapshot")
	}
	return envelope.Message, nil
}

// List returns the resources of the account.
func (c *CloudResourcesClient) List(ctx context.Context) ([]CloudResource, error) {
	var envelope struct {
		Success bool `json:"success"`
		Message struct {
			Resources []CloudResource `json:"resources"`
		} `json:"message"`
	}
	if err := c.transport.getJSON(ctx, "/v4/cloud/resources", nil, &envelope); err != nil {
		return nil, err
	}
	if !envelope.Success {
		return nil, sdkError(ErrorInvalidResponse, "ERPC returned an invalid Cloud resource list")
	}
	return envelope.Message.Resources, nil
}

// Get returns the resource with this ID.
func (c *CloudResourcesClient) Get(ctx context.Context, resourceID string) (CloudResource, error) {
	id := strings.TrimSpace(resourceID)
	if id == "" {
		return CloudResource{}, sdkError(ErrorConfig, "resourceID must not be empty")
	}
	var envelope struct {
		Success bool          `json:"success"`
		Message CloudResource `json:"message"`
	}
	if err := c.transport.getJSON(ctx, "/v4/cloud/resources/"+url.PathEscape(id), nil, &envelope); err != nil {
		return CloudResource{}, err
	}
	if !envelope.Success {
		return CloudResource{}, sdkError(ErrorInvalidResponse, "ERPC returned an invalid Cloud resource")
	}
	return envelope.Message, nil
}

// GetStatus returns the state of the resource with this ID.
func (c *CloudResourcesClient) GetStatus(ctx context.Context, resourceID string) (CloudResourceStatus, error) {
	id := strings.TrimSpace(resourceID)
	if id == "" {
		return CloudResourceStatus{}, sdkError(ErrorConfig, "resourceID must not be empty")
	}
	var envelope struct {
		Success bool                `json:"success"`
		Message CloudResourceStatus `json:"message"`
	}
	path := "/v4/cloud/resources/" + url.PathEscape(id) + "/status"
	if err := c.transport.getJSON(ctx, path, nil, &envelope); err != nil {
		return CloudResourceStatus{}, err
	}
	if !envelope.Success {
		return CloudResourceStatus{}, sdkError(ErrorInvalidResponse, "ERPC returned an invalid Cloud resource status")
	}
	return envelope.Message, nil
}
