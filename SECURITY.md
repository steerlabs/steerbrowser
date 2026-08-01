# Security policy

## Supported versions

Security fixes are made on the latest release line and on `main` for the next
release. Older, unmaintained releases may not receive backports.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| `main` | Development fixes only |
| Older releases | No guaranteed backports |

## Reporting a vulnerability

Do not open a public issue with vulnerability details. Use GitHub's
[private vulnerability report](https://github.com/steerlabs/steerbrowser/security/advisories/new)
and include:

- the affected version or commit and deployment shape;
- a minimal reproduction or proof of concept;
- impact, preconditions, and whether credentials or untrusted content are needed;
- any known mitigations; and
- whether you plan to publish the finding.

Maintainers aim to acknowledge a complete report within three business days and
provide an initial assessment within seven business days. Complex browser and
sandbox issues can require longer validation. We will coordinate disclosure and
credit with the reporter; please allow time for a tested release before public
disclosure.

High-value reports include authentication or authorization bypasses, sandbox or
isolation escapes, cross-session data leaks, unsafe URL/proxy handling, request
smuggling, memory-safety defects, credential exposure, malicious-page denial of
service, and release supply-chain compromise.

## Deployment security

- Treat every page, script, response, screenshot, and extracted value as
  untrusted input.
- Keep the server on loopback unless remote access is required. For remote use,
  require `STEER_API_TOKEN` or scoped `STEER_API_TOKENS`, TLS termination, and
  network isolation.
- Never expose research utilities such as `tls-proxy/` directly to an untrusted
  network. They accept caller-controlled destinations and proxy settings and
  require an authenticated, allowlisted upstream boundary.
- Use dedicated, short-lived browser profiles. Never commit `.opensteer/`,
  cookies, local storage, proxy credentials, or captured authorization URLs.
- Run the container as its configured non-root user and apply platform resource
  limits appropriate to untrusted web content.
- Keep lockfiles and release checksums intact. Verify downloaded binaries before
  execution.

Security controls must not be disabled as a performance optimization. If a
security fix changes content, interaction, fingerprint, CPU, or memory behavior,
the change needs explicit compatibility and performance regression evidence.
Current, narrowly scoped dependency risk acceptances are documented in
[docs/SECURITY_DEPENDENCY_EXCEPTIONS.md](docs/SECURITY_DEPENDENCY_EXCEPTIONS.md).
