import { evalInSteer } from "./fidelity/_shared/steer-probe.mts";

const body = String.raw`
  const list = [];
  let cur = HTMLCanvasElement.prototype;
  while (cur) {
    list.push(cur);
    cur = Object.getPrototypeOf(cur);
  }
  const expected = [HTMLCanvasElement.prototype, HTMLElement.prototype, Element.prototype, Node.prototype, EventTarget.prototype, Object.prototype];
  const equal = [];
  for (let i = 0; i < Math.max(list.length, expected.length); i++) {
    equal.push({
      idx: i,
      actual: Object.prototype.toString.call(list[i]),
      actualCtor: list[i]?.constructor?.name,
      expected: Object.prototype.toString.call(expected[i]),
      expectedCtor: expected[i]?.constructor?.name,
      equal: list[i] === expected[i],
    });
  }
  return { length: list.length, equal };
`;

const r = await evalInSteer({ body, label: "proto-chain-debug", timeoutMs: 30_000 });
console.log(JSON.stringify(r, null, 2));
process.exit(0);
