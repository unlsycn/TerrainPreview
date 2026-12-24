import { View, flight, type Mode } from './view.js';
import { decode, worldAt, slope, type RequestSpec, type Tile } from './tile.js';
import { icons } from './icons.js';
import { pack, unpack } from './scene.js';

const el = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;
const input = (id: string) => el<HTMLInputElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const canvas = el<HTMLCanvasElement>('scene');
let english = localStorage.getItem('lang') === 'en';
type Label = [string, string];
const tr = (zh: string, en: string) => (english ? en : zh);
const titles: Record<string, Label> = {
  difference: ['高差 B − A', 'Difference B − A'],
  natural: ['自然地貌', 'Natural'],
  slope: ['坡角', 'Slope'],
  BIOME: ['群系 · 原版近似', 'Biome · Vanilla estimate'],
  TEMPERATURE: ['温度', 'Temperature'],
  MOISTURE: ['湿度', 'Moisture'],
  HYPSOMETRIC: ['分层设色', 'Hypsometric'],
  TOPOGRAPHY: ['地形地貌', 'Topography'],
  EROSION: ['侵蚀', 'Erosion'],
  GRADIENT: ['梯度', 'Gradient'],
  SEDIMENT: ['沉积物', 'Sediment'],
  WEIRDNESS: ['奇异度', 'Weirdness'],
  CONTINENTALNESS: ['大陆性', 'Continentalness'],
  BIOME_REGION_EDGE: ['群系边缘', 'Biome edges'],
  BIOME_CELLS: ['群系单元', 'Biome cells'],
  MACRO_NOISE: ['宏观噪声', 'Macro noise'],
  TERRAIN_REGION: ['地形区域', 'Terrain regions'],
  CONTINENT_UPLIFT: ['大陆抬升', 'Continental uplift'],
  CONTROL_POINT: ['控制点', 'Control points'],
  RIVER_ZONE: ['河流分区', 'River zones'],
};
interface Example {
  id: string;
  name: string;
  spacing: number;
  scale?: number;
  compare?: string;
}
let examples: Example[] = [];
function sampleName(sample: Example) {
  const parts = [sample.name, sample.spacing + tr(' 格', ' blk')];
  if (sample.scale != null) parts.push('S ' + sample.scale);
  return parts.join(' · ');
}
const presets: Record<string, Label> = {
  default: ['默认预设', 'Default'],
  tall: ['高山', 'Tall mountains'],
  single: ['单一大陆', 'Single continent'],
};
const buttons = (id: string) => Array.from(el(id).querySelectorAll('button'));
function choices(id: string, opts: [string, string][], key: string) {
  select(id).replaceChildren(...opts.map(([v, l]) => new Option(l, v, false, v === key)));
}
const label = (l: Label) => tr(...l);
const fmt = (v: number) => v.toFixed(1);
const value = (s: string) => {
  const b = document.createElement('b');
  b.textContent = s;
  return b;
};
const entries = (items: string[][]) =>
  items.flatMap(([k, v]) => [Object.assign(document.createElement('span'), { textContent: k }), value(v)]);
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
let timer: number;
function notify(msg: string) {
  clearTimeout(timer);
  el('toast').textContent = msg;
  el('toast').hidden = false;
  timer = window.setTimeout(() => (el('toast').hidden = true), 4400);
}

icons();
let view: View;
try {
  view = new View(canvas);
} catch (error) {
  el('toast').hidden = false;
  el('toast').textContent = tr('浏览器未启用 WebGL 2', 'WebGL 2 unavailable');
  throw error;
}
let current = '',
  fileName = '',
  custom: Record<string, unknown> | undefined;
let status = 'offline',
  localError = '',
  pending = false;
