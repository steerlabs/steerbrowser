# TLS fingerprint proxy (research utility)

This standalone Go service is retained for historical network-fidelity research.
It is not used by the production Rust workspace or release container.

The service accepts caller-controlled target and upstream-proxy URLs, listens on
all interfaces by default, has no built-in authentication or destination
allowlist, and intentionally disables upstream certificate verification to
support its research transport. **Do not expose it directly to the internet or
an untrusted network.** Run it only behind an authenticated gateway that applies
strict destination/proxy allowlists, request and response limits, TLS, rate
limits, and egress policy.

```bash
cd tls-proxy
go run .
```

Configuration is read from `PORT`, `RESIDENTIAL_PROXY`, or the individual
`PROXY_HOST`, `PROXY_PORT`, `PROXY_USERNAME`, and `PROXY_PASSWORD` variables.
Requests may also provide a `proxy` field. Logs deliberately omit full URLs,
query strings, proxy URLs, usernames, and passwords.

Before promoting any part of this utility into a supported serving path, add
authentication, safe defaults, bounded bodies, certificate verification, SSRF
controls, concurrency limits, graceful shutdown, and focused security tests.
