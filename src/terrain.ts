import * as T from 'three';
import { slope, difference, type Tile } from './tile.js';
import { vertex, fragment } from './shaders.js';
import { covered, indices, type Patch } from './lod.js';
import type { Style } from './style.js';

function surface(patch: Patch) {
  const { cells, step, uv } = patch,
    stride = cells + 1;
  const xyz = new Float32Array(stride ** 2 * 3);
  for (let z = 0; z < stride; z++)
    for (let x = 0; x < stride; x++) {
      const i = z * stride + x;
      xyz[i * 3] = patch.x + x * step;
      xyz[i * 3 + 1] = patch.elevation[i];
      xyz[i * 3 + 2] = patch.z + z * step;
    }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(xyz, 3));
  g.setAttribute('uv', new T.BufferAttribute(uv, 2));
  g.setAttribute('waterLevel', new T.BufferAttribute(patch.water, 1));
  g.setIndex(new T.BufferAttribute(indices(0, cells), 1));
  g.setAttribute('normal', new T.BufferAttribute(patch.normal, 3));
  return g;
}

function columns(patch: Patch, mask: number) {
  const { cells: n, step: s, elevation: h } = patch,
    stride = n + 1;
  const xyz = new Float32Array(n * n * 36),
    uv = new Float32Array(n * n * 24),
    ix = new Uint32Array(n * n * 18);
  let v = 0,
    k = 0;
  function quad(i: number, x: number, z: number, dx: number, dz: number, ex: number, ey: number, ez: number) {
    const y = Math.floor(h[i]);
    xyz.set([x, y, z, x + dx, y, z + dz, x + ex, y + ey, z + ez, x + dx + ex, y + ey, z + dz + ez], v * 3);
    for (let p = v; p < v + 4; p++) {
      uv[2 * p] = patch.uv[2 * i];
      uv[2 * p + 1] = patch.uv[2 * i + 1];
    }
    ix.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], k);
    v += 4;
    k += 6;
  }
  for (let b = 0; b < n; b++)
    for (let a = 0; a < n; a++) {
      if (covered(mask, a, b, n)) continue;
      const i = b * stride + a,
        x = patch.x + a * s,
        z = patch.z + b * s,
        y = Math.floor(h[i]);
      quad(i, x, z, s, 0, 0, 0, s);
      const right = Math.floor(h[i + 1]) - y,
        down = Math.floor(h[i + stride]) - y;
      if (right) quad(i, x + s, z, 0, s, 0, right, 0);
      if (down) quad(i, x + s, z + s, -s, 0, 0, down, 0);
    }
  const g = new T.BufferGeometry();
  g.setIndex(new T.BufferAttribute(ix.slice(0, k), 1));
  g.setAttribute('position', new T.BufferAttribute(xyz.slice(0, v * 3), 3));
  g.setAttribute('uv', new T.BufferAttribute(uv.slice(0, v * 2), 2));
  return g;
}

function skirt(patch: Patch, low: number, blocks: boolean, water: boolean) {
  const { cells, step: s, elevation: h } = patch,
    n = cells + 1;
  const edge: number[] = [];
  for (let i = 0; i < n - 1; i++) edge.push(i);
  for (let i = 0; i < n - 1; i++) edge.push(i * n + n - 1);
  for (let i = n * n - 1; i > n * (n - 1); i--) edge.push(i);
  for (let i = n - 1; i > 0; i--) edge.push(i * n);
  const xyz: number[] = [],
    rgb: number[] = [],
    indices: number[] = [];
  const bottom = low - cells * s * 0.025;
  for (let j = 0; j <= edge.length; j++) {
    const i = edge[j % edge.length],
      x = patch.x + (i % n) * s,
      z = patch.z + Math.floor(i / n) * s;
    const y = water ? Math.max(h[i], patch.water[i]) : h[i];
    xyz.push(x, blocks ? Math.floor(y) : y, z, x, bottom, z);
    const l = 0.35 + 0.28 * Math.min(1, (y - low) / Math.max(1, cells * s * 0.25));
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
  private sides?: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  private colors: T.DataTexture;
  private heights: T.DataTexture;
  private mode = '';
  private blocks = false;
  private wet = true;
  private slope?: Uint8Array;
  private smooth: T.BufferGeometry;
  private mask = 0;
  constructor(
    public tile: Tile,
    readonly patch: Patch,
    root: Tile,
    outer: boolean
  ) {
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
    this.smooth = surface(patch);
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
          span: { value: root.size * root.spacing },
          snow: { value: 0 },
          natural: { value: true },
          contour: { value: false },
          blocks: { value: false },
          shaded: { value: true },
          shadowed: { value: true },
          exaggeration: { value: 1 },
          interval: { value: root.high - root.low > 300 ? 50 : 10 },
        },
      });
    this.surface = new T.Mesh(this.smooth, material(false));
    this.lake = new T.Mesh(this.smooth, material(true));
    // Both water and vertical exaggeration displace vertices in the shader.
    this.surface.frustumCulled = this.lake.frustumCulled = false;
    this.scene.add(this.surface, this.lake);
    if (!outer) return;
    this.sides = new T.Mesh(
      skirt(patch, tile.low, false, true),
      new T.MeshBasicMaterial({
        vertexColors: true,
        side: T.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      })
    );
    this.scene.add(this.sides);
  }
  // Hide only quadrants whose replacement meshes are ready, for rendering and ray casts.
  cover(mask: number) {
    if (mask === this.mask) return;
    this.mask = mask;
    const index = this.smooth.index!;
    const visible = indices(mask, this.patch.cells);
    index.array.set(visible);
    index.needsUpdate = true;
    this.smooth.setDrawRange(0, visible.length);
    if (this.blocks) this.setShape(true);
  }
  private setShape(blocks: boolean) {
    if (this.blocks) this.surface.geometry.dispose();
    this.blocks = blocks;
    this.surface.geometry = blocks ? columns(this.patch, this.mask) : this.smooth;
  }
  style(s: Style, reference?: Tile) {
    const shapeChanged = s.blocks !== this.blocks;
    if (shapeChanged) this.setShape(s.blocks);
    const wet = s.mode === 'natural' && s.water;
    if (this.sides && (wet !== this.wet || shapeChanged)) {
      this.wet = wet;
      this.sides.geometry.dispose();
      this.sides.geometry = skirt(this.patch, this.tile.low, s.blocks, wet);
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
    if (this.sides) this.sides.scale.y = s.exaggeration;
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
    this.sides?.geometry.dispose();
    this.sides?.material.dispose();
    this.surface.material.dispose();
    this.lake.material.dispose();
  }
}