const typeNames: Record<string, Label> = {
  offline: ['离线', 'Offline'],
  starting: ['连接中', 'Connecting'],
  ready: ['已连接', 'Live'],
  sampling: ['采样中', 'Sampling'],
  failed: ['已断开', 'Disconnected'],
};
function bindings(): [string, string, string][] {
  return [
    ['环绕', 'Orbit', tr('左键拖动', 'Left drag')],
    ['原地转向', 'Look around', tr('右键拖动', 'Right drag')],
    ['平移', 'Pan', tr('中键 / Shift + 左键', 'Middle / Shift + left')],
    ['缩放', 'Zoom', tr('滚轮', 'Wheel')],
    ['调节飞行速度', 'Flight speed', tr('右键 + 滚轮', 'Right + wheel')],
    ['聚焦选点', 'Focus', tr('双击', 'Double click')],
    ['前后左右', 'Move', 'W A S D'],
    ['升降', 'Rise / descend', 'E / Q'],
    ['加速', 'Boost', 'Shift'],
    ['重置视角', 'Home', 'R'],
    ['查看地形参数', 'Inspect cell', tr('单击', 'Click')],
  ];
}
function translate() {
  document.documentElement.lang = english ? 'en' : 'zh';
  for (const item of document.querySelectorAll<HTMLElement>('[data-en]')) {
    item.dataset.zh ??= item.textContent!;
    item.textContent = tr(item.dataset.zh, item.dataset.en!);
  }
  for (const item of document.querySelectorAll<HTMLElement>('[data-title]')) {
    item.dataset.cnTitle ??= item.title;
    item.title = tr(item.dataset.cnTitle, item.dataset.title!);
  }
  el('lang').textContent = tr('EN', '中');
  el('bindings').replaceChildren(
    ...bindings().map(([zh, en, key]) => {
      const row = document.createElement('div');
      row.className = 'row';
      row.append(tr(zh, en), Object.assign(document.createElement('kbd'), { textContent: key }));
      return row;
    })
  );
  controls();
  refresh();
}
function slider(
  group: string,
  title: Label,
  val: number,
  min: number,
  max: number,
  step: number,
  suffix: string,
  change: (v: number) => void
) {
  const row = document.createElement('label');
  row.className = 'range';
  const head = document.createElement('span');
  head.className = 'range-head';
  const out = document.createElement('output'),
    field = document.createElement('input');
  head.append(label(title), out);
  Object.assign(field, { type: 'range', min, max, step, value: val });
  const update = () => {
    field.style.setProperty('--fill', ((field.valueAsNumber - min) / (max - min)) * 100 + '%');
    out.textContent = field.valueAsNumber.toFixed(step < 1 ? 2 : 0) + suffix;
  };
  update();
  field.oninput = () => {
    update();
    change(field.valueAsNumber);
  };
  row.append(head, field);
  el(group).append(row);
  return (v: number) => {
    field.value = String(v);
    update();
  };
}
function toggle(group: string, title: Label, key: 'water' | 'contour' | 'shadows' | 'shaded') {
  const row = document.createElement('label');
  row.className = 'row';
  const f = document.createElement('input');
  f.type = 'checkbox';
  f.checked = view.style[key];
  f.onchange = () => view.setStyle({ [key]: f.checked });
  row.append(label(title), f);
  el(group).append(row);
}
function controls() {
  for (const g of ['geometry', 'lighting', 'overlays', 'toggles']) el(g).replaceChildren();
  slider('geometry', ['垂直显示倍率', 'Vertical scale'], view.style.exaggeration, 0.25, 3, 0.05, '×', (v) =>
    view.setStyle({ exaggeration: v })
  );
  slider('geometry', ['视场角', 'Field of view'], view.fov, 20, 100, 1, '°', (v) => {
    view.fov = v;
    view.invalidate();
  });
  view.onSpeed = slider(
    'geometry',
    ['飞行速度', 'Flight speed'],
    view.speed,
    flight.min,
    flight.max,
    0.1,
    '×',
    (v) => {
      view.speed = v;
      canvas.focus();
    }
  );
  if (view.style.mode === 'natural') toggle('overlays', ['水面', 'Water'], 'water');
  toggle('overlays', ['等高线', 'Contours'], 'contour');
  slider('lighting', ['太阳方位', 'Azimuth'], view.style.sun, 0, 360, 1, '°', (v) => view.setStyle({ sun: v }));
  slider('lighting', ['太阳高度', 'Sun elevation'], view.style.altitude, 5, 85, 1, '°', (v) =>
    view.setStyle({ altitude: v })
  );
  if (view.style.mode === 'natural')
    slider(
      'lighting',
      ['雪线', 'Snowline'],
      view.style.snow,
      0,
      Math.max(768, view.tile?.ceiling ?? 0, view.style.snow),
      1,
      ' Y',
      (v) => view.setStyle({ snow: v })
    );
  toggle('toggles', ['光照', 'Lighting'], 'shaded');
  toggle('toggles', ['投影', 'Cast shadows'], 'shadows');
}
function cameraInfo() {
  for (const b of buttons('modes')) b.setAttribute('aria-pressed', String(view.mode === b.dataset.mode));
  const yaw = view.mode === 'map' ? 0 : view.yaw;
  el('compass').style.transform = 'rotate(' + yaw + 'rad)';
  el('hint').textContent =
    view.mode === 'map'
      ? tr('拖动平移　滚轮缩放', 'Drag to pan   Scroll to zoom')
      : tr('左键环绕　右键转向　WASD 飞行　QE 升降', 'Left orbit   Right look   WASD fly   Q/E down/up');
}
function serverInfo() {
  el('sampling').hidden = status === 'offline';
  el('state').textContent = label(typeNames[status]);
  el('state').dataset.state = status;
  el('state').title = localError;
  el<HTMLButtonElement>('generate').disabled = pending || status !== 'ready';
  el('generate').textContent =
    status === 'starting'
      ? tr('启动中…', 'Starting…')
      : status === 'sampling'
        ? tr('采样中…', 'Sampling…')
        : tr('生成预览', 'Generate preview');
}
function refresh() {
  const t = view.tile;
  const opts: [string, string][] = examples.map((item) => [item.id, sampleName(item)]);
  if (fileName) opts.push([current, fileName]);
  choices('example', opts, current);
  select('example').title = select('example').selectedOptions[0]?.text ?? '';
  const p = Object.entries(presets).map(([k, v]) => [k, label(v)] as [string, string]);
  if (custom) p.push(['custom', tr('自定义预设', 'Custom preset')]);
  choices('preset', p, select('preset').value);
  el('divider').style.left = view.split * 100 + '%';
  if (view.pinned && t) {
    const desc = (tile: Tile) => [tile.version, tile.seed, tile.preset].join(' · ');
    el('divider').title = 'A  ' + desc(view.pinned) + ' / B  ' + desc(t);
  }
  el('compareName').textContent = view.pinned ? tr('结束对比', 'End comparison') : tr('对比', 'Compare');
  el('compare').setAttribute('aria-pressed', String(!!view.pinned));
  for (const b of buttons('mesh'))
    b.setAttribute('aria-pressed', String((b.dataset.shape === 'blocks') === view.style.blocks));
  serverInfo();
  cameraInfo();
  if (!t) return;
  el('meta').replaceChildren(
    ...entries([
      [tr('种子', 'Seed'), t.seed],
      [tr('中心 X / Z', 'Center X / Z'), t.x + ' / ' + t.z],
      [tr('网格', 'Grid'), t.size + '²　·　' + t.spacing + tr(' 格', ' blk')],
    ])
  );
  el('meta').title =
    t.spacing === 1
      ? tr('过滤后区块', 'Filtered chunks')
      : t.rivers
        ? 'PreviewGrid'
        : tr('大范围采样 · 省略河流', 'Macro grid · rivers omitted');
  el('version').textContent = 'FTF　' + t.version;
  const style = view.style;
  const codes = [
    'natural',
    'slope',
    ...(view.matched ? ['difference'] : []),
    ...Object.keys(t.colors).filter((k) => !view.pinned || view.pinned.colors[k]),
  ];
  if (!codes.includes(style.mode)) view.setStyle({ mode: 'natural' });
  choices(
    'layer',
    codes.map((k) => [k, titles[k] ? label(titles[k]) : k]),
    style.mode
  );
  el('stats').textContent =
    view.span.toLocaleString('en-US') +
    ' × ' +
    view.span.toLocaleString('en-US') +
    tr(' 格', ' blocks') +
    '　·　Y ' +
    fmt(t.low) +
    ' – ' +
    fmt(t.high);
  const legend = el('legend');
  const bar = document.createElement('i');
  el('divider').hidden = !view.comparing;
  if (style.mode === 'difference') {
    bar.style.background = 'linear-gradient(90deg,#4bb9fa,#26353d,#f79152)';
    legend.replaceChildren('ΔY −64', bar, '+64');
  } else if (style.mode === 'slope') {
    bar.style.background = 'linear-gradient(90deg,#1e4b5e,#3a9390,#b2cb8b,#fcca6f,#de683e,#7c2e31)';
    legend.replaceChildren('0°', bar, '90°');
  } else if (style.mode === 'natural') {
    legend.replaceChildren('Y ' + Math.round(t.low), bar, '' + Math.round(t.high));
  } else legend.textContent = select('layer').selectedOptions[0].textContent;
  view.invalidate();
}
function show(tile: Tile, keep: boolean) {
  const prev = view.tile;
  const same =
    prev && prev.x === tile.x && prev.z === tile.z && prev.spacing * prev.size === tile.spacing * tile.size;
  if (view.pinned && !same) {
    view.pin();
    notify(tr('范围改变，已结束对比', 'Extent changed · comparison ended'));
  }
  if (!keep || !same) view.setStyle({ snow: Math.round(Math.max(tile.sea + 70, tile.high * 0.72)) });
  view.setTile(tile, keep && !!same);
  el('info').hidden = true;
  if (tile.preset === 'custom') custom = tile.config;
  input('seed').value = tile.seed;
  input('cx').value = String(tile.x);
  input('cz').value = String(tile.z);
  input('spacing').value = String(tile.spacing);
  if (!Array.from(select('size').options).some((o) => +o.value === tile.size))
    select('size').add(new Option(String(tile.size)));
  select('size').value = String(tile.size);
  refresh();
  select('preset').value = tile.preset;
  controls();
}

