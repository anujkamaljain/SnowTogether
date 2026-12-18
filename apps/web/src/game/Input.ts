/**
 * Unified input: keyboard (WASD/arrows), mouse drag-to-orbit + wheel zoom,
 * touch dynamic joystick (left side), touch drag-to-orbit (right side) and
 * two-finger pinch zoom. Uses Pointer Events everywhere.
 */
import { EMOTES } from '@snowtogether/shared';
import type { EmoteId } from '@snowtogether/shared';

const JOY_RADIUS = 58;

export class Input {
  /** x = strafe right, y = forward. Length 0..1. */
  readonly move = { x: 0, y: 0 };
  walkHeld = false;
  orbitDX = 0;
  orbitDY = 0;
  zoomDelta = 0;
  enabled = true;

  onInteract: (() => void) | null = null;
  onEmote: ((e: EmoteId) => void) | null = null;
  onEscape: (() => void) | null = null;
  onTap: ((clientX: number, clientY: number) => void) | null = null;
  onAnyInput: (() => void) | null = null;

  private keys = new Set<string>();
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private joyVec = { x: 0, y: 0 };
  private camPointers = new Map<number, { x: number; y: number; sx: number; sy: number; t: number }>();
  private pinchDist = 0;
  private joyBase: HTMLDivElement;
  private joyKnob: HTMLDivElement;

  constructor(private readonly surface: HTMLElement) {
    this.joyBase = document.createElement('div');
    this.joyBase.className = 'joy-base';
    this.joyKnob = document.createElement('div');
    this.joyKnob.className = 'joy-knob';
    this.joyBase.appendChild(this.joyKnob);
    surface.appendChild(this.joyBase);

    surface.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove, { passive: false });
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
    surface.addEventListener('wheel', this.onWheel, { passive: false });
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => this.keys.clear());
  }

  private typing(e: Event): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  }

  // Keys are tracked by physical position (KeyboardEvent.code), so WASD, E and
  // 1–6 sit in the same place on AZERTY, QWERTZ and Dvorak keyboards.
  private onKeyDown = (e: KeyboardEvent) => {
    if (this.typing(e)) return;
    const code = keyCode(e);
    if (code === 'Escape') {
      this.onEscape?.();
      return;
    }
    if (!this.enabled) return;
    if (GAME_KEYS.has(code)) e.preventDefault();
    if (!e.repeat) {
      const onControl = (e.target as HTMLElement | null)?.closest?.('button, a, select, [role="button"]');
      if (code === 'KeyE' || ((code === 'Enter' || code === 'NumpadEnter') && !onControl)) this.onInteract?.();
      for (const [id, def] of Object.entries(EMOTES)) {
        if (code === `Digit${def.key}` || code === `Numpad${def.key}`) this.onEmote?.(id as EmoteId);
      }
    }
    this.keys.add(code);
    this.onAnyInput?.();
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(keyCode(e));
  };

  private onDown = (e: PointerEvent) => {
    if (!this.enabled) return;
    this.onAnyInput?.();
    const rect = this.surface.getBoundingClientRect();
    const isTouch = e.pointerType !== 'mouse';
    if (isTouch && this.joyId === null && e.clientX - rect.left < rect.width * 0.45) {
      this.joyId = e.pointerId;
      this.joyOrigin = { x: e.clientX, y: e.clientY };
      this.joyVec = { x: 0, y: 0 };
      this.joyBase.style.transform = `translate3d(${e.clientX - rect.left - JOY_RADIUS}px, ${e.clientY - rect.top - JOY_RADIUS}px, 0)`;
      this.joyKnob.style.transform = 'translate3d(0,0,0)';
      this.joyBase.classList.add('on');
      return;
    }
    if (!isTouch && e.button !== 0 && e.button !== 2) return;
    this.camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
    if (this.camPointers.size === 2) this.pinchDist = this.currentPinch();
  };

  private currentPinch(): number {
    const pts = [...this.camPointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
  }

  private onMove = (e: PointerEvent) => {
    if (e.pointerId === this.joyId) {
      e.preventDefault();
      let dx = e.clientX - this.joyOrigin.x;
      let dy = e.clientY - this.joyOrigin.y;
      const len = Math.hypot(dx, dy);
      if (len > JOY_RADIUS) {
        dx = (dx / len) * JOY_RADIUS;
        dy = (dy / len) * JOY_RADIUS;
      }
      this.joyKnob.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      this.joyVec = { x: dx / JOY_RADIUS, y: -dy / JOY_RADIUS };
      return;
    }
    const p = this.camPointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.camPointers.size >= 2) {
      const d = this.currentPinch();
      if (this.pinchDist > 0 && d > 0) this.zoomDelta += (this.pinchDist - d) * 0.006;
      this.pinchDist = d;
      return;
    }
    const sens = e.pointerType === 'mouse' ? 1 : 1.35;
    this.orbitDX += dx * sens;
    this.orbitDY += dy * sens;
  };

  private onUp = (e: PointerEvent) => {
    if (e.pointerId === this.joyId) {
      this.joyId = null;
      this.joyVec = { x: 0, y: 0 };
      this.joyBase.classList.remove('on');
      return;
    }
    const p = this.camPointers.get(e.pointerId);
    if (p) {
      this.camPointers.delete(e.pointerId);
      const moved = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
      if (moved < 8 && performance.now() - p.t < 350 && this.camPointers.size === 0) this.onTap?.(e.clientX, e.clientY);
      if (this.camPointers.size < 2) this.pinchDist = 0;
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.zoomDelta += Math.sign(e.deltaY) * Math.min(0.25, Math.abs(e.deltaY) * 0.0015);
  };

  /** Call once per frame before reading `move`. */
  poll(): void {
    let x = 0;
    let y = 0;
    if (this.enabled) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) y += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) y -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) x += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) x -= 1;
    }
    const kl = Math.hypot(x, y);
    if (kl > 0) {
      x /= kl;
      y /= kl;
    }
    this.walkHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    if (this.joyId !== null && this.enabled) {
      const jl = Math.hypot(this.joyVec.x, this.joyVec.y);
      if (jl > 0.12) {
        const k = Math.min(1, (jl - 0.12) / 0.78) / jl;
        x = this.joyVec.x * k * jl;
        y = this.joyVec.y * k * jl;
        const m = Math.min(1, (jl - 0.12) / 0.78);
        const l = Math.hypot(x, y) || 1;
        x = (x / l) * m;
        y = (y / l) * m;
      }
    }
    this.move.x = x;
    this.move.y = y;
  }

  consumeOrbit(): { dx: number; dy: number; zoom: number } {
    const r = { dx: this.orbitDX, dy: this.orbitDY, zoom: this.zoomDelta };
    this.orbitDX = 0;
    this.orbitDY = 0;
    this.zoomDelta = 0;
    return r;
  }

  reset(): void {
    this.keys.clear();
    this.joyId = null;
    this.joyVec = { x: 0, y: 0 };
    this.joyBase.classList.remove('on');
    this.camPointers.clear();
  }
}

const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight', 'Space',
]);

/** Physical key, with a fallback for virtual keyboards that send no code. */
function keyCode(e: KeyboardEvent): string {
  if (e.code) return e.code;
  const k = e.key;
  if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
  if (/^[0-9]$/.test(k)) return `Digit${k}`;
  if (k === 'Shift') return 'ShiftLeft';
  if (k === ' ') return 'Space';
  return k; // ArrowUp, Enter, Escape…
}
