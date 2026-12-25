import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoStep, resolution, indices, makePatch, Quadtree, Refinements, request } from '../build/web/lod.js';

const cells = 128,
  stride = cells + 1;
function overview(x, z) {
  const snap = (v) => Math.round(v / cells) * cells;
  return { x: snap(x), z: snap(z), width: 32768, spacing: 256 };
}
const source = { seed: '-9223372036854775808', preset: 'tall' };
function sample(region, height = 0) {
  const spec = request(region, source);
  if (region.width === 32768) spec.size = cells;
  const count = spec.size ** 2;
  return {
    ...spec,
    fields: {
      elevation: new Float32Array(count).fill(height),
      water: new Float32Array(count).fill(height + 10),
    },
  };
}
function child(tree, parent, quadrant, height) {
  return tree.insert({ parent, quadrant }, sample(parent.childRegion(quadrant), height));
}

test('a single path refines 32k down to aligned 128-block grids, including negative coordinates', () => {
  const tree = new Quadtree(sample(overview(-4932, -1771)));
  let node = tree.root;
  const x = -4932,
    z = -1771;
  assert.equal(node.width, 32768);
  for (let level = 1; level <= 8; level++) {
    const q = node.quadrantAt(x, z);
    const next = child(tree, node, q);
    assert.equal(node.children.size, 1);
    assert.equal(next.tile.spacing, 256 / 2 ** level);
    assert.equal(next.tile.size, level === 8 ? 128 : 154);
    assert.equal(next.tile.seed, source.seed);
    assert.equal(next.tile.preset, source.preset);
    assert.equal(tree.at(x, z, level), next);
    assert.equal(tree.at(x, z, level - 1), node);
    assert.equal(tree.level(next.width), level);
    node = next;
  }
  assert.equal(Math.abs(node.tile.x - 64) % 64, 0);
  assert.equal(Math.abs(node.tile.z - 64) % 64, 0);
  assert.equal(tree.visible(0).get(tree.root), 0);
  assert.equal(tree.visible(8).size, 9);
  assert.equal(tree.at(x, z, 8), node);
});

test('each child replaces only its own quadrant and zooming out restores the full parent', () => {
  const tree = new Quadtree(sample(overview(0, 0)));
  const a = child(tree, tree.root, 0);
  const b = child(tree, tree.root, 3);
  const visible = tree.visible(1);
  assert.equal(visible.get(tree.root), 9);
  assert.equal(visible.get(a), 0);
  assert.equal(visible.get(b), 0);
  const remaining = indices(9, cells);
  assert.equal(remaining.length, cells * cells * 3);
  for (let i = 0; i < remaining.length; i += 6) {
    const x = remaining[i] % stride,
      z = Math.floor(remaining[i] / stride);
    assert.notEqual(x < 64, z < 64);
  }
  assert.equal(indices(15, cells).length, 0);
  assert.equal(indices(tree.visible(0).get(tree.root), cells).length, cells * cells * 6);
  assert.equal(tree.at(-1, 0, 1), tree.root);
  assert.equal(tree.at(0, 0, 1), b);
});

test('display edges match the parent triangles across multiple levels without editing the samples', () => {
  const tree = new Quadtree(sample(overview(0, 0)));
  let node = tree.root;
  for (const field of Object.values(node.tile.fields)) for (let i = 0; i < field.length; i++) field[i] = i % 93;
  let patch = makePatch(node, node.tile);
  for (const q of [0, 1, 2, 3, 1, 0, 3, 2]) {
    node = child(tree, node, q, 500);
    const next = makePatch(node, tree.root.tile, patch);
    for (const key of ['elevation', 'water']) {
      const offset = (q & 1 ? 64 : 0) + (q & 2 ? 64 * stride : 0);
      for (let i = 0; i <= cells; i++) {
        for (const [start, delta, idx] of [
          [0, 1, i],
          [0, stride, i * stride],
          [64 * stride, 1, cells * stride + i],
          [64, stride, i * stride + cells],
        ]) {
          const j = offset + start + Math.floor(i / 2) * delta;
          const expected = i % 2 ? (patch[key][j] + patch[key][j + delta]) / 2 : patch[key][j];
          assert.ok(Math.abs(next[key][idx] - expected) < 0.0001);
        }
      }
      assert.ok(next[key].every(Number.isFinite));
      assert.equal(next[key][64 * stride + 64], key === 'water' ? 510 : 500);
    }
    assert.ok(next.normal.every(Number.isFinite));
    assert.ok(node.tile.fields.elevation.every((v) => v === 500));
    patch = next;
  }
});

test('cache eviction keeps the active path and discards a stale response for an evicted leaf', () => {
  const tree = new Quadtree(sample(overview(0, 0)), 4);
  const a = child(tree, tree.root, 0);
  const b = child(tree, tree.root, 1);
  const c = child(tree, a, 0);
  tree.at(-10_000, -10_000, 2);
  const d = child(tree, tree.root, 2);
  assert.equal(tree.visible(8).size, 4);
  assert.equal(tree.root.children.has(1), false);
  assert.equal(child(tree, b, 1), undefined);
  assert.equal(tree.at(-10_000, -10_000, 2), c);
  assert.equal(tree.at(-100, 100, 2), d);
});

