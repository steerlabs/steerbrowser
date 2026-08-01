import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Cookie parity. The fixture sends `Set-Cookie: fixture_cookie=hello-world`,
 * after which storage.getCookies should expose it. We compare against the
 * reference-side cookie list filtered by name.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "30-storage-cookies",
    description: "Set-Cookie header round-trip: storage.getCookies returns the fixture cookie.",
    category: "storage",
    url: fixtures.url("/set-cookie.html"),
    isolation: "fresh",
    postNavigateWaitMs: 200,
    probes: {
      cookiePresent: {
        description: "fixture_cookie=hello-world present in cookie list",
        source: "cookies",
        networkUrlMatch: "fixture_cookie",
        comparator: "shapeNonEmpty",
        // Native side: storage.getCookies returns "name=value" strings.
        // Reference side: we use cdp Network.getAllCookies and convert to the same shape.
      },
      cookieValueExact: {
        description: "fixture_cookie value matches exactly",
        source: "cookies",
        networkUrlMatch: "fixture_cookie=",
        comparator: "exact",
        // both sides return sorted string array of "name=value"
      },
    },
  };
}
