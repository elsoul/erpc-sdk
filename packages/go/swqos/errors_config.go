package swqos

// Configuration errors.

import "fmt"

// ConfigKind names a configuration failure.
type ConfigKind int

// The configuration failures, in the order the Rust SDK lists them.
const (
	// ConfigIdentityEnvMissing means the identity environment variable is not
	// set.
	ConfigIdentityEnvMissing ConfigKind = iota + 1
	// ConfigIdentityFormat means the identity is not a 64-number Solana
	// keypair.
	ConfigIdentityFormat
	// ConfigIdentityMismatch means the public half of the keypair does not
	// match its seed.
	ConfigIdentityMismatch
	// ConfigIdentityFile means the identity file could not be read.
	ConfigIdentityFile
	// ConfigMissingIdentity means Connect was called without an identity.
	ConfigMissingIdentity
	// ConfigNoRegions means no region was selected.
	ConfigNoRegions
	// ConfigDuplicateRegion means a region was listed twice.
	ConfigDuplicateRegion
	// ConfigInvalidNearest means Nearest was 0 or more than the number of
	// candidate regions.
	ConfigInvalidNearest
	// ConfigInvalidAddress means the data address of a region could not be
	// parsed.
	ConfigInvalidAddress
	// ConfigTransport means the QUIC or TLS configuration could not be built.
	ConfigTransport
	// ConfigInvalidOption means an option of Config has a value the SDK does
	// not accept, or two options contradict each other. The TypeScript and
	// Python SDKs have the same kind (invalid_option); the Rust builder cannot
	// express these values.
	ConfigInvalidOption
)

var configKindNames = map[ConfigKind]string{
	ConfigIdentityEnvMissing: "identity_env_missing",
	ConfigIdentityFormat:     "identity_format",
	ConfigIdentityMismatch:   "identity_mismatch",
	ConfigIdentityFile:       "identity_file",
	ConfigMissingIdentity:    "missing_identity",
	ConfigNoRegions:          "no_regions",
	ConfigDuplicateRegion:    "duplicate_region",
	ConfigInvalidNearest:     "invalid_nearest",
	ConfigInvalidAddress:     "invalid_address",
	ConfigTransport:          "transport",
	ConfigInvalidOption:      "invalid_option",
}

// String returns the kind's name.
func (k ConfigKind) String() string { return configKindNames[k] }

// ConfigError is a configuration failure. Which fields are set depends on
// Kind.
type ConfigError struct {
	Kind ConfigKind
	// Origin describes where the identity came from, as fixed text naming the
	// function or Config field the caller used, never its value, file path, or
	// variable name (ConfigIdentityEnvMissing, ConfigIdentityFormat,
	// ConfigIdentityMismatch, ConfigIdentityFile).
	Origin string
	// Problem says what is wrong with the identity's shape
	// (ConfigIdentityFormat) or with the option (ConfigInvalidOption).
	Problem string
	// Option names the Config field or fields at fault, as written in Config
	// and joined with " and " (ConfigInvalidOption).
	Option string
	// Reason says why the identity file could not be read, without its path
	// (ConfigIdentityFile).
	Reason string
	// Region is the repeated region (ConfigDuplicateRegion), the region whose
	// address is invalid (ConfigInvalidAddress), or the region the data does
	// not know (ConfigInvalidOption).
	Region Region
	// Requested and Available are the Nearest count asked for and the number of
	// candidate regions (ConfigInvalidNearest).
	Requested, Available int
	// Address is the address text that could not be parsed
	// (ConfigInvalidAddress).
	Address string
	// Detail is the library message (ConfigTransport).
	Detail string
}

// origin returns where the identity came from as the caller wrote it, or
// fallback when the error does not say.
func (e *ConfigError) origin(fallback string) string {
	if e.Origin == "" {
		return fallback
	}
	return e.Origin
}

// Error returns the failure and what to do next.
func (e *ConfigError) Error() string {
	var message string
	switch e.Kind {
	case ConfigIdentityEnvMissing:
		message = e.origin("the identity environment variable") + " is not set"
	case ConfigIdentityFormat:
		message = fmt.Sprintf("the identity from %s is not a Solana keypair: %s", e.Origin, e.Problem)
	case ConfigIdentityMismatch:
		message = fmt.Sprintf("the identity from %s has a public key that does not match its seed", e.Origin)
	case ConfigIdentityFile:
		message = fmt.Sprintf("%s could not be read (%s)", e.origin("the identity file"), e.Reason)
	case ConfigMissingIdentity:
		message = "no identity was configured"
	case ConfigNoRegions:
		message = "no region was selected"
	case ConfigDuplicateRegion:
		message = fmt.Sprintf("region %s is listed more than once", e.Region)
	case ConfigInvalidNearest:
		message = fmt.Sprintf("Nearest(%d) needs between 1 and %d candidate regions", e.Requested, e.Available)
	case ConfigInvalidAddress:
		message = fmt.Sprintf("the address %s for region %s is not a socket address", e.Address, e.Region)
	case ConfigTransport:
		message = "the QUIC client could not be configured: " + e.Detail
	case ConfigInvalidOption:
		message = fmt.Sprintf("the option %s is not valid: %s", e.Option, e.Problem)
	default:
		message = "invalid configuration"
	}
	return withNextStep(message, e.NextStep())
}

// NextStep is one sentence on what to do next.
func (e *ConfigError) NextStep() string {
	switch e.Kind {
	case ConfigIdentityEnvMissing:
		return "Set the variable to the identity keypair JSON (64 numbers), or pass the identity in `Config.Identity`."
	case ConfigIdentityFormat:
		return "Provide the identity as a Solana keypair JSON array of 64 numbers (seed then public key)."
	case ConfigIdentityMismatch:
		return "Use the keypair file exactly as `solana-keygen` wrote it; the last 32 numbers must be the public key of the first 32."
	case ConfigIdentityFile:
		return "Check the path and its read permission; Go does not expand `~`."
	case ConfigMissingIdentity:
		return "Set `Config.Identity`, `Config.IdentityFile`, or `Config.IdentityEnv` before `Connect`."
	case ConfigNoRegions:
		return "Name regions with `Config.Regions` or let the SDK pick with `Config.Nearest`."
	case ConfigDuplicateRegion:
		return "List each region once."
	case ConfigInvalidNearest:
		return "Pass a count between 1 and the number of candidate regions."
	case ConfigInvalidAddress:
		return "Pass the entry address in `Config.Endpoints`."
	case ConfigTransport:
		return "Report this as an SDK bug with the message."
	case ConfigInvalidOption:
		return "Fix the option the message names."
	default:
		return "Report this as an SDK bug with the message."
	}
}
