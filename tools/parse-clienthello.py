"""
Parse a captured TLS ClientHello (raw bytes from a TCP recv) and print
the structured parts: pseudo-headers (TLS record), handshake type,
client_random, cipher suites, compression methods, and the full
extension list with raw byte offsets and contents.

Run as:
  python3 tools/parse-clienthello.py /tmp/clienthello-real.bin
  python3 tools/parse-clienthello.py /tmp/clienthello-ours.bin
"""
import sys
import struct


# Extension type → name (RFC 8446 + IANA registry, plus a few Chrome-y ones)
EXT_NAMES = {
    0: "server_name",
    1: "max_fragment_length",
    5: "status_request",
    10: "supported_groups",
    11: "ec_point_formats",
    13: "signature_algorithms",
    14: "use_srtp",
    16: "application_layer_protocol_negotiation",
    17: "status_request_v2",
    18: "signed_certificate_timestamp",
    19: "client_certificate_type",
    21: "padding",
    22: "encrypt_then_mac",
    23: "extended_master_secret",
    27: "compress_certificate",
    28: "record_size_limit",
    34: "delegated_credentials",
    35: "session_ticket",
    41: "pre_shared_key",
    42: "early_data",
    43: "supported_versions",
    44: "cookie",
    45: "psk_key_exchange_modes",
    47: "certificate_authorities",
    49: "post_handshake_auth",
    50: "signature_algorithms_cert",
    51: "key_share",
    17513: "application_settings_old",  # ALPS old codepoint (0x4469)
    17613: "application_settings_new",  # ALPS new codepoint (0x44CD)
    27374: "padding_old",
    34002: "next_protocol_negotiation",
    65037: "encrypted_client_hello",  # ECH (0xfe0d)
    65281: "renegotiation_info",
}


def is_grease(value: int) -> bool:
    """RFC 8701 GREASE values: 0x0a0a, 0x1a1a, 0x2a2a, ... 0xfafa."""
    if value & 0x0F0F != 0x0A0A:
        return False
    high = (value >> 8) & 0xFF
    low = value & 0xFF
    return high == low


def ext_name(ty: int) -> str:
    if is_grease(ty):
        return f"GREASE(0x{ty:04x})"
    return EXT_NAMES.get(ty, f"unknown(0x{ty:04x}={ty})")


def hex_preview(b: bytes, n: int = 64) -> str:
    s = b[:n].hex()
    return s + (" …" if len(b) > n else "")


