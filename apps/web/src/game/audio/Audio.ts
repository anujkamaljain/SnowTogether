/**
 * Procedural audio — every sound is synthesized with WebAudio at runtime
 * (no audio files): snow-crunch footsteps, wind, fire crackle, bell chimes,
 * pickups, countdown, fanfare, firework whistle/boom and an original
 * music-box waltz.
 */

const NOTE = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

// Original 16-bar waltz melody (MIDI note, beats). 3/4 time.
const MELODY: [number, number][] = [
  [76, 1], [79, 1], [84, 1],
  [83, 2], [79, 1],
  [81, 1], [77, 1], [81, 1],
  [79, 3],
  [76, 1], [79, 1], [84, 1],
  [86, 2], [84, 1],
  [83, 1], [79, 1], [76, 1],
  [74, 3],
  [77, 1], [81, 1], [86, 1],
  [84, 2], [81, 1],
  [79, 1], [76, 1], [84, 1],
  [83, 3],
  [81, 1], [84, 1], [89, 1],
  [88, 2], [86, 1],
  [84, 1], [79, 1], [83, 1],
  [84, 3],
];
// One bass/chord root per bar.
const BASS: number[][] = [
  [48, 55, 64], [43, 50, 59], [41, 48, 57], [48, 55, 64],
  [48, 55, 64], [43, 50, 59], [40, 47, 55], [43, 50, 59],
  [38, 45, 53], [41, 48, 57], [48, 55, 64], [43, 50, 59],
  [41, 48, 57], [40, 48, 55], [43, 50, 59], [48, 55, 64],
];
const BPM = 92;

