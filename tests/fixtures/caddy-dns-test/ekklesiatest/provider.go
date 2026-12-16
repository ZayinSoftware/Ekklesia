// Package ekklesiatest is the installer suite's TEST-ONLY DNS provider (ADR 0112 §9). It is configured
// as the installer configures Cloudflare's, with one value, the token, read through Caddy's {file.*}
// placeholder: here the secret of a TSIG key, with which it sends RFC 2136 updates to the suite's test
// DNS server (server.go, which the suite writes). A token of the wrong form is refused without saying
// what it was.
package ekklesiatest

import (
	"context"
	"errors"
	"regexp"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	"github.com/libdns/libdns"
	"github.com/libdns/rfc2136"
)

// The form the installer's check of a Cloudflare token accepts, whose base64 a TSIG secret can have.
var tokenForm = regexp.MustCompile(`^[A-Za-z0-9_-]{35,50}$`)

// Provider wraps libdns/rfc2136 with the suite's key name and server.
type Provider struct {
	APIToken string `json:"api_token,omitempty"`
	updates  *rfc2136.Provider
}

func init() { caddy.RegisterModule(Provider{}) }

// CaddyModule names the module dns.providers.ekklesiatest.
func (Provider) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{ID: "dns.providers.ekklesiatest", New: func() caddy.Module { return new(Provider) }}
}

// Provision resolves the token's placeholder, as the Cloudflare module does.
func (p *Provider) Provision(caddy.Context) error {
	key := caddy.NewReplacer().ReplaceAll(p.APIToken, "")
	if !tokenForm.MatchString(key) {
		return errors.New("the test DNS provider's token is missing or not of its form")
	}
	p.updates = &rfc2136.Provider{KeyName: keyName, KeyAlg: "hmac-sha256", Key: key, Server: server}
	return nil
}

// UnmarshalCaddyfile reads `ekklesiatest <token>`.
func (p *Provider) UnmarshalCaddyfile(d *caddyfile.Dispenser) error {
	d.Next()
	if !d.NextArg() {
		return d.ArgErr()
	}
	p.APIToken = d.Val()
	if d.NextArg() || d.NextBlock(0) {
		return d.Err("the test DNS provider takes its token alone")
	}
	return nil
}

// AppendRecords adds the challenge's records.
func (p *Provider) AppendRecords(ctx context.Context, zone string, records []libdns.Record) ([]libdns.Record, error) {
	return p.updates.AppendRecords(ctx, zone, records)
}

// DeleteRecords removes them.
func (p *Provider) DeleteRecords(ctx context.Context, zone string, records []libdns.Record) ([]libdns.Record, error) {
	return p.updates.DeleteRecords(ctx, zone, records)
}

var (
	_ caddy.Provisioner     = (*Provider)(nil)
	_ caddyfile.Unmarshaler = (*Provider)(nil)
	_ libdns.RecordAppender = (*Provider)(nil)
	_ libdns.RecordDeleter  = (*Provider)(nil)
)
