// Test the new drainBodyBytes method directly on raw impit.
const { Impit } = await import("impit");
const client = new Impit({ browser: "chrome" });
console.log("about to fetch");
const r = await client.fetch("https://www.example.com/");
console.log(`status=${r.status}`);
console.log("about to drainBodyBytes");
const bytes = await (r as any).drainBodyBytes();
console.log(`bytes len=${(bytes as Uint8Array).byteLength}`);
console.log("done");
