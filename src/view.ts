import * as T from 'three';
import { Terrain } from './terrain.js';
import { Quadtree, makePatch, joinEdges, type Patch, type Quad, type Target } from './lod.js';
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
  fitWidth?: number;
}

export class View {
  private renderer: T.WebGLRenderer;
  private camera = new T.PerspectiveCamera();
  private top = new T.OrthographicCamera();
  private old?: Terrain;
  tree?: Quadtree;
  private patches = new Map<Quad, Terrain>();
  private visibleLevel = NaN;
  private activeLayer = 0;
  private navigationTimer = 0;
  private suspended?: { tree: Quadtree; origin: Tile; fitWidth: number };
  private fitWidth = 1;
  onRefine: (target: Target) => void = () => {};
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
    return this.tree?.root.tile;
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
    return this.tree?.span ?? 1;
  }
  get projection() {
    return this.mode === 'map' ? this.top : this.camera;
  }
  get center() {
    return { x: (this.tile?.x ?? 0) + this.target.x, z: (this.tile?.z ?? 0) + this.target.z };
  }
  get focused() {
    const { x, z } = this.center;
    return this.tree?.at(x, z, this.level)?.tile;
  }
  private get level() {
    if (!this.tree || this.pinned) return 0;
    const width = this.distance * Math.tan((this.fov * Math.PI) / 360);
    return this.tree.level((this.tree.root.width * width) / this.fitWidth);
  }
  private navigated() {
    clearTimeout(this.navigationTimer);
    this.navigationTimer = window.setTimeout(() => {
      if (!this.tree || this.pinned) return;
      const { x, z } = this.center;
      const missing = this.tree.missing(x, z, this.level);
      if (missing) this.onRefine(missing);
    }, 450);
  }
  cancelNavigation() {
    clearTimeout(this.navigationTimer);
  }

  // A snapshot uses its own center as the local coordinate origin.
  localPose(tile: Tile) {
    const pose = this.pose();
    if (tile !== this.tile) delete pose.fitWidth;
    pose.focus[0] += this.tile!.x - tile.x;
    pose.focus[2] += this.tile!.z - tile.z;
    return pose;
  }

  private syncPatches() {
    const tree = this.tree;
    if (!tree) return;
    const { x, z } = this.center;
    const level = this.level;
    const layer = tree.layer(x, z, level);
    if (this.visibleLevel === level && this.activeLayer === layer) return;
    const selected = tree.visible(level, layer);
    if (!selected.size) return;
    this.visibleLevel = level;
    this.activeLayer = layer;
    for (const [node, mesh] of this.patches) {
      if (!selected.has(node)) {
        mesh.dispose();
        this.patches.delete(node);
      }
    }
    const edges = new Map<string, { patch: Patch; index: number }>();
    for (const [node, mask] of selected) {
      let mesh = this.patches.get(node);
      if (!mesh) {
        const parent = node.parent && this.patches.get(node.parent);
        const patch = makePatch(node, tree.root.tile, parent?.patch);
        if (!node.parent) joinEdges(patch, edges);
        mesh = new Terrain(node.tile, patch, tree.root.tile, !node.parent);
        mesh.style(this.style, this.pinned);
        this.patches.set(node, mesh);
      } else if (!node.parent) joinEdges(mesh.patch, edges);
      mesh.cover(mask);
    }
  }

  refined() {
    this.visibleLevel = NaN;
    this.invalidate();
  }

  setTile(tile: Tile, keep = false, tree = new Quadtree(tile)) {
    this.cancelNavigation();
    this.pointer = undefined;
    this.onInspect(null, 0);
    for (const mesh of this.patches.values()) mesh.dispose();
    this.patches.clear();
    this.tree = tree;
    this.refined();
    this.fitWidth = this.span * 0.54 * Math.max(1, this.size.y / this.size.x);
    if (!keep) this.home();
    else this.fitted = false;
  }

  pin(tile?: Tile) {
    this.cancelNavigation();
    this.old?.dispose();
    this.old = undefined;
    if (tile) {
      const comparison = new Quadtree(tile);
      this.old = new Terrain(tile, makePatch(comparison.root, tile), tile, true);
      this.old.style(this.style);
    } else if (this.suspended) {
      const { tree, origin, fitWidth } = this.suspended;
      this.suspended = undefined;
      if (this.tile === origin) {
        const pose = this.localPose(tree.root.tile);
        this.setTile(tree.root.tile, true, tree);
        this.restore({ ...pose, fitWidth });
      }
    }
    this.refined();
  }
  pinFocus() {
    const tile = this.focused;
    if (!this.tree || !tile) return;
    const pose = this.localPose(tile);
    this.suspended = { tree: this.tree, origin: tile, fitWidth: this.fitWidth };
    this.setTile(tile, true);
    this.restore(pose);
    this.pin(tile);
    return tile;
  }

  home() {
    const tile = this.tile;
    if (!tile) return;
    this.fitted = true;
    this.needsPivot = false;
    this.mode = 'orbit';
    this.yaw = -0.52;
    this.pitch = 0.5;
    this.cancelNavigation();
    if (this.span >= 8192 || this.tree?.split) {
      this.keys.clear();
      this.mode = 'map';
      const offset = this.tree!.offset;
      this.target.set(offset, tile.sea, offset);
      this.fitWidth = this.span * 0.54 * Math.max(1, this.size.y / this.size.x);
      this.distance = this.fitWidth / Math.tan((this.fov * Math.PI) / 360);
      this.invalidate();
      return;
    }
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
    this.target.set(0, y, 0);
    this.distance = Math.max((top + bottom) * 0.5, side) - y * sp;
    this.fitWidth = this.distance * tan;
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
      fitWidth: this.fitWidth,
    };
  }
  restore(p: Pose) {
    this.fitted = false;
    this.target.fromArray(p.focus);
    this.yaw = p.yaw;
    this.pitch = p.pitch;
    this.fov = p.fov;
    if (p.fitWidth && p.fitWidth > 0) this.fitWidth = p.fitWidth;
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
    for (const mesh of this.patches.values()) mesh.style(this.style, this.pinned);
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
    this.camera.near = Math.max(0.1, this.distance * 0.0005);
    this.camera.far =
      Math.max(this.span * 24, this.distance * 12, this.span * 2 ** -this.activeLayer * 8) + 8192;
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
    this.top.position.set(this.target.x, Math.max(this.span * 4, 8192), this.target.z);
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
    this.syncPatches();
    for (const mesh of this.patches.values()) this.renderer.render(mesh.scene, this.projection);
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
    const candidates =
      this.old && this.comparing && pos.x < 2 * this.split - 1 ? [this.old] : this.patches.values();
    this.ray.setFromCamera(pos, this.projection);
    // Undo the display-only vertical exaggeration before intersecting the height mesh.
    this.ray.ray.origin.y /= this.style.exaggeration;
    this.ray.ray.direction.y /= this.style.exaggeration;
    this.ray.ray.direction.normalize();
    let hit: T.Intersection | undefined;
    let obj: Terrain | undefined;
    for (const mesh of candidates) {
      const next = this.ray.intersectObject(mesh.surface, false)[0];
      if (next && (!hit || next.distance <= hit.distance)) {
        hit = next;
        obj = mesh;
      }
    }
    if (!obj || !hit?.uv) return;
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
    this.navigated();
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
      if (!this.tree) return;
      this.cancelNavigation();
      if (!p) {
        // Empty space is still navigable in a live world.
        this.ray.setFromCamera(this.pointerPosition(e), this.projection);
        const plane = new T.Plane(new T.Vector3(0, 1, 0), -this.tree.root.tile.sea * this.style.exaggeration);
        const point = this.ray.ray.intersectPlane(plane, new T.Vector3());
        if (!point) return;
        const missing = this.tree.missing(this.tile!.x + point.x, this.tile!.z + point.z, this.level);
        if (missing && !this.pinned) this.onRefine(missing);
        return;
      }
      this.fitted = false;
      this.needsPivot = false;
      this.target.copy(p.position);
      if (this.style.water && this.style.mode === 'natural')
        this.target.y = Math.max(this.target.y, p.tile.fields.water[p.index] * this.style.exaggeration);
      const { x, z } = this.center;
      const parent = this.tree.at(x, z, this.level);
      const fitted = this.fitWidth / Math.tan((this.fov * Math.PI) / 360);
      const width = parent?.width ?? this.span;
      this.distance = Math.max(1, Math.min(this.distance, (fitted * width) / this.tree.root.width) * 0.5);
      if (parent && !this.pinned && parent.tile.spacing > 1) {
        const quadrant = parent.quadrantAt(x, z);
        if (!parent.children.has(quadrant) && this.tree.at(x, z, this.level) === parent)
          this.onRefine({ parent, quadrant });
      }
      this.pitch = Math.max(0.18, this.pitch);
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
          this.distance = T.MathUtils.clamp(this.distance * factor, 1, 600000);
          if (factor > 1) this.navigated();
          else this.cancelNavigation();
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
        const width = this.span / 2 ** this.level;
        const step = width * flight.spansPerSecond * dt * this.speed * (boost ? flight.boost : 1);
        this.target.addScaledVector(dir.normalize(), step);
        this.navigated();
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
