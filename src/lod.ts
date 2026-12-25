import type { RequestSpec, Tile } from './tile.js';

const border = 12;
const maxSize = 512;
// Enough for four initial grids and one full eight-level refinement path.
export const sampleBudget = 12 * maxSize ** 2;
const maxStep = 256;
const maxCenter = 29_900_000;

export type Region = Pick<RequestSpec, 'x' | 'z' | 'spacing'> & { width: number };
type Source = Pick<RequestSpec, 'seed' | 'preset'>;

// A manual grid must always round-trip exactly, including non-power-of-two presets.
export function resolution(width: number, step: number) {
  const size = width / step;
  return size >= 16 && (size <= maxSize ? size % 2 === 0 : size <= maxSize * 2 && size % 4 === 0);
}

export function splitRequest(spec: RequestSpec): RequestSpec[] {
  if (spec.size <= maxSize) return [spec];
  const size = spec.size / 2,
    offset = (size * spec.spacing) / 2;
  return [0, 1, 2, 3].map((q) => ({
    ...spec,
    size,
    x: spec.x + (q & 1 ? offset : -offset),
    z: spec.z + (q & 2 ? offset : -offset),
  }));
}

export function autoStep(width: number) {
  const ideal = Math.max(1, width / 256);
  let best = 0;
  for (let step = 1; step <= maxStep; step++) {
    if (resolution(width, step) && (!best || Math.abs(step - ideal) < Math.abs(best - ideal))) best = step;
  }
  return best;
}

export function request(region: Region, source: Source): RequestSpec {
  const { x, z, spacing, width } = region;
  // Keep the filter halo outside the displayed core. FilteredChunkCache already
  // supplies a border for exact terrain, where an extra row is particularly costly.
  const margin = spacing === 1 ? 0 : border + 1;
  const size = Math.min(maxSize, Math.max(16, 2 * (Math.ceil(width / (2 * spacing)) + margin)));
  return { x: Math.round(x), z: Math.round(z), spacing, size, seed: source.seed, preset: source.preset };
}

export class Quad {
  children = new Map<number, Quad>();
  used = 0;
  constructor(
    readonly tile: Tile,
    readonly region: Region,
    readonly level: number,
    readonly parent?: Quad,
    readonly quadrant = 0
  ) {}
  get width() {
    return this.region.width;
  }
  contains(x: number, z: number) {
    const d = this.width / 2;
    return x >= this.region.x - d && x < this.region.x + d && z >= this.region.z - d && z < this.region.z + d;
  }
  quadrantAt(x: number, z: number) {
    return Number(x >= this.region.x) + 2 * Number(z >= this.region.z);
  }
  childRegion(q: number): Region {
    const { x, z, spacing, width } = this.region;
    return {
      x: x + ((q & 1 ? 1 : -1) * width) / 4,
      z: z + ((q & 2 ? 1 : -1) * width) / 4,
      width: width / 2,
      spacing: Math.ceil(spacing / 2),
    };
  }
}

export type Target = { parent: Quad; quadrant: number } | { region: Region; level: number };
export function regionFor(target: Target) {
  return 'parent' in target ? target.parent.childRegion(target.quadrant) : target.region;
}

export type SavedQuad = { tile: Tile; region: Region; level: number; parent?: number; quadrant: number };

export class Quadtree {
  readonly root: Quad;
  private nodes = new Set<Quad>();
  private clock = 0;
  private samples = 0;
  constructor(
    tile: Tile,
    private limit = 24,
    readonly split = false
  ) {
    const { x, z, size, spacing } = tile;
    this.root = new Quad(tile, { x, z, width: size * spacing, spacing }, 0);
    this.nodes.add(this.root);
    this.samples = size ** 2;
  }

  get count() {
    return this.nodes.size;
  }
  get span() {
    return this.root.width * (this.split ? 2 : 1);
  }
  get offset() {
    return this.split ? this.root.width / 2 : 0;
  }
  get initial() {
    const { x, z, size, spacing } = this.root.tile;
    return { x: x + this.offset, z: z + this.offset, size: this.split ? size * 2 : size, spacing };
  }

