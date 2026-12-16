// The routing service's Caddy for CERTIFICATES=dns-01 (ADR 0112 §1, §5): the pinned Caddy, its
// standard modules, and the DNS provider's module, nothing else. Built by deploy/ekklesia-install from
// this directory (Dockerfile); `modules` lists every module it adds to the standard ones.
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "github.com/caddy-dns/cloudflare"
	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() { caddycmd.Main() }
