import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decode, slope, worldAt } from '../build/web/tile.js';
import { pack, unpack } from '../build/web/scene.js';
import { defaults } from '../build/web/style.js';

async function sample(name) {
  return decode(new Blob([await readFile('build/web/examples/' + name + '.tpv')]));
}

test('real snapshots align at the center and include the FTF diagnostics', async () => {
  for (const name of ['alpine', 'wide', 'coast', 'precise']) {
    const tile = await sample(name);
    assert.equal(Object.keys(tile.colors).length, 17);
    assert.equal(tile.fields.elevation.length, tile.size ** 2);
    assert.deepEqual(worldAt(tile, tile.size * (tile.size / 2) + tile.size / 2), { x: tile.x, z: tile.z });
    assert.equal(tile.colors.TERRAIN_REGION.length, tile.size ** 2 * 4);
    assert.ok(tile.names.terrain.length > 0);
    assert.ok(tile.high > tile.low);
  }
});

test('height at the known cliff is sampled in blocks from the filtered cache', async () => {
  const tile = await sample('precise');
  const mid = ((tile.size + 1) * tile.size) / 2;
  assert.deepEqual(worldAt(tile, mid), { x: -4932, z: -1771 });
  assert.ok(Math.abs(tile.fields.elevation[mid] - 441.1927) < 0.02);
  assert.ok(Math.abs(tile.fields.elevation[mid + 1] - 454.0267) < 0.02);
});

test('slope uses actual sample spacing at interior and edge cells', () => {
  const tile = { size: 3, spacing: 4, fields: { elevation: [0, 4, 8, 0, 4, 8, 0, 4, 8] } };
  for (let i = 0; i < 9; i++) assert.equal(slope(tile, i), 45);
});

test('a scene carries both original grids, display and camera without a server', async () => {
  const tile = await sample('coast');
  const view = { focus: [0, 0, 0], distance: 200, yaw: 0.3, pitch: 0.4, mode: 'orbit', fov: 55 };
  const scene = { tile, view, style: defaults, split: 0.42 };
  const single = await unpack(pack(scene));
  assert.equal(single.pinned, undefined);
  assert.deepEqual(single.view, view);
  const dual = await unpack(pack({ ...scene, pinned: await sample('precise') }));
  assert.equal(dual.pinned.x, -4932);
  assert.deepEqual(dual.style, defaults);
  assert.deepEqual(dual.tile.fields.elevation, tile.fields.elevation);
  assert.equal(dual.split, 0.42);
  await assert.rejects(unpack(pack(scene).slice(0, 128)));
});

test('difference layer uses B minus A with a fixed +/-64 block display range', async () => {
  const { difference } = await import('../build/web/tile.js');
  const a = { size: 2, fields: { elevation: [80, 80, 80, 80] } };
  const b = { size: 2, fields: { elevation: [16, 80, 144, 200] } };
  const rgba = difference(a, b);
  assert.ok(rgba[0] < rgba[2]);
  assert.deepEqual([...rgba.slice(4, 8)], [38, 53, 61, 255]);
  assert.ok(rgba[8] > rgba[10]);
  assert.deepEqual(rgba.slice(8, 12), rgba.slice(12, 16));
});

test('the catalog lists every snapshot by metadata and pairs matching grids', async () => {
  const { readdir } = await import('node:fs/promises');
  const dir = 'build/web/examples';
  const items = JSON.parse(await readFile('build/web/examples.json', 'utf8'));
  assert.deepEqual(
    items.map((e) => e.id + '.tpv'),
    (await readdir(dir)).filter((f) => f.endsWith('.tpv')).sort()
  );
  for (const item of items) {
    const t = await sample(item.id);
    assert.ok(item.name.startsWith(t.config.presentation?.presetName || item.id));
    assert.equal(item.spacing, t.spacing);
    assert.equal(item.scale, t.config.terrain?.mountainFeatureScale);
  }
  assert.equal(items.find((e) => e.id === 'alpine').compare, 'wide');
  assert.equal(items.find((e) => e.id === 'wide').compare, 'alpine');
  assert.equal(items.find((e) => e.id === 'precise').compare, undefined);
});

test('old flight scenes keep their perspective pose', async () => {
  const tile = await sample('precise');
  const view = { focus: [5, 8, 1], distance: 40, yaw: 0.21, pitch: -0.1, mode: 'fly', fov: 60 };
  const restored = await unpack(pack({ tile, view, style: defaults, split: 0.5 }));
  assert.deepEqual(restored.view, { ...view, mode: 'orbit' });
});

test('a scene restores cached grids and navigation offline, including a wider neighbor', async () => {
  const { Quadtree } = await import('../build/web/lod.js');
  const tile = await sample('precise');
  const tree = new Quadtree(tile);
  const target = tree.missing(tile.x + 256, tile.z, -1);
  // Use a real compressed snapshot and change only its grid header.
  const { gzipSync, gunzipSync } = await import('node:zlib');
  const raw = gunzipSync(await tile.bytes.arrayBuffer());
  raw.writeInt32BE(target.region.x, 12);
  raw.writeInt32BE(target.region.spacing, 24);
  const second = await decode(new Blob([gzipSync(raw)]));
  tree.insert(target, second);
  const view = { focus: [256, 10, 0], distance: 450, yaw: 0, pitch: 0.5, mode: 'map', fov: 48, fitWidth: 72 };
  const file = pack({ tile, view, extra: tree.save(), style: defaults, split: 0.5, locked: true });
  const scene = await unpack(file);
  assert.equal(scene.locked, true);
  assert.deepEqual(scene.view, view);
  const restored = Quadtree.restore(scene.tile, scene.extra);
  assert.equal(restored.at(tile.x + 256, tile.z, -1).tile.x, second.x);
  assert.equal(restored.count, 2);
  await assert.rejects(unpack(file.slice(0, file.size - 10)));
});
