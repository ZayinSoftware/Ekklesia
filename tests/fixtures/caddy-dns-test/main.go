// TEST-ONLY (ADR 0112 §9): the installer suite's build of the routing service's DNS Caddy. The suite's
// test source puts this directory in the place of deploy/caddy-dns, beside the production Dockerfile,
// so the installer builds it exactly as it builds the production one. It adds a test DNS provider in
// the place of Cloudflare's; a release never holds it.
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "ekklesia.invalid/routing-dns-test/ekklesiatest"
	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() { caddycmd.Main() }
