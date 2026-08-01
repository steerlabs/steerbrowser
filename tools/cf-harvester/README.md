# cf_clearance harvester

Standalone guaranteed-fallback for steerbrowser: drive **real Google Chrome**
(`headless=new` + CDP) on this machine, pass a Cloudflare managed challenge,
and emit the minted `cf_clearance` cookie as JSON so the lean engine can reuse
it.

Zero npm deps — uses Node's built-in `fetch` + `WebSocket` (Node 22+).

## Run

```bash
node tools/cf-harvester/harvest.mjs 'https://www.indeed.com/jobs?q=engineer'
```

Options:

| Flag | Default | Meaning |
|------|---------|---------|
| `--timeout-ms=N` | `60000` | Max wait for `cf_clearance` |
| `--chrome=PATH` | macOS Chrome app binary | Chrome executable |
| `--port=N` | ephemeral | CDP debugging port |

Env: `CHROME_PATH` overrides the default Chrome binary.

Stdout: one JSON line:

```json
{
  "cf_clearance": "...",
  "domain": ".indeed.com",
  "path": "/",
  "expires": 1785000000.123,
  "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
  "userAgentMatched": true,
  "url": "https://www.indeed.com/jobs?q=engineer",
  "title": "...",
  "__cf_bm": "...",
  "__cf_bm_domain": ".indeed.com",
  "__cf_bm_expires": 1785000000.123
}
```

Stderr: human progress logs. Exit `0` on success, `2` timeout, `3` no cookie.

## Integration (engine call site — do not edit engine from this tool)

When `drive_cloudflare_challenge_clearance` fails (or before giving up on a
detected CF managed challenge):

1. **Spawn** this script on the same host/IP as the engine session.
2. **Parse** the last stdout JSON line.
3. **Inject** into `SteerHttpClient` / `ClearableCookieJar`:

   ```rust
   client.set_cookie_str(
       &final_url,
       &format!(
           "cf_clearance={}; Domain={}; Path={}; Secure; HttpOnly",
           result.cf_clearance, result.domain, result.path
       ),
   )?;
   ```

4. **Re-navigate** the protected URL; the jar emits `Cookie: cf_clearance=…`
   on the next request (`cookie_header_for`).

### Binding constraints

`cf_clearance` is bound to **IP + UA + TLS/JA4**.

| Factor | Harvester | Lean engine | Match? |
|--------|-----------|-------------|--------|
| Egress IP | this machine | this machine | yes (must stay co-located) |
| User-Agent | Chrome-147 macOS (forced) | `fingerprint_profile.user_agent` | yes if session uses macOS-147 UA |
| JA4 | real Chrome on box | `t13d1516h2_8daaf6152771_d8a2da3f94cd` | usually; verify |

**Mismatch risk:** installed Chrome major may differ from the engine's Chrome-147
JA4 (`t13d1516h2_…_d8a2da3f94cd`). If reuse fails, CF will re-challenge.

**Verify reuse:** harvest → `set_cookie_str` → engine fetch of the protected URL
→ expect HTTP 200 and no "Just a moment…" / challenge-platform HTML.

## Live notes (2026-07-21)

| Target | Mode | Result |
|--------|------|--------|
| `https://nowsecure.nl` | `headless=new` | **Minted `cf_clearance`** (domain `.nowsecure.nl`, ~1y expiry). Reuse verified by injecting cookie into a fresh Chrome session → page loads without challenge. |
| `https://www.indeed.com/jobs?q=engineer` | headless + headed | Stuck on "Just a moment…" / "Security Check"; only `__cf_bm` appeared. Indeed appears to require interactive Turnstile from this IP. |
| gitlab / footlocker / zillow | headless | No CF managed challenge served (no `cf_clearance` needed). |

Lean-engine JA4 reuse (`t13d1516h2_…`) was **not** exercised in-process (out of scope / other agents editing engine). Verify separately after injection.

## Live results (2026-07-21, Chrome 150.0.7871.129)

| URL | Result |
|-----|--------|
| `https://nowsecure.nl` | **PASS** — `cf_clearance` minted (`domain=.nowsecure.nl`, path `/`, ~1y expiry). Fresh Chrome + injected cookie reused successfully (no challenge). |
| `https://www.indeed.com/jobs?q=engineer` | **FAIL** (headless + headed) — lands on "Security Check" / "Just a moment…", only `__cf_bm` appears. Indeed's interactive/managed challenge did not auto-clear from this IP. |
| gitlab / zillow / footlocker / vsco | No managed interstitial; pages loaded without minting `cf_clearance`. |

Lean-engine JA4 reuse was **not** exercised end-to-end here (no CLI smoke without touching engine crates). Chrome↔Chrome injection reuse for `nowsecure.nl` confirmed.
