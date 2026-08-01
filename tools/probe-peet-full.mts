/**
 * Dump FULL tls.peet.ws/api/all JSON for deep wire diff against
 * Chrome 147 reference captures.
 */
const mod: any = await import("impit");
const Impit = mod.Impit ?? mod.default?.Impit;
const client = new Impit({ browser: "chrome" });
const res: any = await client.fetch("https://tls.peet.ws/api/all", {
  method: "GET",
  redirect: "follow",
});
const text = new TextDecoder().decode(await res.arrayBuffer());
const j = JSON.parse(text);

console.log("=== TLS ===");
console.log("JA3:", j.tls?.ja3);
console.log("JA3 hash:", j.tls?.ja3_hash);
console.log("JA4:", j.tls?.ja4);
console.log("JA4_r:", j.tls?.ja4_r);
console.log("peetprint:", j.tls?.peetprint);
console.log("peetprint hash:", j.tls?.peetprint_hash);
console.log("\n=== TLS extensions (wire order) ===");
for (const ext of j.tls?.extensions ?? []) {
  console.log(`- ${ext.name}`);
}
console.log("\n=== Ciphers (wire order) ===");
for (const c of j.tls?.ciphers ?? []) console.log(`- ${c}`);
console.log("\n=== HTTP/2 ===");
console.log("Akamai fingerprint:", j.http2?.akamai_fingerprint);
console.log("sent_frames:");
for (const f of j.http2?.sent_frames ?? []) {
  console.log(JSON.stringify(f));
}