  // Negative levels are progressively wider grids. Neighboring roots at the
  // same level share a lattice anchored on the original snapshot.
  level(width: number) {
    const min = -Math.max(0, Math.floor(Math.log2((maxSize * maxStep) / this.span)));
    return Math.max(
      min,
      Math.min(Math.ceil(Math.log2(this.root.tile.spacing)), Math.round(Math.log2(this.root.width / width)))
    );
  }
  private base(x: number, z: number, level: number) {
    const wanted = Math.min(0, level);
    let best: Quad | undefined;
    for (const node of this.nodes) {
      if (node.parent || !node.contains(x, z)) continue;
      if (node.level === wanted) return node;
      if (!best || Math.abs(node.level - wanted) < Math.abs(best.level - wanted)) best = node;
    }
    return best;
  }

  // Never replace the last view with empty space while its wider grid is loading.
  layer(x: number, z: number, level: number) {
    return this.base(x, z, level)?.level ?? Math.min(0, level);
  }

  missing(x: number, z: number, level: number): Target | undefined {
    const layer = Math.min(0, level);
    if (this.base(x, z, level)?.level === layer) return;
    const { region } = this.root;
    const width = layer === 0 ? region.width : this.span * 2 ** -layer;
    const anchor = layer === 0 ? region : this.initial;
    const cx = anchor.x + Math.floor((x - anchor.x) / width + 0.5) * width;
    const cz = anchor.z + Math.floor((z - anchor.z) / width + 0.5) * width;
    if (Math.max(Math.abs(cx), Math.abs(cz)) > maxCenter) return;
    const spacing =
      layer === 0 ? region.spacing : Math.min(maxStep, Math.ceil(width / Math.min(this.root.tile.size, 256)));
    return { region: { x: cx, z: cz, width, spacing }, level: layer };
  }

  visible(level: number, layer = 0) {
    const selected = new Map<Quad, number>();
    const visit = (node: Quad) => {
      let mask = 0;
      if (node.level < level) for (const q of node.children.keys()) mask |= 1 << q;
      selected.set(node, mask);
      if (mask) for (const child of node.children.values()) visit(child);
    };
    for (const node of this.nodes) if (!node.parent && node.level === layer) visit(node);
    return selected;
  }

  at(x: number, z: number, level: number) {
    let node = this.base(x, z, level);
    if (!node) return;
    while (node.level < level) {
      const child: Quad | undefined = node.children.get(node.quadrantAt(x, z));
      if (!child) break;
      node = child;
    }
    node.used = ++this.clock;
    return node;
  }

  private isInitial(node: Quad) {
    if (node === this.root) return true;
    if (!this.split || node.level !== 0 || node.parent) return false;
    const dx = node.region.x - this.root.region.x,
      dz = node.region.z - this.root.region.z;
    return (dx === 0 || dx === node.width) && (dz === 0 || dz === node.width);
  }

  insert(target: Target, tile: Tile) {
    const region = regionFor(target);
    let node: Quad;
    if ('parent' in target) {
      const { parent, quadrant } = target;
      if (!this.nodes.has(parent) || parent.children.has(quadrant)) return;
      node = new Quad(tile, region, parent.level + 1, parent, quadrant);
      parent.children.set(quadrant, node);
    } else {
      if (this.base(region.x, region.z, target.level)?.level === target.level) return;
      node = new Quad(tile, region, target.level);
    }
    node.used = ++this.clock;
    this.nodes.add(node);
    this.samples += tile.size ** 2;
    while (this.nodes.size > this.limit || this.samples > sampleBudget) {
      let oldest: Quad | undefined;
      for (const item of this.nodes)
        if (
          !this.isInitial(item) &&
          !item.children.size &&
          item !== node &&
          (!oldest || item.used < oldest.used)
        )
          oldest = item;
      if (!oldest) break;
      oldest.parent?.children.delete(oldest.quadrant);
      this.nodes.delete(oldest);
      this.samples -= oldest.tile.size ** 2;
    }
    return node;
  }

