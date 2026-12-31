package ekklesiatest

// The suite's test DNS server and key name. scripts/test-installer.sh writes this file again in its test
// source, with the address the routing service reaches the server at.
const (
	server  = "127.0.0.1:5353"
	keyName = "ekklesia-test."
)
