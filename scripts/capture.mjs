// Batch export for repeatable comparisons. Use one JSON array of requests.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from '../server/worker.mjs';
import { setTimeout as delay } from 'node:timers/promises';
const [repo, plan, out, flag] = process.argv.slice(2);
if (!out) throw Error('Usage: node scripts/capture.mjs <ftf-root> <requests.json> <output-dir> [--offline]');
const inputs = JSON.parse(await readFile(plan, 'utf8'));
const worker = new Worker(repo, flag === '--offline');
try {
  await mkdir(out, { recursive: true });
  await worker.start();
  while (worker.state === 'starting') await delay(200);
  if (worker.state === 'failed') throw Error(worker.error);
  for (const req of inputs) {
    if (!/^[a-z0-9_-]+$/i.test(req.id)) throw Error('Invalid filename');
    console.time(req.id);
    const data = await worker.sample(req);
    await writeFile(join(out, req.id + '.tpv'), data);
    console.timeEnd(req.id);
  }
} finally {
  worker.close();
}
