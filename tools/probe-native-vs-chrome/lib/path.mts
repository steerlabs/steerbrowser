/**
 * Walk a dot-path into a possibly-nested object/array.
 * Examples:
 *   getPath({a: {b: 1}}, "a.b") -> 1
 *   getPath({xs: [{n: 1}, {n: 2}]}, "xs.length") -> 2
 *   getPath({xs: [{n: 1}, {n: 2}]}, "xs.0.n") -> 1
 *   getPath({xs: [1,2,3]}, "xs[length]") -> 3        // bracket form supported
 *   getPath({}, "a.b") -> undefined                  // missing path → undefined
 *
 * Supports a `.length` suffix on arrays/strings.
 */
export function getPath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  const parts = path
    .replace(/\[([^\]]+)\]/g, ".$1")
    .split(".")
    .filter((p) => p.length > 0);
  let current: unknown = value;
  for (const part of parts) {
    if (current == null) return undefined;
    if (part === "length" && (Array.isArray(current) || typeof current === "string")) {
      return (current as { length: number }).length;
    }
    if (Array.isArray(current) && /^\d+$/.test(part)) {
      current = current[Number(part)];
      continue;
    }
    if (typeof current === "object") {
      current = (current as Record<string, unknown>)[part];
      continue;
    }
    return undefined;
  }
  return current;
}
