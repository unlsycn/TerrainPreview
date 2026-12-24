import * as T from 'three';
import { Terrain } from './terrain.js';
import { defaults, type Style } from './style.js';
import type { Tile } from './tile.js';

export const flight = { min: 0.1, max: 5, spansPerSecond: 0.48, boost: 4 };
const flightKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);

export type Mode = 'orbit' | 'map';
export interface Pose {
  mode: Mode;
  yaw: number;
  pitch: number;
  fov: number;
  distance: number;
  focus: [number, number, number];
}

export class View {
  private renderer: T.WebGLRenderer;
  private camera = new T.PerspectiveCamera();
  private top = new T.OrthographicCamera();
  private main?: Terrain;
  private old?: Terrain;
  private target = new T.Vector3();
  private ray = new T.Raycaster();
  private pointer?: T.Vector2;
  private keys = new Set<string>();
  private dirty = true;
  private last = 0;
  private hovering = false;
  private fitted = true;
  private size = new T.Vector2(1, 1);
  private needsPivot = false;
  private drag?: { x: number; y: number; action: 'pan' | 'orbit' | 'look' };
  onSpeed: (v: number) => void = () => {};
  mode: Mode = 'orbit';
  style: Style = { ...defaults };
  yaw = -0.52;
  pitch = 0.61;
  fov = 48;
  distance = 1;
  split = 0.5;
  speed = 1;
  onInspect: (tile: Tile | null, i: number) => void = () => {};
  onChange: () => void = () => {};

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0, 0);
    new ResizeObserver(() => {
      this.size.set(canvas.clientWidth, canvas.clientHeight);
      this.renderer.setSize(this.size.x, this.size.y, false);
      if (this.fitted) this.home();
      this.invalidate();
    }).observe(canvas);
    this.controls();
    requestAnimationFrame((t) => this.update(t));
  }

  get tile() {
    return this.main?.tile;
  }
  get pinned() {
    return this.old?.tile;
  }
  get comparing() {
    return this.old && this.style.mode !== 'difference';
  }
  get matched() {
    return (
      this.old &&
      this.tile &&
      this.old.tile.size === this.tile.size &&
      this.old.tile.spacing === this.tile.spacing &&
      this.old.tile.x === this.tile.x &&
      this.old.tile.z === this.tile.z
    );
  }
  get span() {
    return this.main ? this.main.tile.spacing * this.main.tile.size : 1;
  }
  get projection() {
    return this.mode === 'map' ? this.top : this.camera;
  }

  setTile(tile: Tile, keep = false) {
    this.pointer = undefined;
    this.onInspect(null, 0);
    this.main?.dispose();
    this.main = new Terrain(tile);
    this.main.style(this.style, this.pinned);
    if (!keep) this.home();
    else {
      this.fitted = false;
      this.invalidate();
    }
  }

  pin(tile?: Tile) {
    this.old?.dispose();
    this.old = tile ? new Terrain(tile) : undefined;
    this.old?.style(this.style);
    this.invalidate();
  }

  home() {
    const tile = this.tile;
    if (!tile) return;
    this.fitted = true;
    this.needsPivot = false;
    this.mode = 'orbit';
    this.yaw = -0.52;
    this.pitch = 0.5;
    // Fit the projected upper surface and the slab's four lower corners to the viewport.
    const sy = Math.sin(this.yaw),
      cy = Math.cos(this.yaw),
      sp = Math.sin(this.pitch),
      cp = Math.cos(this.pitch);
    const tan = Math.tan((this.fov * Math.PI) / 360),
      v = 0.895 * tan,
      u = (0.92 * tan * this.size.x) / this.size.y;
    let top = -Infinity,
      bottom = -Infinity,
      side = 0;
    const include = (x: number, y: number, z: number) => {
      const along = x * sy + z * cy;
      const height = y * cp - along * sp,
        depth = y * sp + along * cp;
      top = Math.max(top, depth + height / v);
      bottom = Math.max(bottom, depth - height / v);
      side = Math.max(side, depth + Math.abs(x * cy - z * sy) / u);
    };
    const mid = (tile.size - 1) / 2,
      s = tile.spacing;
    for (let i = 0; i < tile.fields.elevation.length; i++) {
      const y = Math.max(tile.fields.elevation[i], tile.fields.water[i]);
      include(((i % tile.size) - mid) * s, y * this.style.exaggeration, (Math.floor(i / tile.size) - mid) * s);
    }
    const edge = this.span * 0.5;
    for (const x of [-edge, edge])
      for (const z of [-edge, edge]) include(x, (tile.low - this.span * 0.025) * this.style.exaggeration, z);
    const y = ((top - bottom) * v) / (2 * cp);
    this.target.set(-s * 0.5, y, -s * 0.5);
    this.distance = Math.max((top + bottom) * 0.5, side) - y * sp;
    this.invalidate();
  }
  pose(): Pose {
    return {
      mode: this.mode,
      yaw: this.yaw,
      pitch: this.pitch,
      distance: this.distance,
      fov: this.fov,
      focus: this.target.toArray(),
    };
  }
  restore(p: Pose) {
    this.fitted = false;
    this.target.fromArray(p.focus);
    this.yaw = p.yaw;
    this.pitch = p.pitch;
    this.fov = p.fov;
    this.distance = p.distance;
    this.mode = p.mode;
    this.needsPivot = true;
    this.invalidate();
  }

  setMode(next: Mode) {
    if (next === 'map') this.anchorOrbit();
    this.fitted = false;
    this.keys.clear();
    this.mode = next;
    this.invalidate();
    this.canvas.focus();
  }

  setStyle(style: Partial<Style>) {
    const scale = this.style.exaggeration;
    Object.assign(this.style, style);
    this.target.y *= this.style.exaggeration / scale;
    this.main?.style(this.style, this.pinned);
    this.old?.style(this.style);
    this.invalidate();
  }
  capture(save: (image: Blob) => void) {
    this.draw();
    this.canvas.toBlob((image) => {
      if (image) save(image);
    });
  }
  invalidate() {
    this.dirty = true;
  }
  private offset() {
    return new T.Vector3().setFromSphericalCoords(this.distance, Math.PI / 2 - this.pitch, this.yaw);
  }
  private placeCamera() {
    const aspect = this.size.x / this.size.y;
    this.camera.fov = this.fov;
    this.camera.aspect = aspect;
    this.camera.near = Math.max(0.1, this.span * 0.00008);
    this.camera.far = this.span * 24 + 8192;
    this.camera.position.copy(this.target).add(this.offset());
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.target);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    const r = this.distance * Math.tan((this.fov * Math.PI) / 360);
    this.top.left = -r * aspect;
    this.top.right = r * aspect;
    this.top.top = r;
    this.top.bottom = -r;
    this.top.far = this.camera.far;
    this.top.position.set(this.target.x, this.span * 4 + 8192, this.target.z);
    this.top.up.set(0, 0, -1);
    this.top.lookAt(this.target.x, 0, this.target.z);
    this.top.updateProjectionMatrix();
    this.top.updateMatrixWorld();
  }
  private draw() {
    this.placeCamera();
    const { x: w, y: h } = this.size;
    this.renderer.clear();
    if (this.old && this.comparing) {
      this.renderer.setScissorTest(true);
      const edge = Math.round(w * this.split);
      this.renderer.setScissor(0, 0, edge, h);
      this.renderer.render(this.old.scene, this.projection);
      this.renderer.setScissor(edge, 0, w - edge, h);
    }
    if (this.main) this.renderer.render(this.main.scene, this.projection);
    this.renderer.setScissorTest(false);
    this.onChange();
  }
  private pointerPosition(e: MouseEvent) {
    return new T.Vector2(
      (e.offsetX / this.canvas.clientWidth) * 2 - 1,
      1 - (e.offsetY / this.canvas.clientHeight) * 2
    );
  }
  inspect(e: MouseEvent) {
    return this.pick(this.pointerPosition(e));
  }
  private pick(pos: T.Vector2) {
    const obj = this.comparing && pos.x < 2 * this.split - 1 ? this.old : this.main;
    if (!obj) return;
    this.ray.setFromCamera(pos, this.projection);
    // Undo the display-only vertical exaggeration before intersecting the height mesh.
    this.ray.ray.origin.y /= this.style.exaggeration;
    this.ray.ray.direction.y /= this.style.exaggeration;
    this.ray.ray.direction.normalize();
    const hit = this.ray.intersectObject(obj.surface, false)[0];
    if (!hit?.uv) return;
    const n = obj.tile.size;
    hit.point.y *= this.style.exaggeration;
    return {
      tile: obj.tile,
      index: Math.floor(hit.uv.x * n) + n * Math.floor(hit.uv.y * n),
      position: hit.point,
    };
  }
  // After flying, pivot around the terrain under the crosshair, keeping the eye fixed.
  private anchorOrbit() {
    if (!this.needsPivot || this.mode === 'map') return;
    this.needsPivot = false;
    if (this.dirty) this.placeCamera();
    const hit = this.pick(new T.Vector2());
    if (!hit) return;
    this.distance = this.camera.position.distanceTo(hit.position);
    this.target.copy(hit.position);
  }

  private pan(dx: number, dy: number) {
    const a = this.mode === 'map' ? 0 : this.yaw;
    const scale = (this.distance * 2 * Math.tan((this.fov * Math.PI) / 360)) / this.size.y;
    this.target.x -= (dx * Math.cos(a) + dy * Math.sin(a)) * scale;
    this.target.z -= (dy * Math.cos(a) - dx * Math.sin(a)) * scale;
  }
  private controls() {
    const el = this.canvas;
    el.oncontextmenu = (e) => e.preventDefault();
    el.onpointerdown = (e) => {
      el.focus();
      el.setPointerCapture(e.pointerId);
      const pan = this.mode === 'map' || e.button === 1 || (e.button === 0 && e.shiftKey);
      const action = pan ? 'pan' : e.button === 2 ? 'look' : 'orbit';
      if (action === 'orbit') this.anchorOrbit();
      this.drag = { x: e.clientX, y: e.clientY, action };
      el.style.cursor = 'grabbing';
    };
    el.onlostpointercapture = () => {
      this.drag = undefined;
      el.style.cursor = '';
    };
    el.onpointerleave = () => {
      this.pointer = undefined;
      this.onInspect(null, 0);
    };
    el.onpointermove = (e) => {
      this.pointer = this.pointerPosition(e);
      this.hovering = true;
      if (!this.drag) return;
      this.fitted = false;
      const dx = e.clientX - this.drag.x,
        dy = e.clientY - this.drag.y;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      if (this.drag.action === 'pan') this.pan(dx, dy);
      else {
        const eye = this.target.clone().add(this.offset());
        this.yaw -= dx * 0.006;
        this.pitch = T.MathUtils.clamp(this.pitch + dy * 0.006, -1.55, 1.55);
        if (this.drag.action === 'look') {
          this.target.copy(eye.sub(this.offset()));
          this.needsPivot = true;
        }
      }
      this.invalidate();
    };
    el.ondblclick = (e) => {
      const p = this.inspect(e);
      if (!p) return;
      this.fitted = false;
      this.needsPivot = false;
      this.target.copy(p.position);
      this.mode = 'orbit';
      this.pitch = Math.max(0.18, this.pitch);
      this.distance *= 0.55;
      this.invalidate();
    };
    el.addEventListener(
      'wheel',
      (e) => {
        this.fitted = false;
        e.preventDefault();
        const factor = Math.exp(T.MathUtils.clamp(e.deltaY * 0.001, -0.5, 0.5));
        if (this.drag?.action === 'look') {
          this.speed = T.MathUtils.clamp(this.speed / (factor * factor), flight.min, flight.max);
          this.onSpeed(this.speed);
        } else {
          this.anchorOrbit();
          this.distance = T.MathUtils.clamp(this.distance * factor, 1, this.span * 6);
        }
        this.invalidate();
      },
      { passive: false }
    );
    window.addEventListener('keydown', (e) => {
      if (e.target !== el && e.target !== document.body) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.code === 'KeyR') this.home();
      if (e.code === 'Escape') this.setMode('orbit');
      if (this.mode === 'orbit' && flightKeys.has(e.code)) this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    el.onblur = () => this.keys.clear();
  }
  private update(time: number) {
    const dt = Math.min(0.15, (time - this.last) / 1000);
    this.last = time;
    if (this.mode === 'orbit' && this.keys.size) {
      const axis = (p: string, n: string) => Number(this.keys.has(p)) - Number(this.keys.has(n));
      const dir = this.offset().normalize().multiplyScalar(axis('KeyS', 'KeyW'));
      dir.addScaledVector(new T.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)), axis('KeyD', 'KeyA'));
      dir.y += axis('KeyE', 'KeyQ');
      if (dir.lengthSq() > 0) {
        const boost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
        const step = this.span * flight.spansPerSecond * dt * this.speed * (boost ? flight.boost : 1);
        this.target.addScaledVector(dir.normalize(), step);
        this.fitted = false;
        this.needsPivot = true;
        this.dirty = true;
      }
    }
    if (this.dirty) {
      this.draw();
      this.dirty = false;
      this.hovering = true;
    }
    if (this.pointer && this.hovering && !this.drag && !this.keys.size) {
      const hit = this.pick(this.pointer);
      this.onInspect(hit?.tile ?? null, hit?.index ?? 0);
      this.hovering = false;
    }
    requestAnimationFrame((t) => this.update(t));
  }
}
