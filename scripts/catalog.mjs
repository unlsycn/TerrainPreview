import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { decode } from '../build/web/tile.js';

// Build the selector from snapshot metadata without fetching every grid on page load.
export async function catalog(dir) {
  const entries = [];
  const files = (await readdir(dir)).filter((f) => f.endsWith('.tpv')).sort();
  for (const file of files) {
    const tile = await decode(new Blob([await readFile(join(dir, file))]));
    const { seed, x, z, size, spacing, config } = tile;
    const id = file.slice(0, -4);
    const name = config.presentation?.presetName?.trim() || id;
    const scale = config.terrain?.mountainFeatureScale;
    entries.push({ id, name, spacing, scale, grid: JSON.stringify([seed, x, z, size, spacing]) });
  }
  return entries.map(({ id, name, spacing, scale, grid }) => {
    const other = entries.find((e) => e.grid === grid && e.id !== id);
    const duplicate = entries.some(
      (e) => e.id !== id && e.name === name && e.spacing === spacing && e.scale === scale
    );
    return { id, name: duplicate ? name + ' · ' + id : name, spacing, scale, compare: other?.id };
  });
}
