// Shim for cloudflare: imports when running in Node.js
export function connect() {
  throw new Error("cloudflare:sockets not available in Node.js");
}
export class DurableObject {
  constructor() {}
}