async function busy(text: string, fn: () => Promise<void>) {
  if (pending) return;
  pending = true;
  el('busy').hidden = false;
  el('busy').querySelector('span')!.textContent = text;
  select('example').disabled = true;
  serverInfo();
  try {
    await fn();
  } catch (e) {
    notify((e as Error).message.slice(0, 220));
    refresh();
  } finally {
    pending = false;
    el('busy').hidden = true;
    select('example').disabled = false;
    serverInfo();
  }
}
async function example(key: string) {
  if (!examples.some((item) => item.id === key)) return;
  const res = await fetch('/examples/' + encodeURIComponent(key) + '.tpv');
  if (!res.ok) throw Error('Sample not found');
  const t = await decode(await res.blob());
  current = key;
  fileName = '';
  show(t, !!view.pinned);
}
function selectCustomPreset(json: string) {
  const preset = JSON.parse(json);
  if (!preset?.terrain || !preset.world) throw Error(tr('需要完整 FTF 预设', 'Expected an FTF preset'));
  custom = preset;
  refresh();
  select('preset').value = 'custom';
}
async function loadFile(f: File) {
  if (f.name.endsWith('.json')) {
    if (status === 'offline')
      throw Error(tr('使用 --ftf 启动后可加载预设', 'Launch with --ftf to sample presets'));
    selectCustomPreset(await f.text());
    el<HTMLDetailsElement>('sampling').open = true;
    return;
  }
  if (f.name.endsWith('.tps')) {
    const scene = await unpack(f);
    view.pin();
    current = '@scene';
    fileName = f.name;
    show(scene.tile, false);
    view.pin(scene.pinned);
    view.split = scene.split;
    view.setStyle(scene.style);
    view.restore(scene.view);
    controls();
    refresh();
  } else {
    const t = await decode(f);
    current = '@snapshot';
    fileName = f.name;
    show(t, !!view.pinned);
  }
}

