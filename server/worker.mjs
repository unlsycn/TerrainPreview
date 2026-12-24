import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const jdk = (tool) => {
  const bin = process.platform === 'win32' ? tool + '.exe' : tool;
  return process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', bin) : bin;
};
function compile(dir) {
  const options = ['-proc:none', '--release', '21', '-encoding', 'UTF-8'];
  function run(cmd, args) {
    const p = spawnSync(jdk(cmd), args, { cwd: dir, stdio: 'inherit' });
    if (p.error || p.status) throw p.error || new Error(cmd + ' failed. Use a full JDK 21.');
  }
  run('javac', [...options, '-d', 'contract', join(root, 'contract/TerrainPreview.java')]);
  run('javac', [...options, '-d', 'classes', '-cp', 'contract', join(root, 'adapter/Worker.java')]);
  run('jar', ['--create', '--date=2000-01-01T00:00:00Z', '--file', 'worker.jar', '-C', 'classes', '.']);
  return join(dir, 'worker.jar');
}

function validate(input) {
  const { seed, x, z, size, spacing, preset } = input ?? {};
  if (
    typeof seed !== 'string' ||
    !/^-?\d{1,19}$/.test(seed) ||
    BigInt.asIntN(64, BigInt(seed)) !== BigInt(seed)
  )
    throw new Error('Seed must be a signed 64-bit integer');
  if (
    ![x, z, size, spacing].every(Number.isInteger) ||
    Math.abs(x) > 29900000 ||
    Math.abs(z) > 29900000 ||
    size < 16 ||
    size > 512 ||
    size % 2 ||
    spacing < 1 ||
    spacing > 256
  )
    throw new Error('Invalid sampling grid');
  if (
    !['default', 'tall', 'single'].includes(preset) &&
    !(preset && typeof preset === 'object' && !Array.isArray(preset) && preset.world && preset.terrain)
  )
    throw new Error('Expected an FTF preset');
  return { seed, x, z, size, spacing, preset };
}
export function encode(input) {
  const { seed, x, z, size, spacing, preset } = validate(input);
  const body = Buffer.from(typeof preset === 'string' ? preset : JSON.stringify(preset));
  if (body.length > 1048576) throw new Error('Preset exceeds 1 MiB');
  const h = Buffer.alloc(28);
  h.writeBigInt64BE(BigInt(seed));
  [x, z, size, spacing, body.length].forEach((v, i) => h.writeInt32BE(v, 8 + i * 4));
  return Buffer.concat([h, body]);
}

// One sequential channel per host. FTF has process-wide preset state.
export class Worker {
  state = 'starting';
  error = '';
  constructor(host, offline) {
    this.repo = resolve(host);
    this.offline = offline;
    const git = spawnSync('git', ['-C', this.repo, 'describe', '--always', '--dirty', '--abbrev=10'], {
      encoding: 'utf8',
    });
    this.version = git.stdout?.trim() || 'local';
  }
  async start() {
    const wrapper = join(this.repo, 'gradle/wrapper/gradle-wrapper.jar');
    if (!existsSync(wrapper)) throw new Error('No Gradle wrapper in ' + this.repo);
    const token = randomBytes(32).toString('hex');
    const bridge = join(root, 'integrations/ftf');
    if (!existsSync(bridge)) throw Error('Start the full viewer to sample FTF');
    let adapter = process.env.TERRAIN_ADAPTER;
    if (!adapter) {
      this.stage = mkdtempSync(join(tmpdir(), 'terrain-preview-'));
      adapter = compile(this.stage);
    }
    this.connections = new Set();
    this.listener = createServer((sock) => {
      this.connections.add(sock);
      sock.once('close', () => this.connections.delete(sock));
      sock.on('error', () => sock.destroy());
      sock.setTimeout(5000, () => sock.destroy());
      let auth = '';
      const handshake = (b) => {
        auth += b.toString('ascii');
        if (!token.startsWith(auth) || this.socket) return sock.destroy();
        if (auth !== token) return;
        sock.off('data', handshake);
        sock.setTimeout(0);
        this.socket = sock;
        this.listener.close();
        sock.on('data', (part) => this.receive(part));
        sock.once('close', () => this.fail('Sampling connection closed'));
        this.state = 'ready';
        console.log('FTF worker ready · ' + this.version);
      };
      sock.on('data', handshake);
    });
    this.listener.listen(0, '127.0.0.1');
    await once(this.listener, 'listening');
    const args = ['-cp', wrapper, 'org.gradle.wrapper.GradleWrapperMain', '--console=plain', '--max-workers=2'];
    if (this.offline) args.push('--offline');
    args.push(
      '-I',
      join(bridge, 'preview.init.gradle'),
      '-PterrainHost=' + bridge,
      '-PterrainContract=' + join(root, 'contract'),
      '-PterrainAdapter=' + adapter,
      ':common:runTerrainPreviewWorker'
    );
    this.child = spawn(jdk('java'), args, {
      cwd: this.repo,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        ...process.env,
        TP_WORKER_PORT: String(this.listener.address().port),
        TP_WORKER_TOKEN: token,
        TP_FTF_VERSION: this.version,
      },
    });
    this.child.once('error', (e) => this.fail(e.message));
    this.child.once('exit', (code) => this.fail('FTF worker stopped (' + code + '). Check the Gradle output.'));
  }
  receive(part) {
    const p = this.pending;
    if (!p) return this.socket.destroy();
    p.parts.push(part);
    p.length += part.length;
    if (p.length < 4) return;
    if (!p.size) {
      const data = Buffer.concat(p.parts);
      p.parts = [data];
      p.size = data.readInt32BE();
      if (!p.size || Math.abs(p.size) > 64 * 1024 * 1024) return this.socket.destroy();
    }
    if (p.length === Math.abs(p.size) + 4) {
      this.pending = null;
      this.state = 'ready';
      const bytes = Buffer.concat(p.parts).subarray(4);
      if (p.size < 0) p.reject(new Error(bytes.toString()));
      else p.resolve(bytes);
    } else if (p.length > Math.abs(p.size) + 4) this.socket.destroy();
  }
  sample(input) {
    const request = encode(input);
    if (this.state !== 'ready') throw new Error('FTF worker ' + this.state);
    this.state = 'sampling';
    return new Promise((resolve, reject) => {
      this.pending = { parts: [], length: 0, size: 0, resolve, reject };
      this.socket.write(request);
    });
  }
  fail(reason) {
    this.error = reason;
    this.state = 'failed';
    this.pending?.reject(new Error(reason));
    this.pending = null;
    if (this.listener?.listening) this.listener.close();
  }
  close() {
    this.fail('Stopped');
    for (const s of this.connections || []) s.destroy();
    if (!this.socket) this.child?.kill();
    if (this.stage) rmSync(this.stage, { recursive: true, force: true });
  }
}
