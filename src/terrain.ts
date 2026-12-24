import * as T from 'three';
import { slope, difference, type Tile } from './tile.js';
import { vertex, fragment } from './shaders.js';

import type { Style } from './style.js';

function surface(tile: Tile) {
  const {
    size: n,
    spacing: s,
    fields: { elevation: h },
  } = tile;
  const xyz = new Float32Array(n * n * 3),
    uv = new Float32Array(n * n * 2);
  const ix = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      xyz[3 * i] = (x - n / 2) * s;
      xyz[3 * i + 1] = h[i];
      xyz[3 * i + 2] = (z - n / 2) * s;
      uv[2 * i] = (x + 0.5) / n;
      uv[2 * i + 1] = (z + 0.5) / n;
      if (x + 1 < n && z + 1 < n) {
        ix[k++] = i;
        ix[k++] = i + n;
        ix[k++] = i + 1;
        ix[k++] = i + 1;
        ix[k++] = i + n;
        ix[k++] = i + n + 1;
      }
    }
  const g = new T.BufferGeometry();
  g.setIndex(new T.BufferAttribute(ix, 1));
  g.setAttribute('position', new T.BufferAttribute(xyz, 3));
  g.setAttribute('uv', new T.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// A sample represents one column. Only emit faces between columns of unequal height.
function columns(tile: Tile) {
  const {
    size: n,
    spacing: s,
    fields: { elevation: h },
  } = tile;
  const xyz = new Float32Array(n * n * 36),
    uv = new Float32Array(n * n * 24),
    ix = new Uint32Array(n * n * 18);
  let v = 0,
    k = 0;
  function quad(i: number, x: number, z: number, dx: number, dz: number, ex: number, ey: number, ez: number) {
    const y = Math.floor(h[i]);
    xyz.set([x, y, z, x + dx, y, z + dz, x + ex, y + ey, z + ez, x + dx + ex, y + ey, z + dz + ez], v * 3);
    for (let p = v; p < v + 4; p++) {
      uv[2 * p] = ((i % n) + 0.5) / n;
      uv[2 * p + 1] = (Math.floor(i / n) + 0.5) / n;
    }
    ix.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], k);
    v += 4;
    k += 6;
  }
  for (let b = 0; b < n; b++)
    for (let a = 0; a < n; a++) {
      const i = b * n + a,
        x = (a - n / 2 - 0.5) * s,
        z = (b - n / 2 - 0.5) * s;
      const y = Math.floor(h[i]);
      quad(i, x, z, 0, s, s, 0, 0);
      if (a + 1 < n) {
        const d = Math.floor(h[i + 1]) - y;
        if (d) quad(i, x + s, z, 0, s, 0, d, 0);
      }
      if (b + 1 < n) {
        const d = Math.floor(h[i + n]) - y;
        if (d) quad(i, x + s, z + s, -s, 0, 0, d, 0);
      }
    }
  const g = new T.BufferGeometry();
  g.setIndex(new T.BufferAttribute(ix.slice(0, k), 1));
  g.setAttribute('position', new T.BufferAttribute(xyz.slice(0, v * 3), 3));
  g.setAttribute('uv', new T.BufferAttribute(uv.slice(0, v * 2), 2));
  return g;
}

