import { decode, type Tile } from './tile.js';
import { defaults, type Style } from './style.js';
import type { Pose } from './view.js';

export type Scene = { tile: Tile; pinned?: Tile; view: Pose; style: Style; split: number };
export function pack({ tile, pinned, view, style, split }: Scene) {
  const info = new TextEncoder().encode(JSON.stringify({ view, style, split }));
  const header = new DataView(new ArrayBuffer(12));
  header.setUint32(0, 0x54505331);
  header.setUint32(4, info.length);
  header.setUint32(8, tile.bytes.size);
  return new Blob([header, info, tile.bytes, pinned?.bytes ?? ''], { type: 'application/octet-stream' });
}
export async function unpack(file: Blob): Promise<Scene> {
  const h = new DataView(await file.slice(0, 12).arrayBuffer());
  const start = 12 + h.getUint32(4),
    end = start + h.getUint32(8);
  if (h.getUint32(0) !== 0x54505331 || start > 32768 || end > file.size) throw Error('Invalid TPS1 scene');
  const { view, style, split } = JSON.parse(await file.slice(12, start).text());
  // Older TPS files stored free look as a separate perspective mode.
  if (view.mode === 'fly') view.mode = 'orbit';
  const shapeOK = Object.entries(defaults).every(([key, v]) => typeof style[key] === typeof v);
  if (
    !shapeOK ||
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
  const pinned = end === file.size ? undefined : await decode(file.slice(end));
  return { tile, pinned, view, style, split };
}