def parse_clienthello(buf: bytes) -> None:
    if len(buf) < 5:
        print(f"[short, only {len(buf)}B]")
        return

    # TLS record: type (1) + version (2) + length (2)
    rec_type = buf[0]
    rec_ver = struct.unpack(">H", buf[1:3])[0]
    rec_len = struct.unpack(">H", buf[3:5])[0]
    print(f"TLS record: type={rec_type} (22=Handshake) version=0x{rec_ver:04x} length={rec_len}")

    if rec_type != 22:
        print("  ← not a Handshake record; raw bytes:")
        print("  " + buf[:64].hex())
        return

    # Handshake: type (1) + length (3)
    hs_type = buf[5]
    hs_len = struct.unpack(">I", b"\x00" + buf[6:9])[0]
    print(f"Handshake: type={hs_type} (1=ClientHello) length={hs_len}")
    if hs_type != 1:
        return

    # ClientHello body starts at offset 9
    p = 9
    legacy_ver = struct.unpack(">H", buf[p:p+2])[0]; p += 2
    print(f"  legacy_version: 0x{legacy_ver:04x}")
    client_random = buf[p:p+32]; p += 32
    print(f"  client_random: {client_random.hex()}")
    sid_len = buf[p]; p += 1
    sid = buf[p:p+sid_len]; p += sid_len
    print(f"  session_id ({sid_len}B): {sid.hex()}")
    csu_len = struct.unpack(">H", buf[p:p+2])[0]; p += 2
    suites_raw = buf[p:p+csu_len]; p += csu_len
    suites = [struct.unpack(">H", suites_raw[i:i+2])[0] for i in range(0, csu_len, 2)]
    print(f"  cipher_suites ({csu_len // 2}):")
    for cs in suites:
        marker = " [GREASE]" if is_grease(cs) else ""
        print(f"    0x{cs:04x}{marker}")
    cm_len = buf[p]; p += 1
    cm = buf[p:p+cm_len]; p += cm_len
    print(f"  compression_methods: {cm.hex()}")

    if p >= len(buf) or p + 2 > len(buf):
        print(f"  (no extensions, ended at offset {p})")
        return
    ext_total = struct.unpack(">H", buf[p:p+2])[0]; p += 2
    print(f"  extensions_total: {ext_total}B")
    print(f"  extensions:")
    extensions: list[tuple[int, bytes]] = []
    end = p + ext_total
    while p < end - 4:
        ety = struct.unpack(">H", buf[p:p+2])[0]; p += 2
        elen = struct.unpack(">H", buf[p:p+2])[0]; p += 2
        edata = buf[p:p+elen]; p += elen
        extensions.append((ety, edata))
        name = ext_name(ety)
        # Try to parse a few specific ones
        body_str = ""
        if ety == 0:  # server_name
            try:
                snlen = struct.unpack(">H", edata[0:2])[0]
                ntype = edata[2]
                hlen = struct.unpack(">H", edata[3:5])[0]
                host = edata[5:5+hlen].decode("ascii", "replace")
                body_str = f" [{host}]"
            except Exception:
                pass
        elif ety == 16:  # ALPN
            alpns = []
            i = 2
            while i < len(edata):
                ln = edata[i]; i += 1
                alpns.append(edata[i:i+ln].decode("ascii", "replace"))
                i += ln
            body_str = f" [{', '.join(alpns)}]"
        elif ety == 43:  # supported_versions
            ln = edata[0]
            vs = []
            for k in range(0, ln, 2):
                v = struct.unpack(">H", edata[1+k:1+k+2])[0]
                if is_grease(v):
                    vs.append(f"GREASE(0x{v:04x})")
                else:
                    vs.append(f"0x{v:04x}")
            body_str = f" [{', '.join(vs)}]"
        elif ety == 51:  # key_share
            try:
                total_ks = struct.unpack(">H", edata[0:2])[0]
                groups = []
                i = 2
                while i < len(edata):
                    g = struct.unpack(">H", edata[i:i+2])[0]
                    klen = struct.unpack(">H", edata[i+2:i+4])[0]
                    if is_grease(g):
                        groups.append(f"GREASE(0x{g:04x},klen={klen})")
                    else:
                        groups.append(f"0x{g:04x}(klen={klen})")
                    i += 4 + klen
                body_str = f" [{', '.join(groups)}]"
            except Exception:
                pass
        elif ety == 13:  # signature_algorithms
            try:
                ln = struct.unpack(">H", edata[0:2])[0]
                algs = []
                for k in range(0, ln, 2):
                    a = struct.unpack(">H", edata[2+k:2+k+2])[0]
                    algs.append(f"0x{a:04x}")
                body_str = f" [{', '.join(algs)}]"
            except Exception:
                pass
        elif ety == 17613 or ety == 17513:  # ALPS
            try:
                # ALPS body: 2-byte total length + N x { 1-byte alpn_id_len + bytes }
                ln = struct.unpack(">H", edata[0:2])[0]
                alpn_ids = []
                i = 2
                while i < 2 + ln:
                    alen = edata[i]; i += 1
                    alpn_ids.append(edata[i:i+alen].decode("ascii", "replace"))
                    i += alen
                body_str = f" [{', '.join(alpn_ids)}]"
            except Exception:
                body_str = f" [hex={edata.hex()[:40]}]"
        elif ety == 65037:  # ECH
            body_str = f" [{len(edata)}B GREASE/inner]"
        elif ety == 27:  # compress_certificate
            try:
                ln = edata[0]
                algs = []
                for k in range(0, ln, 2):
                    a = struct.unpack(">H", edata[1+k:1+k+2])[0]
                    algs.append({1:"zlib",2:"brotli",3:"zstd"}.get(a, f"0x{a:04x}"))
                body_str = f" [{', '.join(algs)}]"
            except Exception:
                pass
        else:
            body_str = f" [{len(edata)}B]"

        print(f"    0x{ety:04x} {name}{body_str}")

    # Summary line: GREASE positions and extension order
    print(f"\nExtension order (raw):")
    print("  " + ", ".join(ext_name(e) for e, _ in extensions))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: parse-clienthello.py <bytes-file>", file=sys.stderr)
        sys.exit(2)
    with open(sys.argv[1], "rb") as f:
        buf = f.read()
    print(f"=== {sys.argv[1]} ({len(buf)}B total) ===\n")
    parse_clienthello(buf)
