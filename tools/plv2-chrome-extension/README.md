# DataDome plv2 plaintext probe — Chrome extension

This is a Chrome extension that captures the plaintext bytes the DataDome SDK
builds just before AES-encrypting them into `plv2`. It runs in your **real**
Chrome install — no flags, no `--remote-debugging-port`, no
Chrome-for-Testing, no puppeteer. The fingerprint your Chrome presents to
yelp.com is identical to what a normal user presents, because this is just
a content script.

## What it captures

Every `Uint8Array` ≥ 200 bytes the SDK allocates is tracked. At four key
moments we snapshot every tracked buffer's bytes:

- `snapshotAtSend` — when `XMLHttpRequest.send(body)` fires for the
  `/interstitial/` POST. The plaintext is fully built at this moment.
- `snapshotAtCallback` — when `interstitialCallback(payload)` is called with
  the `{plv2, plv3}` the SDK is about to POST.
- `snapshotAtPreNav` — when `window.location.replace(url)` fires to navigate
  to `/captcha/?...ir=...`. Last chance before the realm is wiped.
- `liveSnapshot` — whatever the buffers contain right now (fallback).

All four sets of snapshots are persisted in `chrome.storage.local` so the
popup can read them back.

## Install

1. Open `chrome://extensions/` in your real Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked**, select this directory
   (`tools/plv2-chrome-extension`).
4. Confirm the extension is enabled. It has permissions for `yelp.com` and
   `captcha-delivery.com` only — nothing else.

## Capture

The extension captures the *full* POST envelope to
`geo.captcha-delivery.com/interstitial/` — plaintext buffers, request
body (form fields: cid, hash, env, userEnv, seed, payload, …), request
headers, and response navigation URL. Captures stream to a local
receiver automatically; no popup click required.

1. In one terminal run the receiver:
   `npx tsx tools/plv2-capture-receiver.mts`
   (listens on 127.0.0.1:9988, writes captures to
   `/tmp/chrome-plv2-capture.json` + `/tmp/chrome-plv2-captures/`).
2. Navigate in Chrome to:
   `https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco`
3. Wait 10–20 seconds. DataDome will either let the page render or redirect
   to a `/captcha/` page. Either way the capture has already been sent.
4. Run `npx tsx tools/diff-post-envelopes.mts` to print a side-by-side
   diff of Chrome's POST envelope vs our stack's. This reveals which
   form fields / headers differ, which maps to the remaining IR codes
   the DataDome backend fires on our submission (notably the always-on
   `354165`).

The popup's "Copy newest JSON" fallback still works if the receiver
isn't running — paste the output into `/tmp/chrome-plv2-capture.json`
manually and the diff tool will pick it up.

## Uninstall

Remove the extension via `chrome://extensions/`. All data in
`chrome.storage.local` is deleted automatically.