async function poll() {
  const s = await (await fetch('/api/status')).json();
  status = s.state;
  localError = s.error ?? '';
  serverInfo();
  if (status === 'failed') notify(localError);
  if (status === 'starting' || status === 'sampling') setTimeout(() => poll().catch(() => {}), 1100);
}
function load(f: File) {
  busy(tr('正在载入', 'Loading'), () => loadFile(f));
}
el('open').onclick = () => {
  input('file').accept = '.tpv,.tps,.json';
  input('file').click();
};
el('importPreset').onclick = () => {
  input('file').accept = '.json';
  input('file').click();
};
input('file').onchange = () => {
  const f = input('file').files?.[0];
  if (f) load(f);
  input('file').value = '';
};
document.ondragover = (e) => e.preventDefault();
document.ondrop = (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (f) load(f);
};
select('example').onchange = () => busy(tr('正在载入', 'Loading'), () => example(select('example').value));
choices(
  'size',
  [64, 128, 192, 256, 384, 512].map((v) => [String(v), v + ' × ' + v]),
  '256'
);
const editor = el<HTMLDialogElement>('editor');
el('editPreset').onclick = () => {
  const p = select('preset').value === 'custom' ? custom : view.tile!.config;
  el<HTMLTextAreaElement>('json').value = JSON.stringify(p, null, 2);
  el('jsonError').textContent = '';
  editor.showModal();
};
el('closeEditor').onclick = () => editor.close();
el('applyPreset').onclick = () => {
  try {
    selectCustomPreset(el<HTMLTextAreaElement>('json').value);
    editor.close();
    el<HTMLFormElement>('request').requestSubmit();
  } catch (e) {
    el('jsonError').textContent = (e as Error).message;
  }
};
el('request').onsubmit = (e) => {
  e.preventDefault();
  const preset = select('preset').value;
  const spec: RequestSpec = {
    preset: preset === 'custom' ? custom! : preset,
    x: input('cx').valueAsNumber,
    z: input('cz').valueAsNumber,
    seed: input('seed').value.trim(),
    size: Number(select('size').value),
    spacing: input('spacing').valueAsNumber,
  };
  busy(tr('正在采样 FTF', 'Sampling FTF'), async () => {
    status = 'sampling';
    serverInfo();
    try {
      const r = await fetch('/api/grid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(spec),
      });
      if (!r.ok) throw Error(await r.text());
      const tile = await decode(await r.blob());
      current = '@live';
      fileName = 'FTF · ' + (presets[preset] ? label(presets[preset]) : tr('自定义', 'Custom'));
      show(tile, true);
    } finally {
      await poll();
    }
  });
};
el('help').onclick = () => el<HTMLDialogElement>('shortcuts').showModal();
el('dismiss').onclick = () => el<HTMLDialogElement>('shortcuts').close();
el('sidebar').onclick = () => document.body.classList.toggle('collapsed');
el('screen').onclick = () =>
  document.fullscreenElement ? document.exitFullscreen() : el('viewport').requestFullscreen();
