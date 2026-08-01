# Yelp /search mitmproxy diff workflow

We've ruled out TLS + H2 SETTINGS as the cause of /search 403. The remaining
diff between our chromeFetch and real Chrome is in the wire-level *application
layer* (headers, values, ordering, HPACK). This workflow captures both flows
through mitmproxy and diffs them.

## One-time setup

### 1. Install mitmproxy

```sh
brew install mitmproxy
```

Confirm: `mitmdump --version` should print a version ≥ 11.

### 2. Trust the mitm CA in macOS Keychain

Start mitmproxy once so it generates its CA:

```sh
mitmdump --listen-port 8443
# → Ctrl-C after it prints "Proxy server listening at ..."
```

The CA is at `~/.mitmproxy/mitmproxy-ca-cert.pem`. Install it in the system keychain:

```sh
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain \
  ~/.mitmproxy/mitmproxy-ca-cert.pem
```

You may be prompted for your login password.

## Capture run

All three commands below run in their own terminal window (or tmux pane).

### Terminal 1: start mitm for real-chrome capture

```sh
cd .
mitmdump -s tools/mitm-capture-addon.py \
         --listen-port 8443 \
         --set capture_file=/tmp/real-chrome-flows.jsonl \
         --flow-detail 0
```

Leave it running. You should see mitmproxy's "Proxy server listening" line.

### Terminal 2: drive headed Chrome through the proxy

```sh
npx tsx tools/capture-real-chrome-via-mitm.mts
```

A Chromium window opens, navigates `/sf` → `/search`, logs the result.
Expected: `✅ /search worked` (because we confirmed real Chrome bypasses
the captcha on this IP). Script closes the window itself.

After it finishes: **Ctrl-C the mitmdump in Terminal 1.** Confirm
`/tmp/real-chrome-flows.jsonl` has content (each line is one JSON flow).

### Terminal 3: restart mitm for chromeFetch capture

```sh
cd .
mitmdump -s tools/mitm-capture-addon.py \
         --listen-port 8443 \
         --set capture_file=/tmp/chromefetch-flows.jsonl \
         --flow-detail 0
```

### Terminal 2 again: drive our chromeFetch through the proxy

```sh
npx tsx tools/capture-chromefetch-via-mitm.mts
```

Expected: it will report `/search` status 403 with 0 /biz/ links — that's
the failure mode we want to diff.

Ctrl-C the Terminal 3 mitmdump.

### Run the diff

```sh
npx tsx tools/diff-yelp-flows.mts
```

The output will list, for the `/search` request:
- Pseudo-header order (`:method`, `:authority`, `:scheme`, `:path`)
- Header order (positional, case-preserving) — the canonical Chrome order is
  navigation-GET alphabetical, any drift is a tell
- Header values — mismatches flagged, extras on either side flagged
- Response headers and sizes to confirm 200 vs 403

## What to look for in the diff

1. **Extra headers we send that real Chrome doesn't** (e.g. our suppression of
   high-entropy `Sec-Ch-Ua-*` might be leaving empty-string artifacts on the wire).
2. **Missing headers we should be sending but aren't.**
3. **Value mismatches:** different Cookie ordering, different Accept-Language
   q-values, different UA platform strings.
4. **Position mismatches:** the HTTP/2 HEADERS frame order is fingerprinted.
5. **Pseudo-header order:** Chrome sends `:method :authority :scheme :path`;
   anything else is the tell.

Paste the diff back here and I'll write the exact fix.

## Troubleshooting

**"Certificate verify failed" in real-chrome capture**
→ The macOS trust step didn't take. Reopen Keychain Access, find
`mitmproxy`, double-click, set "When using this certificate → Always Trust".

**"hostname disallowed" or nothing hits mitm**
→ Some sites use QUIC/HTTP/3 which mitmproxy can't currently intercept.
Chrome will fall back to h2; our capture script disables HTTP/3 features
implicitly by the --proxy-server flag.

**impit throws in capture-chromefetch-via-mitm.mts**
→ Make sure the `ignoreTlsErrors: true` option is on the Impit constructor;
without it, mitm's CA is rejected even if it's in the keychain.

**Flows file is empty**
→ Check that mitmdump is still running and the filter in
`mitm-capture-addon.py::_should_capture` matches the hostname you're hitting.
