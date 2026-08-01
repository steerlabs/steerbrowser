#!/usr/bin/env node
// Patch node_modules/happy-dom for bugs that affect us in production.
// Runs as part of the postinstall hook so `npm install` re-applies the
// patches after happy-dom is freshly extracted.
//
// Fixes:
//
// 1. HTMLParser markup regex consumes `<` greedily inside raw-text
//    elements. The published regex `<([^\s/!>?]+)` does not exclude `<`,
//    so when scanning script/style content like `a<b</script>`, group 1
//    eats `b<`, advancing the regex past the `<` of `</script>`. The
//    closing tag is never matched as group 2, the parser stays in
//    rawText state, and every subsequent `<link>` / `<meta>` / element
//    in the head is dropped. Real-world impact: CNN's 1.5 MB head
//    contains `@media (width<=1359px){...}` inside a CSS block, which
//    silently dropped 8 of 34 `<link>` elements (including
//    `<link rel="canonical">`) and merged two `<style>` blocks into one
//    2 MB blob. Fix: add `<` to the negated character class so group 1
//    stops at the next `<` boundary.
//
// 2. parseRawTextElementContent compares the closing tag name against
//    `this.currentNode.tagName` directly. HTML tagNames are uppercase
//    ("STYLE"), but SVG-namespaced tagNames are lowercase ("style"). When
//    an SVG contains an inline <style> (icons, illustrator exports), the
//    comparison `"STYLE" !== "style"` short-circuits, the parser never
//    exits raw-text mode, and every subsequent element in <body> is
//    swallowed as raw text. Real-world impact: CNN's body has an
//    Illustrator-exported SVG icon containing `<defs><style>…</style>`
//    around byte 212k; without this fix, ~750 KB of body content
//    (including every `<h2>`) is dropped on the floor. Fix: uppercase
//    both sides of the comparison (HTML tag-name matching is
//    ASCII-case-insensitive per HTML5 §13.2.5.6).
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const __filename = url.fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(__filename), '..');
const parserPath = path.join(repoRoot, 'node_modules/happy-dom/lib/html-parser/HTMLParser.js');

if (!fs.existsSync(parserPath)) {
  process.stderr.write(`[patch-happy-dom] ${parserPath} missing; skip\n`);
  process.exit(0);
}

const before = fs.readFileSync(parserPath, 'utf8');

const REGEX_BUGGY = 'const MARKUP_REGEXP = /<([^\\s/!>?]+)|<\\/([^\\s/!>?]+)\\s*>|(<!--)|(-->|--!>)|(<!)|(<\\?)|(\\/>)|(>)/gm;';
const REGEX_FIXED = 'const MARKUP_REGEXP = /<([^\\s/!<>?]+)|<\\/([^\\s/!<>?]+)\\s*>|(<!--)|(-->|--!>)|(<!)|(<\\?)|(\\/>)|(>)/gm;';

const TAGNAME_BUGGY =
  '    parseRawTextElementContent(tagName, text) {\n' +
  '        const upperTagName = StringUtility.asciiUpperCase(tagName);\n' +
  '        if (upperTagName !== this.currentNode[PropertySymbol.tagName]) {\n' +
  '            return;\n' +
  '        }';
const TAGNAME_FIXED =
  '    parseRawTextElementContent(tagName, text) {\n' +
  '        const upperTagName = StringUtility.asciiUpperCase(tagName);\n' +
  '        // SVG-namespaced raw-text elements (e.g. inline <style> inside an\n' +
  '        // <svg>) have a lowercase tagName, while HTML tagNames are uppercase.\n' +
  '        // HTML tag-name matching is ASCII-case-insensitive per the HTML5 spec\n' +
  '        // (§13.2.5.6 "tag name state"), so compare uppercase against\n' +
  '        // uppercase for both namespaces.\n' +
  "        const currentUpper = StringUtility.asciiUpperCase(this.currentNode[PropertySymbol.tagName] || '');\n" +
  '        if (upperTagName !== currentUpper) {\n' +
  '            return;\n' +
  '        }';

let after = before;
let regexApplied = false;
let tagnameApplied = false;

if (after.includes(REGEX_BUGGY)) {
  after = after.replace(REGEX_BUGGY, REGEX_FIXED);
  regexApplied = true;
} else if (!after.includes(REGEX_FIXED)) {
  process.stderr.write(
    '[patch-happy-dom] MARKUP_REGEXP did not match expected shape; ' +
    'happy-dom may have changed upstream — review tools/patch-happy-dom.mjs\n',
  );
  process.exit(1);
}

if (after.includes(TAGNAME_BUGGY)) {
  after = after.replace(TAGNAME_BUGGY, TAGNAME_FIXED);
  tagnameApplied = true;
} else if (!after.includes(TAGNAME_FIXED)) {
  process.stderr.write(
    '[patch-happy-dom] parseRawTextElementContent did not match expected shape; ' +
    'happy-dom may have changed upstream — review tools/patch-happy-dom.mjs\n',
  );
  process.exit(1);
}

if (after !== before) fs.writeFileSync(parserPath, after);

const applied = [
  regexApplied ? 'rawText regex' : null,
  tagnameApplied ? 'SVG tagName comparison' : null,
].filter(Boolean);
if (applied.length === 0) {
  process.stdout.write('[patch-happy-dom] HTMLParser already patched\n');
} else {
  process.stdout.write(`[patch-happy-dom] applied ${applied.join(' + ')}\n`);
}
