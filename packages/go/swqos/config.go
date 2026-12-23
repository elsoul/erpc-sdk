package swqos

// The configuration of a client, and the identity and entries it selects.

import (
	"net/netip"
	"slices"
	"strings"
	"time"
)

const (
	defaultConnectTimeout = 5 * time.Second
	defaultSendTimeout    = 2 * time.Second
)

// Config configures Connect.
type Config struct {
	// Identity authenticates the connections. Set exactly one of Identity,
	// IdentityEnv and IdentityFile. The caller owns an Identity passed here:
	// Client.Close does not overwrite its secret.
	Identity *Identity
	// IdentityEnv names the environment variable holding the identity as a
	// Solana keypair JSON array.
	IdentityEnv string
	// IdentityFile is the path of a Solana keypair JSON file. A leading "~" is
	// not expanded.
	IdentityFile string
	// Regions are connected to, one connection each, and a transaction is sent
	// through the first live one in this order.
	Regions []Region
	// Nearest, when above 0, handshakes once with every candidate region and
	// keeps the Nearest with the shortest handshake, fastest first; the others
	// are closed and the kept connections are used as they are. The candidates
	// are Regions, or every region in the data when Regions is empty. Each
	// candidate uses one unit of the identity's connection budget. It measures
	// the round trip from this client to each entry, not how fast an entry
	// reaches the current leader.
	Nearest int
	// Endpoints overrides the QUIC address of a region. The default comes from
	// the SDK data and can go stale when the provider moves an entry. An
	// address is an IP and a port, with no name lookup; resolve a host name
	// before setting it.
	Endpoints map[Region]netip.AddrPort
	// ConnectTimeout is the time allowed for one handshake, until the entry
	// confirms it or closes the connection. The default is 5 seconds.
	ConnectTimeout time.Duration
	// SendTimeout is the time allowed for one send to get a stream and hand its
	// bytes to QUIC. The default is 2 seconds.
	SendTimeout time.Duration
	// Provider is the provider to connect to. The default, and the only one
	// today, is ErpcSwqos.
	Provider Provider
}

// identity returns the configured identity and whether the Client owns it,
// which is when it was read from the environment or a file.
func (c Config) identity() (identity *Identity, owned bool, err error) {
	given := 0
	for _, set := range []bool{c.Identity != nil, c.IdentityEnv != "", c.IdentityFile != ""} {
		if set {
			given++
		}
	}
	switch {
	case given > 1:
		var named []string
		for name, set := range map[string]bool{"Identity": c.Identity != nil, "IdentityEnv": c.IdentityEnv != "", "IdentityFile": c.IdentityFile != ""} {
			if set {
				named = append(named, name)
			}
		}
		slices.Sort(named)
		return nil, false, &ConfigError{
			Kind:    ConfigInvalidOption,
			Option:  strings.Join(named, " and "),
			Problem: "the identity comes from one place, so set only one of them",
		}
	case c.Identity != nil:
		if c.Identity.key == nil {
			return nil, false, &ConfigError{Kind: ConfigMissingIdentity}
		}
		return c.Identity, false, nil
	case c.IdentityEnv != "":
		identity, err = identityFromEnv(c.IdentityEnv, originConfigEnvironment)
	case c.IdentityFile != "":
		identity, err = identityFromFile(c.IdentityFile, originConfigFile)
	default:
		return nil, false, &ConfigError{Kind: ConfigMissingIdentity}
	}
	return identity, err == nil, err
}

// candidates returns the regions to connect to, in order.
func (c Config) candidates() ([]Region, error) {
	candidates := slices.Clone(c.Regions)
	if len(candidates) == 0 && c.Nearest != 0 {
		candidates = AllRegions()
	}
	if len(candidates) == 0 {
		return nil, &ConfigError{Kind: ConfigNoRegions}
	}
	for index, region := range candidates {
		if !slices.Contains(AllRegions(), region) {
			return nil, &ConfigError{
				Kind:    ConfigInvalidOption,
				Option:  "Regions",
				Region:  region,
				Problem: "region " + string(region) + " is not in the SDK data",
			}
		}
		if slices.Contains(candidates[:index], region) {
			return nil, &ConfigError{Kind: ConfigDuplicateRegion, Region: region}
		}
	}
	if c.Nearest < 0 || c.Nearest > len(candidates) {
		return nil, &ConfigError{Kind: ConfigInvalidNearest, Requested: c.Nearest, Available: len(candidates)}
	}
	return candidates, nil
}

// target is where one region connects.
type target struct {
	region  Region
	address netip.AddrPort
}

func (c Config) targets(candidates []Region) ([]target, error) {
	targets := make([]target, 0, len(candidates))
	for _, region := range candidates {
		address, overridden := c.Endpoints[region]
		if !overridden {
			var err error
			address, err = netip.ParseAddrPort(region.defaultQUICAddress())
			if err != nil {
				return nil, &ConfigError{Kind: ConfigInvalidAddress, Region: region, Address: region.defaultQUICAddress()}
			}
		}
		if !address.IsValid() {
			return nil, &ConfigError{Kind: ConfigInvalidAddress, Region: region, Address: address.String()}
		}
		// A 4-in-6 address is dialed as the IPv4 address it wraps.
		address = netip.AddrPortFrom(address.Addr().Unmap(), address.Port())
		targets = append(targets, target{region: region, address: address})
	}
	return targets, nil
}