  save(): SavedQuad[] {
    const nodes = [...this.nodes];
    return nodes.slice(1).map(({ tile, region, level, parent, quadrant }) => ({
      tile,
      region,
      level,
      quadrant,
      parent: parent ? nodes.indexOf(parent) : undefined,
    }));
  }
  static restore(tile: Tile, extra: SavedQuad[] = [], split = false) {
    const tree = new Quadtree(tile, 24, split);
    const nodes = [tree.root];
    for (const entry of extra) {
      const { tile, region, level, parent, quadrant } = entry;
      if (
        !Number.isInteger(level) ||
        !Number.isFinite(region.width) ||
        region.width <= 0 ||
        region.width > maxSize * maxStep ||
        !Number.isFinite(region.x) ||
        !Number.isFinite(region.z) ||
        tile.seed !== tree.root.tile.seed ||
        region.spacing !== tile.spacing ||
        (parent !== undefined && (!nodes[parent] || quadrant < 0 || quadrant > 3))
      )
        throw Error('Invalid terrain hierarchy');
      const node = tree.insert(
        parent === undefined ? { region, level } : { parent: nodes[parent], quadrant },
        tile
      );
      if (!node) throw Error('Invalid scene tile');
      nodes.push(node);
    }
    return tree;
  }
}

function sameTarget(a: Target, b: Target) {
  if ('parent' in a) return 'parent' in b && a.parent === b.parent && a.quadrant === b.quadrant;
  return 'region' in b && a.level === b.level && a.region.x === b.region.x && a.region.z === b.region.z;
}

// The host runs one generator at a time. Keep the most recent pending click only.
export class Refinements {
  private active?: Target;
  private next?: Target;

  constructor(private load: (target: Target) => Promise<void>) {}

  enqueue(target: Target) {
    if (this.active && sameTarget(this.active, target)) {
      this.next = undefined;
      return;
    }
    this.next = target;
    if (!this.active) return this.drain();
  }

  clear() {
    this.next = undefined;
  }

  private async drain() {
    try {
      while (this.next) {
        this.active = this.next;
        this.next = undefined;
        await this.load(this.active);
      }
    } finally {
      this.active = undefined;
      this.next = undefined;
    }
  }
}

export interface Patch {
  cells: number;
  step: number;
  elevation: Float32Array;
  water: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  x: number;
  z: number;
}

// Odd spacings (e.g. 6 → 3 → 2 → 1) can put display vertices between samples.
// Interpolate only the surface; inspection always resolves a raw grid index.
function read(data: Float32Array, n: number, x: number, z: number) {
  const px = Math.floor(x),
    pz = Math.floor(z),
    i = pz * n + px;
  if (px === x && pz === z) return data[i];
  const right = Math.min(n - 1, px + 1) - px,
    down = pz < n - 1 ? n : 0;
  const u = x - px,
    v = z - pz;
  return (
    (data[i] * (1 - u) + data[i + right] * u) * (1 - v) +
    (data[i + down] * (1 - u) + data[i + down + right] * u) * v
  );
}

export function makePatch(node: Quad, origin: Pick<Region, 'x' | 'z'>, parent?: Patch): Patch {
  const { tile, region, quadrant } = node;
  const cells =
    parent?.cells ?? Math.min(tile.size, Math.max(16, 2 * Math.ceil(region.width / (2 * tile.spacing))));
  const stride = cells + 1,
    step = region.width / cells,
    count = stride ** 2;
  const patch = {
    cells,
    step,
    x: region.x - origin.x - node.width / 2,
    z: region.z - origin.z - node.width / 2,
    elevation: new Float32Array(count),
    water: new Float32Array(count),
    normal: new Float32Array(count * 3),
    uv: new Float32Array(count * 2),
  };
  const n = tile.size;
  const sample = (v: number) => Math.max(0, Math.min(n - 1, n / 2 + v / tile.spacing));
  for (let z = 0; z <= cells; z++) {
    const pz = sample(region.z - tile.z + (z - cells / 2) * step);
    for (let x = 0; x <= cells; x++) {
      const px = sample(region.x - tile.x + (x - cells / 2) * step);
      const i = z * stride + x;
      patch.uv[2 * i] = (px + 0.5) / n;
      patch.uv[2 * i + 1] = (pz + 0.5) / n;
      patch.elevation[i] = read(tile.fields.elevation, n, px, pz);
      patch.water[i] = read(tile.fields.water, n, px, pz);
    }
  }
  const h = patch.elevation;
  for (let z = 0; z <= cells; z++)
    for (let x = 0; x <= cells; x++) {
      const i = z * stride + x;
      const dx = h[i - Number(x > 0)] - h[i + Number(x < cells)];
      const dz = h[i - (z > 0 ? stride : 0)] - h[i + (z < cells ? stride : 0)];
      const dy = 2 * step,
        length = Math.hypot(dx, dy, dz);
      patch.normal[3 * i] = dx / length;
      patch.normal[3 * i + 1] = dy / length;
      patch.normal[3 * i + 2] = dz / length;
    }
  if (parent) stitch(patch, parent, quadrant);
  return patch;
}

