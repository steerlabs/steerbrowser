/**
 * Drive the Amazon airpods → first product → reviews flow via the CDP
 * code path on our browser. Instantiates BrowserSession directly with
 * a mocked Durable Object context and uses initializeCdp / navigateCdp
 * / interactCdp / observe — the same call sequence the /cdp HTTP route
 * dispatches to internally.
 */
import type { Env } from "../src/env.js";
import { BrowserSession } from "../src/session/browser-session.js";

class FakeStorage {
  private map = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> { return this.map.get(key) as T | undefined; }
  async put(key: string, value: unknown): Promise<void> { this.map.set(key, value); }
  async delete(key: string): Promise<void> { this.map.delete(key); }
  async deleteAll(): Promise<void> { this.map.clear(); }
  async setAlarm(_t: number): Promise<void> { /* noop */ }
  async getAlarm(): Promise<number | null> { return null; }
  async deleteAlarm(): Promise<void> { /* noop */ }
}

class FakeDoId {
  constructor(private readonly s: string) {}
  toString(): string { return this.s; }
  equals(o: { toString(): string }): boolean { return o.toString() === this.s; }
  readonly name = this.s;
}

const fakeCtx: any = {
  id: new FakeDoId("amazon-flow-session"),
  storage: new FakeStorage(),
  blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
};
const fakeEnv = {
  SESSIONS: {} as any,
  CHROME_SOLVER_URL: undefined,
  PROXY_BRIDGE_URL: undefined,
} satisfies Partial<Env> as unknown as Env;

const session = new BrowserSession(fakeCtx, fakeEnv);

function brief(label: string, extraction: any): void {
  const ext = extraction.extraction ?? extraction;
  console.log(`\n[${label}]`);
  console.log(`  url: ${extraction.url ?? extraction.currentUrl ?? "?"}`);
  console.log(`  title: ${ext.title?.slice(0, 80) ?? "?"}`);
  console.log(`  links=${ext.links?.length ?? 0} forms=${ext.forms?.length ?? 0} interactables=${ext.interactables?.length ?? 0}`);
}

console.log("Step 1: initializeCdp(amazon.com)");
const init = await session.initializeCdp({ url: "https://www.amazon.com/" });
brief("init", init);

console.log("\nStep 2: navigateCdp to /s?k=airpods");
const search = await session.navigateCdp("https://www.amazon.com/s?k=airpods");
brief("search", search);
console.log(`  HTML title contains 'airpods': ${search.title?.toLowerCase().includes("airpods") ?? false}`);

// Find the first product /dp/ link in the search interactables / links list
const productLink: { url: string; text?: string } | null = (() => {
  for (const link of search.links ?? []) {
    const href = link.href ?? link.url;
    if (typeof href === "string" && /\/dp\/[A-Z0-9]{8,12}/i.test(href)) {
      return { url: href, text: link.text ?? "" };
    }
  }
  return null;
})();

if (!productLink) {
  console.log("\n✗ no /dp/ link in search.links — falling back to HTML scan");
  const html = (search as any).html as string | undefined;
  if (html) {
    const m = html.match(/href="(\/[^"]*\/dp\/[A-Z0-9]{8,12}[^"]*)"/i);
    if (m) {
      const abs = new URL(m[1], "https://www.amazon.com").href;
      console.log(`  HTML scan picked: ${abs}`);
      // Use it
      console.log("\nStep 3: navigateCdp to first product (HTML-scan fallback)");
      const product = await session.navigateCdp(abs);
      brief("product", product);
    }
  }
} else {
  console.log(`\n  first product link: ${productLink.text?.slice(0, 60) ?? "(no text)"} → ${productLink.url}`);
  console.log("\nStep 3: navigateCdp to first product");
  const productUrl = new URL(productLink.url, "https://www.amazon.com").href;
  const product = await session.navigateCdp(productUrl);
  brief("product", product);

  // Inspect for reviews on the product page
  const html = (product as any).html as string | undefined;
  if (html) {
    const ratingMatch = html.match(/<span[^>]*data-hook="rating-out-of-text"[^>]*>([^<]+)</);
    const avgStarsMatch = html.match(/<i[^>]*data-hook="average-star-rating"[^>]*>[\s\S]*?<span[^>]*>([^<]+)</);
    const reviewBodyMatch = html.match(/<span[^>]*data-hook="review-body"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/);
    const reviewsLinkMatch = html.match(/href="(\/[^"]*\/product-reviews\/[A-Z0-9]{8,12}[^"]*)"/i);

    console.log("\nStep 4: extract review markers");
    if (avgStarsMatch) console.log(`  avg stars: ${avgStarsMatch[1].trim()}`);
    if (ratingMatch) console.log(`  rating-out-of-text: ${ratingMatch[1].trim()}`);
    if (reviewBodyMatch) {
      const text = reviewBodyMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
      console.log(`  first review snippet: "${text}"`);
    }

    // PDP review bodies live in a lazy-loaded carousel — the initial HTML
    // only carries the rating widget. The /product-reviews/<ASIN>/
    // dedicated page has all review bodies server-rendered, so go there
    // directly using the ASIN we already have.
    const asinMatch = productUrl.match(/\/dp\/([A-Z0-9]{8,12})/i);
    const reviewsUrl = reviewsLinkMatch
      ? new URL(reviewsLinkMatch[1], productUrl).href
      : asinMatch
        ? `https://www.amazon.com/product-reviews/${asinMatch[1]}/`
        : null;

    if (reviewsUrl) {
      console.log(`\nStep 5: navigateCdp to full reviews page → ${reviewsUrl}`);
      const reviews = await session.navigateCdp(reviewsUrl);
      brief("reviews", reviews);
      const rHtml = (reviews as any).html as string | undefined;
      if (rHtml) {
        const stars: string[] = [];
        const bodies: string[] = [];
        const starRe = /data-hook="review-star-rating"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/g;
        const bodyRe = /<span[^>]*data-hook="review-body"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/g;
        let m: RegExpExecArray | null;
        while ((m = starRe.exec(rHtml)) && stars.length < 5) stars.push(m[1].trim());
        while ((m = bodyRe.exec(rHtml)) && bodies.length < 5) {
          const t = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (t.length > 30) bodies.push(t.slice(0, 240));
        }
        console.log(`  stars (${stars.length}): ${JSON.stringify(stars)}`);
        for (const b of bodies) console.log(`  - ${b}`);
      }
    }
  }
}

// Required before process exit when running outside Cloudflare Workers:
// release native-binding TSFNs while the V8 context is still alive.
await session.dispose();
