// Single shared 1s interval driving every live-ticking time in the app.

const subscribers = new Set();
let interval = 0;

export function onTick(fn) {
  subscribers.add(fn);
  if (!interval) {
    interval = setInterval(() => {
      const now = Date.now();
      for (const sub of subscribers) sub(now);
    }, 1000);
  }
  return () => subscribers.delete(fn);
}
