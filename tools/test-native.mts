import { getNativeRenderOps, nativeCanvasAvailable, nativeWebGLAvailable } from '../src/fingerprint/native-render.js';

console.log('Attempting to load native addon...');
const ops = getNativeRenderOps();
console.log('Native ops loaded:', ops !== null);
console.log('Canvas available:', nativeCanvasAvailable());
console.log('WebGL available:', nativeWebGLAvailable());
if (ops) {
  console.log('Available ops:', Object.keys(ops).filter(k => typeof ops[k] === 'function'));
}
process.exit(0);
