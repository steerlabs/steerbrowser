/**
 * Check happy-dom window.FormData identity vs node native.
 */
import { GlobalWindow } from "happy-dom";

const window: any = new GlobalWindow({ url: "https://x.local/" });

console.log("window.FormData === globalThis.FormData?", window.FormData === globalThis.FormData);
console.log("window.FormData proto own symbols:", Object.getOwnPropertySymbols(window.FormData.prototype).map(s => s.description));
console.log("globalThis.FormData proto own symbols:", Object.getOwnPropertySymbols(globalThis.FormData.prototype).map(s => s.description));
console.log("window.FormData.toString slice:", String(window.FormData).slice(0, 100));
console.log("globalThis.FormData.toString slice:", String(globalThis.FormData).slice(0, 100));
