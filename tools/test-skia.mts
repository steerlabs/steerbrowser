import { skiaCanvasAvailable, createSkiaCanvas2DContext, skiaCanvasToDataURL } from '../src/fingerprint/skia-canvas2d.js';

console.log('Skia available:', skiaCanvasAvailable());

if (skiaCanvasAvailable()) {
  // Create a fake DOM canvas element
  const fakeCanvas = {
    width: 200,
    height: 100,
    getAttribute: (name: string) => name === 'width' ? '200' : name === 'height' ? '100' : null,
  };

  const fakeWindow = {
    ImageData: class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
  };

  try {
    const ctx = createSkiaCanvas2DContext(fakeWindow, fakeCanvas);
    console.log('Context created:', typeof ctx);

    // Draw something
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(10, 10, 50, 50);
    ctx.fillStyle = '#0000ff';
    ctx.font = '14px Arial';
    ctx.fillText('Hello DataDome', 20, 80);

    // Get data URL
    const dataUrl = skiaCanvasToDataURL(fakeCanvas);
    console.log('Data URL:', dataUrl?.substring(0, 80) + '...');
    console.log('Data URL length:', dataUrl?.length);

    // Get image data
    const imageData = ctx.getImageData(0, 0, 200, 100);
    console.log('ImageData:', imageData.width, 'x', imageData.height, 'data length:', imageData.data?.length);

    // Check that pixels are non-zero
    let nonZero = 0;
    for (let i = 0; i < imageData.data.length; i += 4) {
      if (imageData.data[i] || imageData.data[i+1] || imageData.data[i+2]) nonZero++;
    }
    console.log('Non-zero pixels:', nonZero, 'of', imageData.data.length / 4);
  } catch(e: any) {
    console.error('Error:', e.message);
    console.error(e.stack);
  }
}

process.exit(0);
