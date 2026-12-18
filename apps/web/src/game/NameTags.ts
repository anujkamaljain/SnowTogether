import * as THREE from 'three';

interface Tag {
  root: HTMLDivElement;
  bubble: HTMLDivElement;
  anchor: THREE.Object3D;
  bubbleUntil: number;
  visible: boolean;
}

const tmp = new THREE.Vector3();

/** Crisp DOM name tags + emote bubbles projected from 3D anchors. */
export class NameTags {
  private tags = new Map<string, Tag>();
  private readonly layer: HTMLDivElement;

  constructor(parent: HTMLElement) {
    this.layer = document.createElement('div');
    this.layer.className = 'nametag-layer';
    parent.appendChild(this.layer);
  }

  add(id: string, anchor: THREE.Object3D, name: string, opts?: { color?: string; badge?: string; self?: boolean }): void {
    this.remove(id);
    const root = document.createElement('div');
    root.className = `nametag${opts?.self ? ' self' : ''}`;
    const label = document.createElement('div');
    label.className = 'nametag-label';
    if (opts?.color) label.style.setProperty('--team', opts.color);
    label.textContent = `${opts?.badge ? `${opts.badge} ` : ''}${name}`;
    const bubble = document.createElement('div');
    bubble.className = 'nametag-bubble';
    root.appendChild(bubble);
    root.appendChild(label);
    this.layer.appendChild(root);
    this.tags.set(id, { root, bubble, anchor, bubbleUntil: 0, visible: true });
  }

  update(id: string, name: string, opts?: { color?: string; badge?: string }): void {
    const t = this.tags.get(id);
    if (!t) return;
    const label = t.root.querySelector('.nametag-label') as HTMLDivElement;
    label.textContent = `${opts?.badge ? `${opts.badge} ` : ''}${name}`;
    if (opts?.color) label.style.setProperty('--team', opts.color);
    else label.style.removeProperty('--team');
  }

  bubble(id: string, emoji: string, ms = 2600): void {
    const t = this.tags.get(id);
    if (!t) return;
    t.bubble.textContent = emoji;
    t.bubble.classList.remove('pop');
    void t.bubble.offsetWidth;
    t.bubble.classList.add('pop');
    t.bubbleUntil = performance.now() + ms;
  }

  remove(id: string): void {
    const t = this.tags.get(id);
    if (!t) return;
    t.root.remove();
    this.tags.delete(id);
  }

  clear(): void {
    for (const id of [...this.tags.keys()]) this.remove(id);
  }

  /** Floating "+10" style text that rises and fades at a world position. */
  float(text: string, world: THREE.Vector3, camera: THREE.PerspectiveCamera, width: number, height: number, color = '#fff'): void {
    tmp.copy(world).project(camera);
    if (tmp.z > 1 || tmp.z < -1) return;
    const el = document.createElement('div');
    el.className = 'float-text';
    el.textContent = text;
    el.style.color = color;
    el.style.left = `${((tmp.x * 0.5 + 0.5) * width).toFixed(1)}px`;
    el.style.top = `${((-tmp.y * 0.5 + 0.5) * height).toFixed(1)}px`;
    this.layer.appendChild(el);
    window.setTimeout(() => el.remove(), 1300);
  }

  setHidden(hidden: boolean): void {
    this.layer.style.display = hidden ? 'none' : '';
  }

  render(camera: THREE.PerspectiveCamera, width: number, height: number): void {
    const now = performance.now();
    for (const t of this.tags.values()) {
      t.anchor.getWorldPosition(tmp);
      const dist = tmp.distanceTo(camera.position);
      tmp.project(camera);
      const show = tmp.z < 1 && tmp.z > -1 && dist < 45 && Math.abs(tmp.x) < 1.2 && Math.abs(tmp.y) < 1.2;
      if (show !== t.visible) {
        t.root.style.display = show ? '' : 'none';
        t.visible = show;
      }
      if (!show) continue;
      const x = (tmp.x * 0.5 + 0.5) * width;
      const y = (-tmp.y * 0.5 + 0.5) * height;
      const s = THREE.MathUtils.clamp(12 / dist, 0.55, 1.1);
      t.root.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%) scale(${s.toFixed(3)})`;
      if (t.bubbleUntil && now > t.bubbleUntil) {
        t.bubble.classList.remove('pop');
        t.bubbleUntil = 0;
      }
    }
  }
}
