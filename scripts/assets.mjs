import { catalog } from './catalog.mjs';
import { cp, copyFile, mkdir, rm, writeFile } from 'node:fs/promises';

const dir = 'build/web';
await rm(dir + '/examples', { recursive: true, force: true });
await cp('public', dir, { recursive: true });
const samples = await catalog(dir + '/examples');
await writeFile(dir + '/examples.json', JSON.stringify(samples));
await mkdir(dir + '/vendor', { recursive: true });
for (const name of ['three.module.js', 'three.core.js'])
  await copyFile('node_modules/three/build/' + name, dir + '/vendor/' + name);
await copyFile('node_modules/three/LICENSE', dir + '/vendor/THREE-LICENSE.txt');
