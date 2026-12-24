export interface RequestSpec {
  seed: string;
  x: number;
  z: number;
  size: number;
  spacing: number;
  preset: string | Record<string, unknown>;
}
export interface Tile extends Omit<RequestSpec, 'preset'> {
  preset: string;
  config: Record<string, unknown>;
  sea: number;
  ceiling: number;
  version: string;
  rivers: boolean;
  fields: Record<string, Float32Array>;
  colors: Record<string, Uint8Array>;
  names: Record<string, string[]>;
  bytes: Blob;
  low: number;
  high: number;
}
export async function decode(file: Blob): Promise<Tile> {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 64 * 1024 * 1024) {
      await reader.cancel();
      throw Error('Snapshot exceeds 64 MiB');
    }
    parts.push(value);
  }
  const buf = await new Blob(parts).arrayBuffer();
  const view = new DataView(buf);
  let pos = 0;
  function take(n: number) {
    if (n < 0 || pos + n > buf.byteLength) throw Error('Truncated snapshot');
    pos += n;
    return pos - n;
  }
  function int() {
    return view.getInt32(take(4));
  }
  function real() {
    const f = view.getFloat32(take(4));
    if (!Number.isFinite(f)) throw Error('Invalid measurement');
    return f;
  }
  const decoder = new TextDecoder();
  function text() {
    const len = int();
    return decoder.decode(new Uint8Array(buf, take(len), len));
  }
  function entries<T>(value: () => T) {
    const table: Record<string, T> = Object.create(null);
    const count = int();
    if (count < 0 || count > 128) throw Error('Invalid layer count');
    for (let i = 0; i < count; i++) table[text()] = value();
    return table;
  }
  if (int() !== 0x54505631) throw Error('Expected a TPV1 snapshot');
  const seed = view.getBigInt64(take(8)).toString();
  const x = int(),
    z = int(),
    size = int(),
    spacing = int(),
    sea = real(),
    ceiling = real(),
    rivers = !!view.getUint8(take(1));
  if (size < 16 || size > 512 || spacing < 1 || spacing > 256) throw Error('Invalid grid');
  const version = text(),
    preset = text(),
    config = JSON.parse(text());
  const names = entries(() => {
    const n = int();
    if (n < 0 || n > 65536) throw Error('Invalid palette');
    return Array.from({ length: n }, text);
  });
  const count = size * size;
  const fields = entries(() => {
    const a = new Float32Array(count);
    for (let i = 0; i < count; i++) a[i] = real();
    return a;
  });
  const colors = entries(() => new Uint8Array(buf, take(count * 4), count * 4).slice());
  if (pos !== buf.byteLength || !fields.elevation || !fields.water) throw Error('Incomplete snapshot');
  let low = Infinity,
    high = -Infinity;
  for (const f of fields.elevation) {
    low = Math.min(f, low);
    high = Math.max(f, high);
  }
  return {
    seed,
    x,
    z,
    size,
    spacing,
    sea,
    ceiling,
    rivers,
    version,
    preset,
    config,
    names,
    fields,
    colors,
    bytes: file,
    low,
    high,
  };
}

export function worldAt(t: Tile, i: number) {
  return {
    x: t.x + ((i % t.size) - t.size / 2) * t.spacing,
    z: t.z + (Math.floor(i / t.size) - t.size / 2) * t.spacing,
  };
}

export function slope(t: Tile, i: number) {
  const n = t.size,
    h = t.fields.elevation;
  const x = i % n,
    z = Math.floor(i / n);
  const a = x > 0 ? 1 : 0,
    b = x < n - 1 ? 1 : 0,
    c = z > 0 ? 1 : 0,
    d = z < n - 1 ? 1 : 0;
  const dx = (h[i + b] - h[i - a]) / (a + b),
    dz = (h[i + d * n] - h[i - c * n]) / (c + d);
  return (Math.atan(Math.hypot(dx, dz) / t.spacing) * 180) / Math.PI;
}

/** B minus A, in world blocks. A fixed color scale keeps separate comparisons comparable. */
export function difference(a: Tile, b: Tile) {
  const colors = new Uint8Array(b.size * b.size * 4);
  for (let i = 0; i < b.size * b.size; i++) {
    const delta = b.fields.elevation[i] - a.fields.elevation[i];
    const t = Math.min(1, Math.abs(delta) / 64);
    const offset = i * 4;
    colors[offset] = 38 + t * (delta < 0 ? 37 : 209);
    colors[offset + 1] = 53 + t * (delta < 0 ? 132 : 92);
    colors[offset + 2] = 61 + t * (delta < 0 ? 189 : 21);
    colors[offset + 3] = 255;
  }
  return colors;
}
