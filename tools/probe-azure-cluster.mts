/**
 * Investigate the Azure FrontDoor IllegalParameter cluster.
 * Sites: canada.ca, publicbooks.org, legoland.com, vatican.va — all
 * fail with AlertReceived(IllegalParameter) post-TLS-handshake.
 * Hypothesis: same backend (Azure FrontDoor / Akamai-fronted Microsoft).
 * Compare: dig DNS, get cert, check if all share a common SAN host pattern.
 */
import { execSync } from "child_process";

const SITES = [
  "www.legoland.com",
  "www.vatican.va",
  "www.canada.ca",
  "www.publicbooks.org",
];

for (const host of SITES) {
  console.log(`\n=== ${host} ===`);
  try {
    const dig = execSync(`dig +short ${host} 2>&1`).toString().trim();
    console.log(`A records: ${dig.split("\n").join(" ")}`);
  } catch (e) { console.log(`dig failed`); }

  try {
    // Capture cert subject + issuer + SANs (limit output)
    const cert = execSync(
      `echo | openssl s_client -connect ${host}:443 -servername ${host} 2>/dev/null | openssl x509 -noout -subject -issuer -ext subjectAltName 2>&1`,
      { timeout: 8_000 }
    ).toString();
    console.log(cert.slice(0, 800));
  } catch (e) { console.log(`cert capture failed`); }
}