export class AudioFx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private music!: GainNode;
  private ambience!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private fireGain!: GainNode;
  private noise!: AudioBuffer;
  private crackle!: AudioBuffer;
  private muted = false;
  private musicOn = true;
  private musicTimer: number | null = null;
  private musicNextTime = 0;
  private musicStep = 0;
  private musicBarBeat = 0;
  private lastStep = 0;
  private lastFire = -1;
  private lastWind = -1;

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture. Idempotent. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.music = ctx.createGain();
    this.music.gain.value = this.musicOn ? 0.32 : 0;
    this.music.connect(this.master);
    this.ambience = ctx.createGain();
    this.ambience.gain.value = 0.9;
    this.ambience.connect(this.master);

    // White-ish noise buffer reused by many sounds.
    const len = ctx.sampleRate * 3;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965538;
      d[i] = (b0 + b1 + w * 0.1848) * 0.35;
    }
    // Fire crackle: sparse random clicks.
    this.crackle = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const c = this.crackle.getChannelData(0);
    for (let i = 0; i < c.length; i++) {
      if (Math.random() < 0.0009) {
        const amp = 0.3 + Math.random() * 0.7;
        const n = 30 + Math.floor(Math.random() * 220);
        for (let k = 0; k < n && i + k < c.length; k++) c[i + k] = (Math.random() * 2 - 1) * amp * Math.exp(-k / (n * 0.25));
        i += n;
      } else {
        c[i] = (Math.random() * 2 - 1) * 0.012;
      }
    }

    // Wind bed.
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 420;
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.16;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.ambience);
    wind.start();
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 220;
    lfo.connect(lfoGain).connect(this.windFilter.frequency);
    lfo.start();

    // Fire bed (volume driven by proximity).
    const fire = ctx.createBufferSource();
    fire.buffer = this.crackle;
    fire.loop = true;
    const fireHp = ctx.createBiquadFilter();
    fireHp.type = 'highpass';
    fireHp.frequency.value = 900;
    this.fireGain = ctx.createGain();
    this.fireGain.gain.value = 0;
    fire.connect(fireHp).connect(this.fireGain).connect(this.ambience);
    fire.start();

    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) void this.ctx.suspend();
      else void this.ctx.resume();
    });
    if (this.musicOn) this.startMusic();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05);
  }

  setMusic(on: boolean): void {
    this.musicOn = on;
    if (!this.ctx) return;
    this.music.gain.setTargetAtTime(on ? 0.32 : 0, this.ctx.currentTime, 0.3);
    if (on) this.startMusic();
    else this.stopMusic();
  }

  /** 0..1 proximity to the bonfire; wind strength 0..1. */
  setAmbience(fire: number, wind = 0.5): void {
    if (!this.ctx) return;
    if (Math.abs(fire - this.lastFire) < 0.02 && Math.abs(wind - this.lastWind) < 0.02) return;
    this.lastFire = fire;
    this.lastWind = wind;
    const t = this.ctx.currentTime;
    this.fireGain.gain.setTargetAtTime(fire * 0.55, t, 0.4);
    this.windGain.gain.setTargetAtTime(0.06 + wind * 0.16, t, 0.8);
  }

  private env(g: GainNode, t: number, a: number, peak: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + decay);
  }

  private noiseBurst(t: number, dur: number, type: BiquadFilterType, freq: number, gain: number, q = 0.8, dest?: AudioNode): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, 0.004, gain, dur);
    src.connect(f).connect(g).connect(dest ?? this.sfx);
    src.start(t, Math.random() * 2, dur + 0.05);
  }

  private tone(t: number, freq: number, dur: number, type: OscillatorType, gain: number, dest?: AudioNode, attack = 0.005): OscillatorNode {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    this.env(g, t, attack, gain, dur);
    o.connect(g).connect(dest ?? this.sfx);
    o.start(t);
    o.stop(t + attack + dur + 0.05);
    return o;
  }

  /** Snow crunch. volume 0..1 */
  footstep(volume = 1): void {
    if (!this.ready) return;
    const now = this.ctx!.currentTime;
    if (now - this.lastStep < 0.12) return;
    this.lastStep = now;
    this.noiseBurst(now, 0.07 + Math.random() * 0.03, 'bandpass', 1100 + Math.random() * 900, 0.32 * volume, 0.9);
    this.noiseBurst(now + 0.012, 0.05, 'highpass', 2800, 0.08 * volume);
  }

  /** Bell chime; `step` picks a pentatonic note. */
  chime(step = 0): void {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    const scale = [0, 2, 4, 7, 9, 12, 14, 16];
    const base = 72 + scale[((step % scale.length) + scale.length) % scale.length]!;
    const f = NOTE(base);
    this.tone(t, f, 1.4, 'sine', 0.22);
    this.tone(t, f * 2.76, 0.6, 'sine', 0.06);
    this.tone(t, f * 5.4, 0.25, 'sine', 0.03);
  }

  sparkle(): void {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    for (let i = 0; i < 5; i++) this.tone(t + i * 0.045, NOTE(88 + i * 2 + Math.floor(Math.random() * 3)), 0.25, 'sine', 0.05);
  }

  pickup(pitch = 0): void {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(t, NOTE(83 + pitch), 0.12, 'triangle', 0.2);
    this.tone(t + 0.07, NOTE(90 + pitch), 0.32, 'triangle', 0.2);
    this.tone(t + 0.07, NOTE(102 + pitch), 0.18, 'sine', 0.04);
  }

  pop(): void {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(900, t);
    o.frequency.exponentialRampToValueAtTime(180, t + 0.12);
    const g = ctx.createGain();
    this.env(g, t, 0.003, 0.25, 0.12);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + 0.2);
  }

  click(): void {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 1800, 0.03, 'triangle', 0.05);
  }

  error(): void {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(t, 330, 0.14, 'triangle', 0.15);
    this.tone(t + 0.12, 247, 0.22, 'triangle', 0.15);
  }

  countdown(final: boolean): void {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    if (final) {
      this.tone(t, NOTE(84), 0.6, 'square', 0.08);
      this.tone(t, NOTE(91), 0.6, 'triangle', 0.14);
      this.tone(t, NOTE(96), 0.7, 'sine', 0.1);
    } else {
      this.tone(t, NOTE(79), 0.18, 'square', 0.06);
      this.tone(t, NOTE(79), 0.22, 'sine', 0.12);
    }
  }

  fanfare(win = true): void {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    lp.connect(this.sfx);
    const seq = win ? [60, 64, 67, 72, 67, 72, 76] : [60, 64, 67, 72];
    const durs = win ? [0.14, 0.14, 0.14, 0.32, 0.12, 0.14, 0.9] : [0.16, 0.16, 0.16, 0.8];
    let at = t;
    seq.forEach((m, i) => {
      const d = durs[i]!;
      this.tone(at, NOTE(m), d + 0.1, 'sawtooth', 0.07, lp, 0.02);
      this.tone(at, NOTE(m + 12), d + 0.1, 'triangle', 0.05, lp, 0.02);
      at += d;
    });
  }

  whoosh(): void {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(2400, t + 0.5);
    f.frequency.exponentialRampToValueAtTime(500, t + 1.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.35, t + 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(t, 0, 1.3);
  }

  whistle(): void {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    const dur = 0.9 + Math.random() * 0.5;
    o.frequency.setValueAtTime(500 + Math.random() * 200, t);
    o.frequency.exponentialRampToValueAtTime(1500 + Math.random() * 700, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.035, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** Firework boom; distance in meters adds delay + softness. */
  boom(distance = 40): void {
    if (!this.ready) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime + Math.min(0.5, distance / 343);
    const vol = Math.min(1, 26 / Math.max(10, distance));
    this.noiseBurst(t, 1.1, 'lowpass', 260 + Math.random() * 120, 0.55 * vol, 0.5);
    this.noiseBurst(t + 0.02, 0.5, 'bandpass', 1400, 0.08 * vol);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.5);
    const g = ctx.createGain();
    this.env(g, t, 0.005, 0.4 * vol, 0.55);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + 0.7);
    // Crackle tail on some shells.
    if (Math.random() < 0.4) for (let i = 0; i < 8; i++) this.noiseBurst(t + 0.35 + Math.random() * 0.6, 0.03, 'highpass', 3000, 0.05 * vol);
  }

  // ── Music box ────────────────────────────────────────────────────────────
  private startMusic(): void {
    if (!this.ctx || this.musicTimer !== null) return;
    this.musicNextTime = this.ctx.currentTime + 0.3;
    this.musicStep = 0;
    this.musicBarBeat = 0;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 120);
  }

  private stopMusic(): void {
    if (this.musicTimer !== null) clearInterval(this.musicTimer);
    this.musicTimer = null;
  }

  private scheduleMusic(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const beat = 60 / BPM;
    while (this.musicNextTime < ctx.currentTime + 0.4) {
      const [midi, beats] = MELODY[this.musicStep]!;
      const t = this.musicNextTime;
      const totalBeats = this.musicBarBeat;
      const bar = Math.floor(totalBeats / 3) % BASS.length;
      // Music-box voice.
      const f = NOTE(midi);
      this.tone(t, f, beats * beat * 1.4, 'sine', 0.16, this.music, 0.004);
      this.tone(t, f * 3, 0.25, 'sine', 0.025, this.music, 0.002);
      this.tone(t, f * 4.2, 0.12, 'sine', 0.012, this.music, 0.002);
      // Soft waltz accompaniment on each beat.
      for (let b = 0; b < beats; b++) {
        const beatInBar = (totalBeats + b) % 3;
        const chord = BASS[Math.floor((totalBeats + b) / 3) % BASS.length]!;
        const bt = t + b * beat;
        if (beatInBar === 0) this.tone(bt, NOTE(chord[0]!), beat * 1.6, 'triangle', 0.07, this.music, 0.01);
        else {
          this.tone(bt, NOTE(chord[1]! + 12), beat * 0.7, 'sine', 0.035, this.music, 0.01);
          this.tone(bt, NOTE(chord[2]! + 12), beat * 0.7, 'sine', 0.03, this.music, 0.01);
        }
      }
      void bar;
      this.musicBarBeat += beats;
      this.musicNextTime += beats * beat;
      this.musicStep = (this.musicStep + 1) % MELODY.length;
      if (this.musicStep === 0) {
        // Breathe between loops.
        this.musicNextTime += beat * 6;
        this.musicBarBeat = 0;
      }
    }
  }
}

export const audio = new AudioFx();
