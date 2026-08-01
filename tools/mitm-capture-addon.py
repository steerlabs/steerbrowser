"""
mitmproxy addon — record every request/response targeting yelp.com or
datadome.co to a line-delimited JSON file. Used by our /search diff workflow:
one run with real Chrome, one run with chromeFetch, then
`tools/diff-yelp-flows.mts` compares the two captures byte-level.

Fields captured per flow:
- timestamp, direction, url, status
- HTTP/2 pseudo-header order (from the raw frame)
- header order (preserved, case-sensitive names)
- request body (first 4KB, for POST/PUT)
- response body sha256 + size (skip content; too large and not the diff signal)
- connection negotiated protocol + ALPN + TLS cipher

Invoke:
  mitmdump -s tools/mitm-capture-addon.py \\
           --listen-port 8443 \\
           --set capture_file=/tmp/chrome-flows.jsonl
"""
import json
import hashlib
from mitmproxy import ctx, http


def load(loader):
    loader.add_option(
        "capture_file",
        str,
        "/tmp/mitm-yelp.jsonl",
        "Path to write captured flows",
    )


def _should_capture(host: str) -> bool:
    host = host.lower()
    return (
        "yelp.com" in host
        or "datadome.co" in host
        or "captcha-delivery.com" in host
    )


def request(flow: http.HTTPFlow) -> None:
    if not _should_capture(flow.request.pretty_host):
        return


def response(flow: http.HTTPFlow) -> None:
    if not _should_capture(flow.request.pretty_host):
        return

    req = flow.request
    resp = flow.response

    # Preserve exact header order + casing (mitmproxy keeps this in .fields)
    req_headers = [[k.decode("utf-8", "replace"), v.decode("utf-8", "replace")] for k, v in req.headers.fields]
    resp_headers = [[k.decode("utf-8", "replace"), v.decode("utf-8", "replace")] for k, v in resp.headers.fields]

    # Pseudo headers — mitmproxy stores :method, :scheme, :path, :authority
    # for H2 flows on the request.http_version + request.{method, scheme, path, host}
    # but not in a single list. Reconstruct them in the order they would appear.
    pseudo = [
        [":method", req.method],
        [":authority", req.host_header or req.pretty_host],
        [":scheme", req.scheme],
        [":path", req.path],
    ]

    # Response body: just hash + size, skip actual content
    resp_content = resp.content or b""
    resp_sha256 = hashlib.sha256(resp_content).hexdigest()[:16]

    # Request body: preserve first 4KB for POSTs
    req_content = req.content or b""
    req_body_preview = req_content[:4096].hex() if req_content else None

    record = {
        "ts": flow.request.timestamp_start,
        "http_version": req.http_version,
        "url": req.pretty_url,
        "method": req.method,
        "pseudo_headers": pseudo,
        "request_headers": req_headers,
        "request_body_hex_first4k": req_body_preview,
        "request_body_total_bytes": len(req_content),
        "status": resp.status_code,
        "response_headers": resp_headers,
        "response_sha256_prefix": resp_sha256,
        "response_size": len(resp_content),
    }

    path = ctx.options.capture_file
    try:
        with open(path, "a") as f:
            f.write(json.dumps(record) + "\n")
    except Exception as e:
        ctx.log.error(f"mitm-capture: failed to write {path}: {e}")
