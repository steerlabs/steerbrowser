/**
 * Test emoji rendering directly with @napi-rs/canvas.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");

// Load system fonts
const fontCount = GlobalFonts.loadSystemFonts();
console.log('System fonts loaded:', fontCount);

// List font families to check for emoji font
const families = GlobalFonts.families;
const emojiFont = families.find((f: any) =>
  f.family.toLowerCase().includes('emoji') ||
  f.family.toLowerCase().includes('color')
);
console.log('Emoji font found:', emojiFont);
console.log('Total font families:', families.length);

// Test emoji rendering
const canvas = createCanvas(200, 60);
const ctx = canvas.getContext('2d');

// Test 1: Basic emoji
ctx.font = '24px Arial';
ctx.fillText('😢', 10, 40);  // The emoji DataDome uses
let imgData = ctx.getImageData(0, 0, 50, 60);
let nonZero = 0;
for (let i = 0; i < imgData.data.length; i += 4) {
  if (imgData.data[i] || imgData.data[i+1] || imgData.data[i+2]) nonZero++;
}
console.log('\nEmoji "😢" with Arial:');
console.log('  Non-zero pixels:', nonZero);

// Test 2: With explicit emoji font
ctx.clearRect(0, 0, 200, 60);
ctx.font = '24px "Apple Color Emoji"';
ctx.fillText('😢', 10, 40);
imgData = ctx.getImageData(0, 0, 50, 60);
nonZero = 0;
for (let i = 0; i < imgData.data.length; i += 4) {
  if (imgData.data[i] || imgData.data[i+1] || imgData.data[i+2]) nonZero++;
}
console.log('\nEmoji "😢" with Apple Color Emoji:');
console.log('  Non-zero pixels:', nonZero);

// Test 3: Using fromCharCode like DataDome does
ctx.clearRect(0, 0, 200, 60);
ctx.font = '14px Arial';
const emojiStr = String.fromCharCode(55357, 56898);
console.log('\nEmoji string:', emojiStr, 'length:', emojiStr.length, 'codePointAt(0):', emojiStr.codePointAt(0)?.toString(16));
ctx.fillText(emojiStr, 10, 40);
imgData = ctx.getImageData(0, 0, 50, 60);
nonZero = 0;
for (let i = 0; i < imgData.data.length; i += 4) {
  if (imgData.data[i] || imgData.data[i+1] || imgData.data[i+2]) nonZero++;
}
console.log('  Non-zero pixels:', nonZero);

// Test 4: Regular text for comparison
ctx.clearRect(0, 0, 200, 60);
ctx.font = '14px Arial';
ctx.fillText('Hello World', 10, 40);
imgData = ctx.getImageData(0, 0, 100, 60);
nonZero = 0;
for (let i = 0; i < imgData.data.length; i += 4) {
  if (imgData.data[i] || imgData.data[i+1] || imgData.data[i+2]) nonZero++;
}
console.log('\nRegular text "Hello World":');
console.log('  Non-zero pixels:', nonZero);

// Test 5: Play symbol
ctx.clearRect(0, 0, 200, 60);
ctx.font = '14px Arial';
const playStr = String.fromCharCode(9654, 65039);
console.log('\nPlay symbol:', playStr, 'codePointAt(0):', playStr.codePointAt(0)?.toString(16));
ctx.fillText(playStr, 10, 40);
imgData = ctx.getImageData(0, 0, 50, 60);
nonZero = 0;
for (let i = 0; i < imgData.data.length; i += 4) {
  if (imgData.data[i] || imgData.data[i+1] || imgData.data[i+2]) nonZero++;
}
console.log('  Non-zero pixels:', nonZero);

process.exit(0);
