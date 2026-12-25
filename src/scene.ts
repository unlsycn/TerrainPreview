import { decode, type Tile } from './tile.js';
import { defaults, type Style } from './style.js';
import type { Pose } from './view.js';
import { sampleBudget, type SavedQuad } from './lod.js';

export type Scene = {
  tile: Tile;
  pinned?: Tile;
  view: Pose;
  style: Style;
  split: number;
  extra?: SavedQuad[];
  locked?: boolean;
  mosaic?: boolean;
};
const single = 0x54505331,
  multi = 0x54505332;
export function pack({ tile, pinned, view, style, split, extra = [], locked, mosaic }: Scene) {
  const tiles = extra.map(({ tile, ...entry }) => ({ ...entry, length: tile.bytes.size }));
  const info = new TextEncoder().encode(
    JSON.stringify({ view, style, split, locked, mosaic, tiles, pinnedLength: pinned?.bytes.size ?? 0 })
  );
  const header = new DataView(new ArrayBuffer(12));
  header.setUint32(0, tiles.length ? multi : single);
  header.setUint32(4, info.length);
  header.setUint32(8, tile.bytes.size);
  return new Blob([header, info, tile.bytes, pinned?.bytes ?? '', ...extra.map((entry) => entry.tile.bytes)], {
    type: 'application/octet-stream',
  });
}
export async function unpack(file: Blob): Promise<Scene> {
  const h = new DataView(await file.slice(0, 12).arrayBuffer());
  const start = 12 + h.getUint32(4),
    end = start + h.getUint32(8);
  const signature = h.getUint32(0);
  if (![single, multi].includes(signature) || start > 32768 || end > file.size)
    throw Error('Invalid terrain scene');
  const { view, style, split, locked, mosaic, tiles, pinnedLength } = JSON.parse(
    await file.slice(12, start).text()
  );
  // Older TPS files stored free look as a separate perspective mode.
  if (view.mode === 'fly') view.mode = 'orbit';
  const shapeOK = Object.entries(defaults).every(([key, v]) => typeof style[key] === typeof v);
  if (
    !shapeOK ||
    (view.fitWidth !== undefined && (!Number.isFinite(view.fitWidth) || view.fitWidth <= 0)) ||
    !['orbit', 'map'].includes(view.mode) ||
    !Array.isArray(view.focus) ||
    view.focus.length !== 3 ||
    ![
      view.distance,
      view.fov,
      view.yaw,
      view.pitch,
      split,
      ...view.focus,
      ...Object.values(style).filter((t) => typeof t === 'number'),
    ].every(Number.isFinite) ||
    view.distance <= 0 ||
    view.fov < 15 ||
    view.fov > 120 ||
    split < 0 ||
    split > 1 ||
    style.exaggeration <= 0
  )
    throw Error('Invalid camera or style');
  const tile = await decode(file.slice(start, end));
  const pinEnd = signature === single ? file.size : end + pinnedLength;
  const pinned = pinEnd === end ? undefined : await decode(file.slice(end, pinEnd));
  const extra: SavedQuad[] = [];
  if (signature === multi) {
    if (!Array.isArray(tiles) || tiles.length > 23 || pinned) throw Error('Invalid scene index');
    let offset = pinEnd,
      samples = tile.size ** 2;
    for (const { length, ...entry } of tiles) {
      if (!Number.isInteger(length) || length <= 0 || offset + length > file.size)
        throw Error('Invalid tile length');
      const next = await decode(file.slice(offset, offset + length));
      samples += next.size ** 2;
      if (samples > sampleBudget) throw Error('Scene exceeds grid budget');
      extra.push({ ...entry, tile: next });
      offset += length;
    }
    if (offset !== file.size) throw Error('Invalid scene length');
  }
  return { tile, pinned, view, style, split, extra, locked, mosaic };
}
