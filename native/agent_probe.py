#!/usr/bin/env python3
"""Agent-style harness to drive steer-native over SABP and probe real sites.

Acts like an AI agent: navigate, inspect interactables/layout, click, type,
scroll, and render. Reports what works vs. what is broken so we can fix at root.
"""
import base64
import json
import sys
import time
import urllib.request

BASE = "http://127.0.0.1:8788"
_id = 0


def rpc(method, params, timeout=40):
    global _id
    _id += 1
    body = json.dumps({"jsonrpc": "2.0", "id": _id, "method": method, "params": params}).encode()
    req = urllib.request.Request(BASE + "/sabp", data=body, headers={"content-type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        payload = json.loads(r.read())
    dt = time.time() - t0
    if "error" in payload:
        raise RuntimeError(f"{method}: {payload['error']}")
    return payload["result"], dt


def create(url, timeout=40):
    r, dt = rpc("session.create", {"url": url}, timeout=timeout)
    return r["sessionId"], r.get("observation", {}), dt


def visual(sid, full_page=False, timeout=60):
    r, dt = rpc("page.visual", {"sessionId": sid, "format": "png", "fullPage": full_page}, timeout=timeout)
    return r, dt


def evaluate(sid, expr, timeout=30):
    r, dt = rpc("runtime.evaluate", {"sessionId": sid, "expression": expr}, timeout=timeout)
    return r.get("value"), dt


def act(sid, action, timeout=40):
    r, dt = rpc("page.act", {"sessionId": sid, "action": action}, timeout=timeout)
    return r, dt


def close(sid):
    try:
        rpc("session.close", {"sessionId": sid}, timeout=10)
    except Exception:
        pass


def save_png(result, path):
    data = result.get("visual", {}).get("png") or result.get("png") or result.get("data")
    if not data:
        return None
    with open(path, "wb") as f:
        f.write(base64.b64decode(data))
    return path


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else "https://en.wikipedia.org/wiki/Cat"
    sid, obs, dt = create(url)
    print(f"nav {dt*1000:.0f}ms title={obs.get('title')!r} text={len(obs.get('markdown') or '')} inter={len(obs.get('interactables') or [])}")
    if len(sys.argv) > 2 and sys.argv[2] == "visual":
        res, vdt = visual(sid)
        p = save_png(res, "/tmp/probe.png")
        print(f"visual {vdt*1000:.0f}ms saved={p} w={res.get('visual',{}).get('width')} h={res.get('visual',{}).get('height')}")
    close(sid)
