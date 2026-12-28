export function parsePixelSeed(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 4294967295) throw new Error('随机像素化种子必须为 0 至 4294967295 的整数');
  return value;
}

export function createPixelSeed(previous?: number): number {
  if (previous !== undefined) parsePixelSeed(previous);
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  return seed === previous ? (seed + 1) >>> 0 : seed;
}

interface Raster { width: number; height: number; data: Uint8ClampedArray }

function validateRaster(source: Raster, strength: number): void {
  if (!Number.isInteger(strength) || strength < 1 || strength > 64) throw new Error('打码强度必须为 1 至 64 的整数');
  if (![source.width, source.height].every(value => Number.isInteger(value) && value > 0) || source.data.length !== source.width * source.height * 4) throw new Error('打码采样图片尺寸或像素数据无效');
}

export function randomPixelationSamples(source: Raster, strength: number, seed: number) {
  parsePixelSeed(seed);
  validateRaster(source, strength);
  const width = Math.ceil(source.width / strength), height = Math.ceil(source.height / strength);
  const data = new Uint8ClampedArray(width * height * 4);
  // Mulberry32 and pixel-center cell partitions are part of the v13 raster contract.
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ state >>> 15, state | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
  for (let row = 0; row < height; row++) {
    const top = Math.ceil(row * source.height / height - 0.5), bottom = Math.ceil((row + 1) * source.height / height - 0.5);
    for (let column = 0; column < width; column++) {
      const left = Math.ceil(column * source.width / width - 0.5), right = Math.ceil((column + 1) * source.width / width - 0.5);
      const x = left + Math.floor(random() * (right - left)), y = top + Math.floor(random() * (bottom - top));
      const offset = (y * source.width + x) * 4;
      const target = (row * width + column) * 4;
      for (let channel = 0; channel < 4; channel++) data[target + channel] = source.data[offset + channel];
    }
  }
  return { width, height, data };
}

export function meanBlur(source: Raster, radius: number) {
  validateRaster(source, radius);
  const { width, height, data: input } = source, data = new Uint8ClampedArray(input.length);
  const sums = new Float64Array(width * 4), count = (radius * 2 + 1) ** 2;
  // Keep exact premultiplied integer sums; normalize only after both axes.
  function accumulateRow(row: number, sign: 1 | -1): void {
    const base = Math.max(0, Math.min(height - 1, row)) * width * 4;
    let red = 0, green = 0, blue = 0, alpha = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const offset = base + Math.max(0, Math.min(width - 1, dx)) * 4, a = input[offset + 3];
      red += input[offset] * a; green += input[offset + 1] * a; blue += input[offset + 2] * a; alpha += a;
    }
    for (let x = 0; x < width; x++) {
      const target = x * 4;
      sums[target] += sign * red; sums[target + 1] += sign * green;
      sums[target + 2] += sign * blue; sums[target + 3] += sign * alpha;
      const left = base + Math.max(0, x - radius) * 4, right = base + Math.min(width - 1, x + radius + 1) * 4;
      const oldAlpha = input[left + 3], newAlpha = input[right + 3];
      red += input[right] * newAlpha - input[left] * oldAlpha;
      green += input[right + 1] * newAlpha - input[left + 1] * oldAlpha;
      blue += input[right + 2] * newAlpha - input[left + 2] * oldAlpha;
      alpha += newAlpha - oldAlpha;
    }
  }
  for (let row = -radius; row < radius; row++) accumulateRow(row, 1);
  for (let y = 0; y < height; y++) {
    accumulateRow(y + radius, 1);
    for (let x = 0; x < width; x++) {
      const column = x * 4, target = (y * width + x) * 4, alpha = sums[column + 3];
      data[target + 3] = Math.round(alpha / count);
      if (data[target + 3]) for (let channel = 0; channel < 3; channel++) data[target + channel] = Math.round(sums[column + channel] / alpha);
    }
    accumulateRow(y - radius, -1);
  }
  return { width, height, data };
}
