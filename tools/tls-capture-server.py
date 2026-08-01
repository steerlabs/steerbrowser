"""
Minimal TCP server that accepts connections, reads the first 4KB
(which includes the entire TLS ClientHello), and writes them to a file.
Then closes the connection (no TLS handshake completed).

Listens on 127.0.0.1:8443 by default. Run as:
  python3 tools/tls-capture-server.py --out /tmp/clienthello-real.bin
  python3 tools/tls-capture-server.py --out /tmp/clienthello-ours.bin
"""
import argparse
import socket
import sys


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8443)
    p.add_argument("--out", required=True, help="Write captured bytes here, then exit.")
    p.add_argument("--connections", type=int, default=1, help="Capture N connections then exit.")
    args = p.parse_args()

    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("127.0.0.1", args.port))
    s.listen(5)
    print(f"Listening on 127.0.0.1:{args.port} → will write to {args.out} (need {args.connections} connections)", flush=True)

    captures: list[bytes] = []
    while len(captures) < args.connections:
        client, addr = s.accept()
        client.settimeout(2.0)
        chunks: list[bytes] = []
        try:
            # Pull until either 4KB or 1s no-data
            total = 0
            while total < 4096:
                try:
                    chunk = client.recv(4096 - total)
                except socket.timeout:
                    break
                if not chunk:
                    break
                chunks.append(chunk)
                total += len(chunk)
        finally:
            try:
                client.close()
            except Exception:
                pass
        body = b"".join(chunks)
        captures.append(body)
        print(f"  captured {len(body)}B from {addr}", flush=True)

    # Write each capture to args.out (or args.out + .N)
    if len(captures) == 1:
        with open(args.out, "wb") as f:
            f.write(captures[0])
    else:
        for i, b in enumerate(captures):
            with open(f"{args.out}.{i}", "wb") as f:
                f.write(b)
    print(f"Wrote {len(captures)} capture(s)", flush=True)
    s.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
