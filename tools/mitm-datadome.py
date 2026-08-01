"""
mitmproxy addon that logs /interstitial/ POST bodies from real Chrome.

Run: mitmdump -s tools/mitm-datadome.py

Then in macOS System Settings → Network → your active connection → Details
→ Proxies → enable "Web Proxy (HTTPS)" pointed at 127.0.0.1:8080. No Chrome
flags needed — the OS-level proxy applies to every app including real user
Chrome. Once mitmproxy's cert is trusted in Keychain (it prints the CA path
on first run), HTTPS is transparent.

What we log:
    /interstitial/?*    GET request + response (the HTML we render)
    /interstitial/      POST body (ciphertext plv2/plv3, headers, timing)
    /captcha/?*         GET response URL (shows ir= code list)

Output files (appends; rotate manually):
    /tmp/dd-interstitial-posts.jsonl   one JSON-line per /interstitial/ POST
    /tmp/dd-captcha-urls.jsonl         one JSON-line per /captcha/ GET
"""

import json
import time
from mitmproxy import http

OUT_POST = "/tmp/dd-interstitial-posts.jsonl"
OUT_CAPTCHA = "/tmp/dd-captcha-urls.jsonl"


def _append(path: str, record: dict) -> None:
    with open(path, "a") as f:
        f.write(json.dumps(record) + "\n")


def request(flow: http.HTTPFlow) -> None:
    if "captcha-delivery.com" not in flow.request.pretty_host:
        return
    if flow.request.method != "POST" or "/interstitial/" not in flow.request.path:
        return
    record = {
        "type": "request",
        "at": time.time(),
        "host": flow.request.pretty_host,
        "url": flow.request.url,
        "method": flow.request.method,
        "headers": dict(flow.request.headers.items()),
        "bodyLen": len(flow.request.raw_content or b""),
        "bodyText": flow.request.get_text(),
    }
    _append(OUT_POST, record)
    print(f"[dd] POST {flow.request.path[:80]} bodyLen={record['bodyLen']}")


def response(flow: http.HTTPFlow) -> None:
    if "captcha-delivery.com" not in flow.request.pretty_host:
        return
    if "/interstitial/" in flow.request.path and flow.request.method == "POST":
        record = {
            "type": "response",
            "at": time.time(),
            "url": flow.request.url,
            "status": flow.response.status_code,
            "headers": dict(flow.response.headers.items()),
            "bodyText": flow.response.get_text(),
        }
        _append(OUT_POST, record)
        print(f"[dd] RESP status={flow.response.status_code}")
    if "/captcha/" in flow.request.path and flow.request.method == "GET":
        record = {
            "type": "captcha-request",
            "at": time.time(),
            "url": flow.request.url,
            "status": flow.response.status_code,
            "queryString": flow.request.query.fields if flow.request.query else [],
            "irParam": flow.request.query.get("ir") if flow.request.query else None,
        }
        _append(OUT_CAPTCHA, record)
        if record["irParam"]:
            print(f"[dd] /captcha/ ir={record['irParam']}")