test('manual refinement runs one job at a time, deduplicates clicks and drops obsolete queued work', async () => {
  const parent = new Quadtree(sample(overview(0, 0))).root;
  const calls = [];
  const queue = new Refinements(async ({ quadrant }) => {
    calls.push(quadrant);
    await Promise.resolve();
  });
  const click = (quadrant) => queue.enqueue({ parent, quadrant });
  const job = click(1);
  click(1);
  click(2);
  click(3);
  assert.deepEqual(calls, [1]);
  await job;
  assert.deepEqual(calls, [1, 3]);
  const next = click(2);
  click(1);
  queue.clear();
  await next;
  assert.deepEqual(calls, [1, 3, 2]);
});

test('automatic and explicit spacing keep exact extents', () => {
  for (const [width, step] of [
    [128, 1],
    [2048, 8],
    [65536, 256],
    [131072, 256],
  ]) {
    assert.equal(autoStep(width), step);
    assert.ok(resolution(width, step));
  }
  assert.ok(resolution(2304, 6));
  assert.ok(!resolution(2304, 5));
  assert.ok(!resolution(2304, 1));
  assert.ok(indices(0, 384) instanceof Uint32Array);
});
test('a snapshot with a non-binary grid step refines to one block without shifting world coordinates', () => {
  const root = sample({ x: -333, z: 129, width: 2304, spacing: 6 });
  root.size = 384;
  const tree = new Quadtree(root);
  let node = tree.root,
    patch = makePatch(node, root);
  assert.equal(node.width, 2304);
  assert.equal(patch.cells, 384);
  for (const step of [3, 2, 1]) {
    node = child(tree, node, 2);
    patch = makePatch(node, root, patch);
    assert.equal(node.tile.spacing, step);
    assert.equal(patch.x, -1152);
    assert.equal(patch.z + node.width, 1152);
    assert.ok(patch.normal.every(Number.isFinite));
  }
});
test('wider grids and lateral roots coexist with the original and survive a cache round trip', () => {
  const root = sample(overview(0, 0));
  const tree = new Quadtree(root);
  const old = child(tree, tree.root, 0);
  const outer = tree.missing(0, 0, -1);
  const next = tree.missing(-32768, 0, 0);
  assert.equal(outer.region.width, 65536);
  assert.equal(next.region.x, -32768);
  assert.equal(tree.layer(0, 0, -1), 0);
  const wide = tree.insert(outer, sample(outer.region));
  const neighbor = tree.insert(next, sample(next.region));
  assert.equal(tree.missing(-32768, 0, 0), undefined);
  assert.equal(tree.at(0, 0, -1), wide);
  assert.equal(tree.at(-1, -1, 1), old);
  assert.equal(tree.at(-16384.1, 0, 0), neighbor);
  assert.equal(tree.at(-16384, 0, 0), tree.root);
  assert.equal(tree.at(-90000, 0, 0), undefined);
  assert.equal(tree.visible(0).size, 2);
  const restored = Quadtree.restore(root, tree.save());
  assert.equal(restored.count, 4);
  assert.equal(restored.at(-1, -1, 1).tile, old.tile);
  assert.equal(restored.at(-32768, 0, 0).tile, neighbor.tile);
  assert.equal(restored.at(0, 0, -1).tile, wide.tile);
});

test('a 768² grid splits into four exact quadrants and remains centered after reopening', async () => {
  const { splitRequest, joinEdges } = await import('../build/web/lod.js');
  const specs = splitRequest({ ...source, x: 6416, z: 15600, size: 768, spacing: 3 });
  assert.deepEqual(
    specs.map(({ x, z, size }) => [x, z, size]),
    [
      [5840, 15024, 384],
      [6992, 15024, 384],
      [5840, 16176, 384],
      [6992, 16176, 384],
    ]
  );
  const tiles = specs.map((spec, i) => ({ ...sample({ ...spec, width: 1152 }, i), ...spec }));
  const tree = new Quadtree(tiles[0], 24, true);
  for (const tile of tiles.slice(1)) {
    const { x, z, spacing } = tile;
    tree.insert({ level: 0, region: { x, z, spacing, width: 1152 } }, tile);
  }
  const restored = Quadtree.restore(tiles[0], tree.save(), true);
  assert.equal(restored.span, 2304);
  assert.deepEqual(restored.initial, { x: 6416, z: 15600, size: 768, spacing: 3 });
  const edges = new Map();
  const [nw, ne, sw, se] = [...restored.visible(0).keys()].map((node) => {
    const patch = makePatch(node, tiles[0]);
    joinEdges(patch, edges);
    return patch;
  });
  for (let i = 0; i <= 384; i++) {
    assert.equal(nw.elevation[i * 385 + 384], ne.elevation[i * 385]);
    assert.equal(nw.water[384 * 385 + i], sw.water[i]);
    assert.equal(sw.water[i * 385 + 384], se.water[i * 385]);
  }
  assert.equal(tiles[1].fields.elevation[0], 1);
});