function stitch(patch: Patch, parent: Patch, quadrant: number) {
  const { cells } = patch,
    stride = cells + 1;
  const offset = (quadrant & 1 ? cells / 2 : 0) + (quadrant & 2 ? (cells / 2) * stride : 0);
  for (let z = 0; z <= cells; z++)
    for (let x = 0; x <= cells; x++) {
      const edge = Math.min(x, z, cells - x, cells - z);
      if (edge >= 4) continue;
      const i = z * stride + x;
      // Match the diagonal of the parent triangles, including the water surface.
      const corner = offset + (x >> 1) + (z >> 1) * stride;
      const a = corner + (x & 1),
        b = corner + (z & 1) * stride;
      const t = edge / 4,
        mix = t * t * (3 - 2 * t);
      for (const key of ['elevation', 'water'] as const) {
        const coarse = (parent[key][a] + parent[key][b]) * 0.5;
        patch[key][i] = coarse * (1 - mix) + patch[key][i] * mix;
      }
      for (let k = 0; k < 3; k++) {
        const coarse = (parent.normal[3 * a + k] + parent.normal[3 * b + k]) * 0.5;
        patch.normal[3 * i + k] = coarse * (1 - mix) + patch.normal[3 * i + k] * mix;
      }
    }
}

export function covered(mask: number, x: number, z: number, cells: number) {
  const q = Number(x >= cells / 2) + 2 * Number(z >= cells / 2);
  return !!(mask & (1 << q));
}

export function indices(mask: number, cells: number) {
  const stride = cells + 1;
  const data = stride ** 2 > 65536 ? new Uint32Array(cells * cells * 6) : new Uint16Array(cells * cells * 6);
  let k = 0;
  for (let z = 0; z < cells; z++)
    for (let x = 0; x < cells; x++) {
      if (covered(mask, x, z, cells)) continue;
      const i = z * stride + x;
      data[k++] = i;
      data[k++] = i + stride;
      data[k++] = i + 1;
      data[k++] = i + 1;
      data[k++] = i + stride;
      data[k++] = i + stride + 1;
    }
  return data.subarray(0, k);
}

// Share rim vertices in display space only. The first grid keeps its original edge.
export function joinEdges(patch: Patch, edges: Map<string, { patch: Patch; index: number }>) {
  const { cells, step } = patch,
    stride = cells + 1;
  function share(x: number, z: number) {
    const key = patch.x + x * step + ',' + (patch.z + z * step);
    const i = z * stride + x,
      other = edges.get(key);
    if (!other) {
      edges.set(key, { patch, index: i });
      return;
    }
    const { patch: from, index: j } = other;
    patch.elevation[i] = from.elevation[j];
    patch.water[i] = from.water[j];
    for (let k = 0; k < 3; k++) patch.normal[i * 3 + k] = from.normal[j * 3 + k];
  }
  for (let i = 0; i <= cells; i++) {
    share(i, 0);
    share(i, cells);
    if (i > 0 && i < cells) {
      share(0, i);
      share(cells, i);
    }
  }
}