function skirt(tile: Tile, blocks: boolean, water: boolean) {
  const {
    size: n,
    spacing: s,
    fields: { elevation: h },
  } = tile;
  const edge: number[] = [];
  for (let i = 0; i < n - 1; i++) edge.push(i);
  for (let i = 0; i < n - 1; i++) edge.push(i * n + n - 1);
  for (let i = n * n - 1; i > n * (n - 1); i--) edge.push(i);
  for (let i = n - 1; i > 0; i--) edge.push(i * n);
  const xyz: number[] = [],
    rgb: number[] = [],
    indices: number[] = [];
  const bottom = tile.low - n * s * 0.025;
  for (let j = 0; j <= edge.length; j++) {
    const i = edge[j % edge.length],
      x = ((i % n) - n / 2) * s,
      z = (Math.floor(i / n) - n / 2) * s;
    const y = water ? Math.max(h[i], tile.fields.water[i]) : h[i];
    const w = blocks ? s * 0.5 : 0;
    const dx = i % n === 0 ? -w : i % n === n - 1 ? w : 0,
      dz = i < n ? -w : i >= n * (n - 1) ? w : 0;
    xyz.push(x + dx, y, z + dz, x + dx, bottom, z + dz);
    const l = 0.35 + (0.28 * (y - tile.low)) / (tile.high - tile.low || 1);
    rgb.push(l * 0.059, l * 0.068, l * 0.073, 0.006, 0.01, 0.014);
    const k = 2 * j;
    if (j) indices.push(k - 2, k, k - 1, k, k + 1, k - 1);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  g.setIndex(indices);
  return g;
}

const ramp = [
  [30, 75, 94],
  [58, 147, 144],
  [178, 203, 139],
  [252, 202, 111],
  [222, 104, 62],
  [124, 46, 49],
];
function slopeColors(tile: Tile) {
  const data = new Uint8Array(tile.size ** 2 * 4);
  for (let i = 0; i < tile.size ** 2; i++) {
    const f = Math.min(4.999, slope(tile, i) / 18),
      j = Math.floor(f);
    for (let c = 0; c < 3; c++)
      data[i * 4 + c] = Math.round(T.MathUtils.lerp(ramp[j][c], ramp[j + 1][c], f - j));
    data[i * 4 + 3] = 255;
  }
  return data;
}

export class Terrain {
  scene = new T.Scene();
  surface: T.Mesh<T.BufferGeometry, T.ShaderMaterial>;
  private lake: T.Mesh<T.BufferGeometry, T.ShaderMaterial>;
  private sides: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  private colors: T.DataTexture;
  private heights: T.DataTexture;
  private mode = '';
  private blocks = false;
  private wet = true;
  private slope?: Uint8Array;
  private smooth: T.BufferGeometry;
  constructor(public tile: Tile) {
    const n = tile.size;
    const data = new Float32Array(n * n * 2);
    for (let i = 0; i < n * n; i++) {
      data[i * 2] = tile.fields.elevation[i];
      data[i * 2 + 1] = tile.fields.water[i];
    }
    this.heights = new T.DataTexture(data, n, n, T.RGFormat, T.FloatType);
    this.heights.needsUpdate = true;
    this.colors = new T.DataTexture(new Uint8Array(n * n * 4), n, n);
    this.colors.needsUpdate = true;
    this.smooth = surface(tile);
    const material = (water: boolean) =>
      new T.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        side: T.DoubleSide,
        uniforms: {
          colors: { value: this.colors },
          heights: { value: this.heights },
          water: { value: water },
          sun: { value: new T.Vector3() },
          stepSize: { value: tile.spacing },
          n: { value: n },
          sea: { value: tile.sea },
          span: { value: n * tile.spacing },
          snow: { value: 0 },
          natural: { value: true },
          contour: { value: false },
          blocks: { value: false },
          shaded: { value: true },
          shadowed: { value: true },
          exaggeration: { value: 1 },
          interval: { value: tile.high - tile.low > 300 ? 50 : 10 },
        },
      });
    this.surface = new T.Mesh(this.smooth, material(false));
    this.lake = new T.Mesh(this.smooth, material(true));
    this.sides = new T.Mesh(
      skirt(tile, false, true),
      new T.MeshBasicMaterial({
        vertexColors: true,
        side: T.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      })
    );
    this.surface.frustumCulled = this.lake.frustumCulled = false;
    this.scene.add(this.surface, this.sides, this.lake);
  }
  style(s: Style, reference?: Tile) {
    const shapeChanged = s.blocks !== this.blocks;
    if (shapeChanged) {
      if (this.blocks) this.surface.geometry.dispose();
      this.blocks = s.blocks;
      this.surface.geometry = s.blocks ? columns(this.tile) : this.smooth;
    }
    const wet = s.mode === 'natural' && s.water;
    if (wet !== this.wet || shapeChanged) {
      this.wet = wet;
      this.sides.geometry.dispose();
      this.sides.geometry = skirt(this.tile, s.blocks, wet);
    }
    if (this.mode !== s.mode) {
      const data =
        s.mode === 'difference' && reference
          ? difference(reference, this.tile)
          : s.mode === 'slope'
            ? (this.slope ??= slopeColors(this.tile))
            : this.tile.colors[s.mode];
      if (data) {
        this.colors.image.data = data;
        this.colors.needsUpdate = true;
      }
      this.mode = s.mode;
    }
    const az = T.MathUtils.degToRad(s.sun),
      el = T.MathUtils.degToRad(s.altitude);
    const natural = s.mode === 'natural';
    this.lake.visible = natural && s.water;
    this.sides.scale.y = s.exaggeration;
    for (const m of [this.surface, this.lake]) {
      const u = m.material.uniforms;
      u.sun.value.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
      u.natural.value = natural;
      u.shaded.value = s.shaded;
      u.shadowed.value = s.shadows && s.shaded;
      u.blocks.value = this.blocks;
      u.exaggeration.value = s.exaggeration;
      u.snow.value = s.snow;
      u.contour.value = s.contour;
    }
  }
  dispose() {
    if (this.blocks) this.surface.geometry.dispose();
    this.smooth.dispose();
    this.heights.dispose();
    this.colors.dispose();
    this.sides.geometry.dispose();
    for (const m of [this.surface, this.lake, this.sides]) m.material.dispose();
  }
}