el('lang').onclick = () => {
  english = !english;
  localStorage.setItem('lang', english ? 'en' : 'zh');
  translate();
};
el('compass').onclick = () => {
  view.yaw = 0;
  view.invalidate();
};
el('reset').onclick = () => {
  view.home();
  canvas.focus();
};
for (const b of buttons('modes')) b.onclick = () => view.setMode(b.dataset.mode as Mode);
for (const b of buttons('mesh'))
  b.onclick = () => {
    view.setStyle({ blocks: b.dataset.shape === 'blocks' });
    refresh();
  };
select('layer').onchange = () => {
  view.setStyle({ mode: select('layer').value });
  controls();
  refresh();
};

el('compare').onclick = async () => {
  if (view.pinned) {
    view.pin();
    refresh();
    controls();
    return;
  }
  if (!view.tile || pending) return;
  view.pin(view.tile);
  view.split = 0.5;
  refresh();
  const other = examples.find((item) => item.id === current)?.compare;
  if (other) {
    await busy(tr('载入对比', 'Comparing'), () => example(other));
  } else
    notify(tr('已固定 A。打开同范围快照或重新采样 B', 'A pinned. Open a matching snapshot or resample B.'));
};
const divider = el('divider');
divider.onpointerdown = (e) => divider.setPointerCapture(e.pointerId);
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return;
  const rect = canvas.getBoundingClientRect();
  view.split = Math.min(0.97, Math.max(0.03, (e.clientX - rect.left) / rect.width));
  divider.style.left = view.split * 100 + '%';
  view.invalidate();
};

