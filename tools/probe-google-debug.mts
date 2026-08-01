import { Impit } from "impit";

const c = new Impit({ browser: "chrome" });

const r = await c.fetch("https://tls.peet.ws/api/all", { method: "GET" });
const body = await r.text();
const j = JSON.parse(body);
console.log("=== TLS ===");
console.log("ja3:", j?.tls?.ja3);
console.log("ja3_hash:", j?.tls?.ja3_hash);
console.log("ja4:", j?.tls?.ja4);
console.log("peetprint_hash:", j?.tls?.peetprint_hash);
console.log("");
console.log("=== HTTP/2 ===");
console.log("akamai_fingerprint:", j?.http2?.akamai_fingerprint);
console.log("akamai_fingerprint_hash:", j?.http2?.akamai_fingerprint_hash);
console.log("sent_frames count:", (j?.http2?.sent_frames || []).length);
for (const f of j?.http2?.sent_frames || []) {
  console.log("  frame:", JSON.stringify(f).slice(0, 250));
}
console.log("");
console.log("=== Headers ===");
console.log(JSON.stringify(j?.http_version || ""), "method=", j?.method);
const hdrOrder = j?.http2?.sent_frames?.find((f: any) => f.frame_type === "HEADERS")?.headers || [];
console.log("header_order:");
for (const h of hdrOrder) console.log("  ", h.slice(0, 100));

