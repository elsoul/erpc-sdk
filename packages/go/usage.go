package erpc

import (
	"context"
	"net/url"
	"time"
)

// MonthlyAPIKeyMethodUsage is how often one method was called in a month, and what that cost
// in credits.
type MonthlyAPIKeyMethodUsage struct {
	Count      float64 `json:"count"`
	CreditCost float64 `json:"creditCost"`
	Credits    float64 `json:"credits"`
	Method     string  `json:"method"`
	UpdatedAt  *string `json:"updatedAt"`
}

// MonthlyAPIKeyChainUsage is the use of one chain in a month, by method.
type MonthlyAPIKeyChainUsage struct {
	Chain     string                     `json:"chain"`
	Count     float64                    `json:"count"`
	Credits   float64                    `json:"credits"`
	Methods   []MonthlyAPIKeyMethodUsage `json:"methods"`
	UpdatedAt *string                    `json:"updatedAt"`
}

// MonthlyAPIKeyUsageEntry only contains the last four API-key characters.
type MonthlyAPIKeyUsageEntry struct {
	APIKeyLast4  string                    `json:"apiKeyLast4"`
	APIKeyLength float64                   `json:"apiKeyLength"`
	Chains       []MonthlyAPIKeyChainUsage `json:"chains"`
	Count        float64                   `json:"count"`
	Credits      float64                   `json:"credits"`
	KeyID        *float64                  `json:"keyId"`
	UpdatedAt    *string                   `json:"updatedAt"`
}

// MonthlyAPIKeyUsage is the use of the API keys of an account in a month, by key and by chain.
type MonthlyAPIKeyUsage struct {
	APIKeys          []MonthlyAPIKeyUsageEntry `json:"apiKeys"`
	Chains           []MonthlyAPIKeyChainUsage `json:"chains"`
	HasStrandedUsage bool                      `json:"hasStrandedUsage"`
	KeyCount         float64                   `json:"keyCount"`
	TotalCount       float64                   `json:"totalCount"`
	TotalCredits     float64                   `json:"totalCredits"`
	UpdatedAt        *string                   `json:"updatedAt"`
	YearMonth        string                    `json:"yearMonth"`
}

// UsageClient reads how much the API keys of an account were used.
type UsageClient struct{ transport *restTransport }

// isYearMonth accepts YYYY-MM.
func isYearMonth(value string) bool {
	_, err := time.Parse("2006-01", value)
	return err == nil
}

// GetMonthlyAPIKeyUsage gets the monthly usage of each key. ERPC refuses an RPC key here
// with HTTP 401: use a CloudClient with an account key, which starts with "erpcat_".
func (c *UsageClient) GetMonthlyAPIKeyUsage(ctx context.Context, yearMonth string) (MonthlyAPIKeyUsage, error) {
	query := url.Values{}
	if yearMonth != "" {
		if !isYearMonth(yearMonth) {
			return MonthlyAPIKeyUsage{}, sdkError(ErrorConfig, "yearMonth must use YYYY-MM format")
		}
		query.Set("yearMonth", yearMonth)
	}
	var envelope struct {
		Success bool               `json:"success"`
		Message MonthlyAPIKeyUsage `json:"message"`
	}
	if err := c.transport.getJSON(ctx, "/v3/user/api-keys/usage", query, &envelope); err != nil {
		return MonthlyAPIKeyUsage{}, err
	}
	if !envelope.Success || !isYearMonth(envelope.Message.YearMonth) {
		return MonthlyAPIKeyUsage{}, sdkError(ErrorInvalidResponse, "ERPC returned an invalid monthly API key usage response")
	}
	return envelope.Message, nil
}