for (const b of buttons('saveMenu')) {
  b.onclick = () => {
    el('saveMenu').hidePopover();
    const t = view.tile;
    if (!t) return;
    const name = 'terrain-' + t.seed + '-' + t.x + '-' + t.z;
    if (b.id === 'saveScene')
      download(
        pack({ tile: t, pinned: view.pinned, view: view.pose(), style: view.style, split: view.split }),
        name + '.tps'
      );
    if (b.id === 'saveGrid') download(t.bytes, name + '.tpv');
    if (b.id === 'savePreset')
      download(new Blob([JSON.stringify(t.config, null, 2)], { type: 'application/json' }), name + '.json');
    if (b.id === 'image') view.capture((img) => download(img, name + '.png'));
  };
}
function where(t: Tile, i: number) {
  const { x, z } = worldAt(t, i);
  return 'X ' + x + '　Y ' + fmt(t.fields.elevation[i]) + '　Z ' + z + '　·　' + fmt(slope(t, i)) + '°';
}
view.onChange = cameraInfo;
view.onInspect = (tile, i) => {
  el('position').textContent = tile ? where(tile, i) : 'X —　Y —　Z —';
};
let down = [0, 0];
canvas.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
canvas.addEventListener('click', (e) => {
  if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
  const info = el('info');
  const hit = view.inspect(e);
  if (!hit || e.detail > 1) {
    info.hidden = true;
    return;
  }
  const { tile: t, index: i } = hit,
    f = t.fields;
  const read = (key: string) => t.names[key]?.[f[key]?.[i]]?.replace('minecraft:', '') ?? '—';
  const rows = document.createElement('div');
  rows.className = 'readings';
  const notes = [
    [tr('地形', 'Terrain'), read('terrain')],
    [tr('群系估计', 'Biome est.'), read('biome')],
  ];
  if (view.matched)
    notes.unshift(['ΔY B − A', fmt(view.tile!.fields.elevation[i] - view.pinned!.fields.elevation[i])]);
  for (const k of ['temperature', 'moisture', 'erosion', 'continentalness', 'weirdness', 'sediment']) {
    if (f[k]) notes.push([label(titles[k.toUpperCase()]), f[k][i].toFixed(3)]);
  }
  rows.replaceChildren(...entries(notes));
  const title = document.createElement('strong');
  title.textContent = where(t, i);
  info.replaceChildren(title, rows);
  info.hidden = false;
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') el('info').hidden = true;
  if (e.key === '?' && !el<HTMLDialogElement>('shortcuts').open) el<HTMLDialogElement>('shortcuts').showModal();
});
if (innerWidth <= 780) document.body.classList.add('collapsed');
translate();
view.onInspect(null, 0);
poll().catch(() => {
  status = 'offline';
  serverInfo();
});
busy(tr('正在载入地形', 'Loading terrain'), async () => {
  examples = await (await fetch('/examples.json')).json();
  const first = examples.find((item) => item.compare) ?? examples[0];
  if (first) await example(first.id);
});
