import { AUDIO_RADIO_ASSETS, AUDIO_SFX_ASSETS, loadBinaryAsset } from '../assets/manifest';
import { SPEED_OF_SOUND } from '../sim/constants';
import type { AudioEvent, AudioEventKind, RadioCueKind } from '../sim/types';
import type { IAudioEngine } from './api';

type SfxAssetKey = keyof typeof AUDIO_SFX_ASSETS;

const MAX_SOUND_DELAY_SEC = 1.1;
const MAX_EVENTS_PER_FRAME = 18;
const RADIO_COOLDOWN_SEC = 2.2;
const RADIO_SQUELCH_SEC = 0.03;
const AMBIENCE_TARGET_GAIN = 0.16;
const RADIO_OUTPUT_GAIN = 0.85;

const MIN_INTERVAL_BY_KIND: Record<AudioEventKind, number> = {
  RIFLE: 0.05,
  MG: 0.065,
  AUTOCANNON: 0.09,
  TANK_SHELL: 0.16,
  RPG: 0.18,
  EXPLOSION: 0.14,
  ARTILLERY_INCOMING: 0.45,
  SMOKE_POP: 0.2,
  FPV_DETONATE: 0.16,
  NET_SNAP: 0.14,
  DIG: 0.25,
  MEDIC: 0.4,
  ORDER_ACK: 0.12,
  FLAG_CAPTURE: 0.8,
  CRAM: 0.09,
};

const SFX_GAIN_SCALE: Partial<Record<AudioEventKind, number>> = {
  RIFLE: 0.42,
  MG: 0.48,
  AUTOCANNON: 0.62,
  TANK_SHELL: 0.85,
  RPG: 0.6,
  EXPLOSION: 0.9,
  FPV_DETONATE: 0.88,
  ARTILLERY_INCOMING: 0.78,
  SMOKE_POP: 0.48,
  CRAM: 0.58,
};

export class AudioEngine implements IAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Decoded ElevenLabs audio assets (file://-safe via loadBinaryAsset)
  private sfxBuffers = new Map<string, AudioBuffer>();
  private radioBuffers = new Map<RadioCueKind, AudioBuffer>();
  private preloadStarted = false;

  // Continuous FPV drone (real loop + synth fallback) & jamming static nodes
  private droneGain: GainNode | null = null;
  private droneOsc1: OscillatorNode | null = null;
  private droneOsc2: OscillatorNode | null = null;
  private droneLfo: OscillatorNode | null = null;
  private fpvBufferGain: GainNode | null = null;
  private fpvBufferFilter: BiquadFilterNode | null = null;
  private fpvBufferSrc: AudioBufferSourceNode | null = null;
  private usingRealFpvLoop = false;
  private synthDroneStopped = false;
  private lastDroneState = { activeFpv: false, nearestDroneDist: Infinity, signalStrength: 100 };

  private staticGain: GainNode | null = null;
  private staticSrc: AudioBufferSourceNode | null = null;
  private staticFilter: BiquadFilterNode | null = null;

  // Battlefield wind ambience loop
  private ambienceActive = false;
  private ambienceGain: GainNode | null = null;
  private ambienceSrc: AudioBufferSourceNode | null = null;

  // Military VHF radio voiceover chain
  private radioBusIn: BiquadFilterNode | null = null;
  private radioGain: GainNode | null = null;
  private activeRadioSrc: AudioBufferSourceNode | null = null;
  private activeRadioCue: RadioCueKind | null = null;
  private activeRadioEndAt = 0;
  private pendingSquelchSrc: AudioBufferSourceNode | null = null;
  private lastRadioAt = -10;
  private lastRadioCue: RadioCueKind | null = null;

  private muted = false;
  private volume = 0.72;
  private lastPlayedAt = new Map<AudioEventKind, number>();
  private disposed = false;

  public unlock(): void {
    if (this.disposed) return;
    try {
      if (!this.ctx) {
        const AudioCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtor) return;
        this.ctx = new AudioCtor();

        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -16;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.004;
        this.compressor.release.value = 0.14;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume;

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        this.noiseBuffer = this.buildNoiseBuffer(this.ctx, 2.0);
        this.setupDroneLoop(this.ctx);
        this.setupAmbienceBus(this.ctx);
        this.setupRadioChain(this.ctx);
      }

      if (!this.preloadStarted && this.ctx) {
        this.preloadStarted = true;
        this.preloadAllAssets(this.ctx);
      }

      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    } catch {
      // Gracefully ignore missing Web Audio support (e.g. headless browsers)
    }
  }

  public getLoadedBufferCount(): number {
    return this.sfxBuffers.size + this.radioBuffers.size;
  }

  private buildNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // Slightly warmed noise prevents harsh digital hiss
      last = (last + 0.08 * white) / 1.08;
      data[i] = white * 0.72 + last * 0.6;
    }
    return buffer;
  }

  private buildRadioSaturationCurve(amount = 2.4): Float32Array<ArrayBuffer> {
    const samples = 256;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    const norm = Math.tanh(amount);
    for (let i = 0; i < samples; i++) {
      const x = (i / (samples - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * amount) / norm;
    }
    return curve;
  }

  private decodeBuffer(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
    return new Promise<AudioBuffer>((resolve, reject) => {
      const maybePromise = ctx.decodeAudioData(data, resolve, reject);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    });
  }

  private preloadAllAssets(ctx: AudioContext): void {
    const sfxEntries = Object.entries(AUDIO_SFX_ASSETS) as Array<[SfxAssetKey, string]>;
    for (const [key, url] of sfxEntries) {
      void this.loadAndDecodeSfx(ctx, key, url);
    }

    const radioEntries = Object.entries(AUDIO_RADIO_ASSETS) as Array<[RadioCueKind, string]>;
    for (const [cue, url] of radioEntries) {
      void this.loadAndDecodeRadio(ctx, cue, url);
    }
  }

  private async loadAndDecodeSfx(ctx: AudioContext, key: SfxAssetKey, url: string): Promise<void> {
    try {
      const ab = await loadBinaryAsset(url);
      if (this.disposed || this.ctx !== ctx) return;
      const decoded = await this.decodeBuffer(ctx, ab);
      if (this.disposed || this.ctx !== ctx) return;
      this.sfxBuffers.set(key, decoded);

      if (key === 'fpv_loop') {
        this.startFpvBufferLoop(ctx, decoded);
      } else if (key === 'battle_ambience') {
        this.startAmbienceLoop(ctx, decoded);
      }
    } catch {
      // Keep procedural synth fallback active if an SFX fails to load/decode
    }
  }

  private async loadAndDecodeRadio(
    ctx: AudioContext,
    cue: RadioCueKind,
    url: string
  ): Promise<void> {
    try {
      const ab = await loadBinaryAsset(url);
      if (this.disposed || this.ctx !== ctx) return;
      const decoded = await this.decodeBuffer(ctx, ab);
      if (this.disposed || this.ctx !== ctx) return;
      this.radioBuffers.set(cue, decoded);
    } catch {
      // Keep radio silent/fallback chirp safely if a voiceover fails to load/decode
    }
  }

  private setupDroneLoop(ctx: AudioContext): void {
    if (!this.compressor || !this.noiseBuffer) return;

    // Real FPV rotor loop bus (started once fpv_loop decodes)
    this.fpvBufferFilter = ctx.createBiquadFilter();
    this.fpvBufferFilter.type = 'lowpass';
    this.fpvBufferFilter.frequency.value = 4200;
    this.fpvBufferGain = ctx.createGain();
    this.fpvBufferGain.gain.value = 0;
    this.fpvBufferFilter.connect(this.fpvBufferGain);
    this.fpvBufferGain.connect(this.compressor);

    // Procedural synth fallback until fpv_loop MP3 is ready
    this.droneGain = ctx.createGain();
    this.droneGain.gain.value = 0;

    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.value = 320;
    lp.Q.value = 1.6;

    this.droneOsc1 = ctx.createOscillator();
    this.droneOsc1.type = 'sawtooth';
    this.droneOsc1.frequency.value = 126;

    this.droneOsc2 = ctx.createOscillator();
    this.droneOsc2.type = 'triangle';
    this.droneOsc2.frequency.value = 252;

    const g1 = ctx.createGain();
    g1.gain.value = 0.45;
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;

    // Blade-slap modulation LFO
    this.droneLfo = ctx.createOscillator();
    this.droneLfo.type = 'sine';
    this.droneLfo.frequency.value = 18;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 16;
    this.droneLfo.connect(lfoGain);
    lfoGain.connect(this.droneOsc1.frequency);

    this.droneOsc1.connect(g1);
    this.droneOsc2.connect(g2);
    g1.connect(lp);
    g2.connect(lp);
    lp.connect(this.droneGain);
    this.droneGain.connect(this.compressor);

    this.droneOsc1.start();
    this.droneOsc2.start();
    this.droneLfo.start();

    // RF jamming static loop for FPV proximity to Supply Lorries
    this.staticSrc = ctx.createBufferSource();
    this.staticSrc.buffer = this.noiseBuffer;
    this.staticSrc.loop = true;
    this.staticFilter = ctx.createBiquadFilter();
    this.staticFilter.type = 'bandpass';
    this.staticFilter.frequency.value = 2200;
    this.staticFilter.Q.value = 1.4;
    this.staticGain = ctx.createGain();
    this.staticGain.gain.value = 0;

    this.staticSrc.connect(this.staticFilter);
    this.staticFilter.connect(this.staticGain);
    this.staticGain.connect(this.compressor);
    this.staticSrc.start();
  }

  private startFpvBufferLoop(ctx: AudioContext, buffer: AudioBuffer): void {
    if (!this.fpvBufferFilter || this.fpvBufferSrc || this.disposed) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(this.fpvBufferFilter);
      src.start();

      this.fpvBufferSrc = src;
      this.usingRealFpvLoop = true;

      if (this.droneGain) {
        this.droneGain.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      }
      this.stopSynthDrone();
      this.updateDroneLoop(
        this.lastDroneState.activeFpv,
        this.lastDroneState.nearestDroneDist,
        this.lastDroneState.signalStrength
      );
    } catch {
      this.usingRealFpvLoop = false;
    }
  }

  private stopSynthDrone(): void {
    if (this.synthDroneStopped) return;
    this.synthDroneStopped = true;
    try {
      this.droneOsc1?.stop();
      this.droneOsc2?.stop();
      this.droneLfo?.stop();
    } catch {
      // Ignore already-stopped oscillators
    }
    this.droneOsc1 = null;
    this.droneOsc2 = null;
    this.droneLfo = null;
  }

  private setupAmbienceBus(ctx: AudioContext): void {
    if (!this.compressor) return;
    this.ambienceGain = ctx.createGain();
    this.ambienceGain.gain.value = 0;
    this.ambienceGain.connect(this.compressor);
  }

  private startAmbienceLoop(ctx: AudioContext, buffer: AudioBuffer): void {
    if (!this.ambienceGain || this.ambienceSrc || this.disposed) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(this.ambienceGain);
      src.start();
      this.ambienceSrc = src;
      this.applyAmbienceGain(0.55);
    } catch {
      // Ignore loop startup errors gracefully
    }
  }

  private applyAmbienceGain(timeConstant: number): void {
    if (!this.ctx || !this.ambienceGain) return;
    const target = this.ambienceActive && !this.muted ? AMBIENCE_TARGET_GAIN : 0;
    this.ambienceGain.gain.setTargetAtTime(target, this.ctx.currentTime, timeConstant);
  }

  private setupRadioChain(ctx: AudioContext): void {
    if (!this.masterGain) return;

    // Highpass 380 Hz -> Bandpass 1400 Hz (Q=0.9) -> soft-clip WaveShaper -> Gain (~0.85)
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 380;
    highpass.Q.value = 0.7;

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 1400;
    bandpass.Q.value = 0.9;

    const warmth = ctx.createWaveShaper();
    warmth.curve = this.buildRadioSaturationCurve(2.4);
    warmth.oversample = '2x';

    this.radioGain = ctx.createGain();
    this.radioGain.gain.value = RADIO_OUTPUT_GAIN;

    highpass.connect(bandpass);
    bandpass.connect(warmth);
    warmth.connect(this.radioGain);
    // Bypass combat compressor so German callouts stay crisp even during artillery barrages
    this.radioGain.connect(this.masterGain);

    this.radioBusIn = highpass;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
    }
    this.applyAmbienceGain(muted ? 0.05 : 0.2);
    if (muted && this.ctx) {
      this.fpvBufferGain?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      this.droneGain?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      this.staticGain?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setAmbienceActive(active: boolean): void {
    this.ambienceActive = active;
    this.applyAmbienceGain(active ? 0.55 : 0.35);
  }

  public processEvents(
    events: AudioEvent[],
    listenerX: number,
    listenerZ: number,
    cameraZoom: number
  ): void {
    if (this.muted || !this.ctx || !this.compressor || !this.noiseBuffer || this.ctx.state !== 'running') {
      return;
    }

    const now = this.ctx.currentTime;
    const zoomFactor = Math.max(0.55, Math.min(1.15, 0.62 + cameraZoom * 0.24));
    let count = 0;

    for (let i = 0; i < events.length && count < MAX_EVENTS_PER_FRAME; i++) {
      const ev = events[i];
      const minInt = MIN_INTERVAL_BY_KIND[ev.kind] ?? 0.08;
      const prev = this.lastPlayedAt.get(ev.kind) ?? -10;
      if (now - prev < minInt) continue;

      const isUiLike = ev.kind === 'ORDER_ACK' || ev.kind === 'FLAG_CAPTURE' || ev.kind === 'MEDIC';
      const isHeavyOrIncoming =
        ev.kind === 'ARTILLERY_INCOMING' ||
        ev.kind === 'EXPLOSION' ||
        ev.kind === 'FPV_DETONATE' ||
        ev.kind === 'TANK_SHELL';
      const maxRange = isHeavyOrIncoming ? 420 : 340;
      const dist = isUiLike ? 0 : Math.hypot(ev.x - listenerX, ev.z - listenerZ);
      if (!isUiLike && dist > maxRange) continue;

      // Speed-of-sound propagation delay (343 m/s), capped cleanly at 1.1s
      const delay = isUiLike ? 0 : Math.min(MAX_SOUND_DELAY_SEC, dist / SPEED_OF_SOUND);
      const startTime = now + delay;

      const distAtten = isUiLike ? 0.9 : 1 / (1 + dist * 0.0135);
      const gainLevel = Math.max(0.03, Math.min(1.2, ev.intensity * distAtten * zoomFactor));
      const pan = isUiLike ? 0 : Math.max(-0.85, Math.min(0.85, (ev.x - listenerX) / 95));
      const cutoff = isUiLike
        ? 12000
        : Math.max(680, Math.min(13000, 12500 * (1 / (1 + dist * 0.018)) * (0.76 + cameraZoom * 0.22)));

      this.scheduleSound(ev.kind, startTime, gainLevel, pan, cutoff);
      this.lastPlayedAt.set(ev.kind, now);
      count++;
    }
  }

  private resolveSfxBufferKey(kind: AudioEventKind): SfxAssetKey | null {
    switch (kind) {
      case 'RIFLE':
        return Math.random() < 0.5 ? 'rifle_1' : 'rifle_2';
      case 'MG':
        return 'mg_burst';
      case 'AUTOCANNON':
        return 'autocannon';
      case 'TANK_SHELL':
        return 'tank_cannon';
      case 'RPG':
        return 'rpg_launch';
      case 'EXPLOSION':
      case 'FPV_DETONATE':
        return Math.random() < 0.5 ? 'explosion_1' : 'explosion_2';
      case 'ARTILLERY_INCOMING':
        return 'artillery_incoming';
      case 'SMOKE_POP':
        return 'smoke_pop';
      case 'CRAM':
        return 'cram_burst';
      default:
        return null;
    }
  }

  private playSfxBuffer(
    buffer: AudioBuffer,
    startTime: number,
    gainPeak: number,
    pan: number,
    cutoff: number
  ): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    // Slight pitch jitter keeps rapid combat fire sounding natural
    src.playbackRate.value = 0.92 + Math.random() * 0.16;

    const out = this.connectOutput(src, pan, cutoff);
    out.gain.setValueAtTime(gainPeak, startTime);
    src.start(startTime);
  }

  private connectOutput(src: AudioNode, pan: number, cutoff: number): GainNode {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;

    const gain = ctx.createGain();
    src.connect(filter);
    filter.connect(gain);

    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner);
      panner.connect(this.compressor!);
    } else {
      gain.connect(this.compressor!);
    }
    return gain;
  }

  private playNoiseBurst(
    startTime: number,
    duration: number,
    gainPeak: number,
    pan: number,
    cutoff: number,
    filterType: BiquadFilterType = 'bandpass',
    freqStart = 1200,
    freqEnd = 400,
    q = 1.0
  ): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer!;

    const shapeFilter = ctx.createBiquadFilter();
    shapeFilter.type = filterType;
    shapeFilter.Q.value = q;
    shapeFilter.frequency.setValueAtTime(freqStart, startTime);
    shapeFilter.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), startTime + duration);

    src.connect(shapeFilter);
    const out = this.connectOutput(shapeFilter, pan, cutoff);
    out.gain.setValueAtTime(0.0001, startTime);
    out.gain.linearRampToValueAtTime(gainPeak, startTime + Math.min(0.012, duration * 0.15));
    out.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    const offset = Math.random() * 1.1;
    src.start(startTime, offset, duration + 0.03);
    src.stop(startTime + duration + 0.04);
  }

  private playTone(
    startTime: number,
    duration: number,
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    gainPeak: number,
    pan: number,
    cutoff = 6000
  ): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, freqEnd), startTime + duration);
    }

    const out = this.connectOutput(osc, pan, cutoff);
    out.gain.setValueAtTime(0.0001, startTime);
    out.gain.linearRampToValueAtTime(gainPeak, startTime + Math.min(0.008, duration * 0.18));
    out.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.03);
  }

  private scheduleSound(kind: AudioEventKind, t: number, g: number, pan: number, cutoff: number): void {
    const sfxKey = this.resolveSfxBufferKey(kind);
    if (sfxKey) {
      const buf = this.sfxBuffers.get(sfxKey);
      if (buf) {
        const scale = SFX_GAIN_SCALE[kind] ?? 0.65;
        if (kind === 'FPV_DETONATE') {
          this.playTone(t, 0.06, 'square', 960, 210, g * 0.18, pan, cutoff);
        }
        this.playSfxBuffer(buf, t, g * scale, pan, cutoff);
        return;
      }
    }

    // Procedural synth cues for non-sampled events or pre-decode fallback
    switch (kind) {
      case 'RIFLE': {
        this.playNoiseBurst(t, 0.075, g * 0.28, pan, cutoff, 'highpass', 1800, 750, 0.7);
        this.playTone(t, 0.06, 'triangle', 190 + Math.random() * 35, 52, g * 0.16, pan, cutoff);
        break;
      }
      case 'MG': {
        this.playNoiseBurst(t, 0.085, g * 0.34, pan, cutoff, 'bandpass', 1350, 460, 0.85);
        this.playTone(t, 0.065, 'sawtooth', 165, 48, g * 0.18, pan, Math.min(cutoff, 1800));
        break;
      }
      case 'AUTOCANNON': {
        this.playNoiseBurst(t, 0.16, g * 0.45, pan, cutoff, 'bandpass', 620, 140, 0.8);
        this.playTone(t, 0.18, 'triangle', 135, 38, g * 0.42, pan, cutoff);
        break;
      }
      case 'TANK_SHELL': {
        this.playNoiseBurst(t, 0.46, g * 0.75, pan, cutoff, 'lowpass', 1600, 110, 0.7);
        this.playTone(t, 0.38, 'sine', 110, 26, g * 0.85, pan, 600);
        this.playNoiseBurst(t + 0.015, 0.12, g * 0.35, pan, cutoff, 'highpass', 2400, 800, 0.9);
        break;
      }
      case 'RPG': {
        this.playNoiseBurst(t, 0.32, g * 0.42, pan, cutoff, 'bandpass', 900, 2100, 1.3);
        this.playTone(t, 0.14, 'triangle', 220, 80, g * 0.2, pan, 1200);
        break;
      }
      case 'EXPLOSION':
      case 'FPV_DETONATE': {
        if (kind === 'FPV_DETONATE') {
          this.playTone(t, 0.08, 'square', 920, 180, g * 0.25, pan, cutoff);
        }
        this.playTone(t, 0.52, 'sine', 92, 24, g * 0.78, pan, 520);
        this.playNoiseBurst(t, 0.65, g * 0.68, pan, cutoff, 'lowpass', 1400, 130, 0.6);
        this.playNoiseBurst(t + 0.03, 0.38, g * 0.36, pan, cutoff, 'bandpass', 720, 220, 0.9);
        break;
      }
      case 'ARTILLERY_INCOMING': {
        this.playTone(t, 1.15, 'sine', 980, 190, g * 0.26, pan, 2600);
        this.playNoiseBurst(t, 1.15, g * 0.24, pan, cutoff, 'bandpass', 1600, 320, 2.1);
        break;
      }
      case 'SMOKE_POP': {
        this.playTone(t, 0.12, 'sine', 240, 90, g * 0.28, pan, 900);
        this.playNoiseBurst(t + 0.05, 0.68, g * 0.22, pan, Math.min(cutoff, 3800), 'highpass', 2200, 1400, 0.6);
        break;
      }
      case 'NET_SNAP': {
        this.playTone(t, 0.12, 'triangle', 640, 180, g * 0.28, pan, cutoff);
        this.playNoiseBurst(t, 0.1, g * 0.25, pan, cutoff, 'bandpass', 2600, 900, 2.2);
        break;
      }
      case 'DIG': {
        this.playTone(t, 0.18, 'sawtooth', 62, 46, g * 0.16, pan, 280);
        this.playNoiseBurst(t, 0.22, g * 0.2, pan, Math.min(cutoff, 1400), 'bandpass', 480, 260, 1.2);
        break;
      }
      case 'MEDIC': {
        this.playTone(t, 0.14, 'sine', 660, 660, g * 0.18, pan, 4000);
        this.playTone(t + 0.1, 0.22, 'sine', 880, 880, g * 0.16, pan, 4000);
        break;
      }
      case 'ORDER_ACK': {
        // Crisp VHF radio double-chirp
        this.playTone(t, 0.055, 'sine', 1320, 1480, g * 0.16, 0, 5000);
        this.playTone(t + 0.065, 0.05, 'sine', 1760, 1760, g * 0.12, 0, 5000);
        break;
      }
      case 'FLAG_CAPTURE': {
        this.playTone(t, 0.42, 'sawtooth', 261.6, 261.6, g * 0.18, 0, 1400);
        this.playTone(t + 0.14, 0.56, 'sawtooth', 392.0, 392.0, g * 0.18, 0, 1600);
        break;
      }
      case 'CRAM': {
        // Phalanx rapid mechanical brrrt
        this.playTone(t, 0.14, 'sawtooth', 142, 130, g * 0.34, pan, Math.min(cutoff, 2200));
        this.playNoiseBurst(t, 0.15, g * 0.3, pan, cutoff, 'bandpass', 1800, 1200, 1.5);
        break;
      }
    }
  }

  public playRadio(cue: RadioCueKind): void {
    if (
      this.disposed ||
      this.muted ||
      !this.ctx ||
      !this.radioBusIn ||
      !this.noiseBuffer ||
      this.ctx.state !== 'running'
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const isUrgent = cue === 'ARTILLERY' || cue === 'FLAG';
    const isPlaying = this.activeRadioSrc !== null && now < this.activeRadioEndAt;
    const activeIsUrgent = this.activeRadioCue === 'ARTILLERY' || this.activeRadioCue === 'FLAG';
    const sinceLast = now - this.lastRadioAt;

    if (!isUrgent) {
      if (isPlaying || sinceLast < RADIO_COOLDOWN_SEC) return;
    } else {
      if (isPlaying && activeIsUrgent) return;
      if (this.lastRadioCue === cue && sinceLast < RADIO_COOLDOWN_SEC) return;
      if (activeIsUrgent && sinceLast < 0.8) return;
      if (this.activeRadioSrc || this.pendingSquelchSrc) {
        this.stopActiveRadio();
      }
    }

    const buffer = this.radioBuffers.get(cue);
    if (!buffer) {
      // Minimal VHF chirp fallback while voice MP3s are still decoding or unavailable
      this.playRadioSquelch(now, 0.16);
      this.playTone(now + 0.01, 0.055, 'sine', 1240, 1460, 0.11, 0, 4200);
      this.lastRadioAt = now;
      this.lastRadioCue = cue;
      return;
    }

    const voiceStart = now + RADIO_SQUELCH_SEC + 0.004;
    const voiceEnd = voiceStart + buffer.duration;

    this.playRadioSquelch(now, 0.22);

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.radioBusIn);
    src.onended = () => {
      if (this.activeRadioSrc === src) {
        this.activeRadioSrc = null;
        this.activeRadioCue = null;
      }
    };
    src.start(voiceStart);

    this.pendingSquelchSrc = this.playRadioSquelch(voiceEnd + 0.015, 0.18);
    this.activeRadioSrc = src;
    this.activeRadioCue = cue;
    this.activeRadioEndAt = voiceEnd + RADIO_SQUELCH_SEC + 0.02;
    this.lastRadioAt = now;
    this.lastRadioCue = cue;
  }

  private playRadioSquelch(startTime: number, gainPeak: number): AudioBufferSourceNode | null {
    if (!this.ctx || !this.noiseBuffer || !this.radioBusIn) return null;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.2;
    filter.frequency.setValueAtTime(2400, startTime);
    filter.frequency.exponentialRampToValueAtTime(1800, startTime + RADIO_SQUELCH_SEC);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + RADIO_SQUELCH_SEC);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.radioBusIn);

    const maxOffset = Math.max(0, this.noiseBuffer.duration - RADIO_SQUELCH_SEC - 0.05);
    const offset = Math.random() * maxOffset;
    src.start(startTime, offset, RADIO_SQUELCH_SEC + 0.015);
    src.stop(startTime + RADIO_SQUELCH_SEC + 0.02);
    return src;
  }

  private stopActiveRadio(): void {
    try {
      this.activeRadioSrc?.stop();
      this.activeRadioSrc?.disconnect();
    } catch {
      // Ignore already-stopped source
    }
    try {
      this.pendingSquelchSrc?.stop();
      this.pendingSquelchSrc?.disconnect();
    } catch {
      // Ignore already-stopped squelch
    }
    this.activeRadioSrc = null;
    this.activeRadioCue = null;
    this.activeRadioEndAt = 0;
    this.pendingSquelchSrc = null;
  }

  public updateDroneLoop(activeFpv: boolean, nearestDroneDist: number, signalStrength: number): void {
    this.lastDroneState = { activeFpv, nearestDroneDist, signalStrength };
    if (!this.ctx || !this.staticGain) return;
    const now = this.ctx.currentTime;

    if (this.muted || this.ctx.state !== 'running') {
      this.fpvBufferGain?.gain.setTargetAtTime(0, now, 0.06);
      this.droneGain?.gain.setTargetAtTime(0, now, 0.06);
      this.staticGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }

    const jam = Math.max(0, Math.min(1, (85 - signalStrength) / 75));

    if (this.usingRealFpvLoop && this.fpvBufferSrc && this.fpvBufferGain) {
      if (activeFpv) {
        this.fpvBufferGain.gain.setTargetAtTime(0.24, now, 0.08);
        const rate = 1.06 + Math.sin(now * 6.5) * 0.055 + jam * 0.08;
        this.fpvBufferSrc.playbackRate.setTargetAtTime(rate, now, 0.05);
        this.fpvBufferFilter?.frequency.setTargetAtTime(4800 - jam * 800, now, 0.06);
        this.staticGain.gain.setTargetAtTime(jam * 0.16, now, 0.08);
        if (this.staticFilter) {
          this.staticFilter.frequency.setTargetAtTime(1600 + jam * 1900, now, 0.06);
        }
      } else {
        const prox = nearestDroneDist < 75 ? Math.max(0, 1 - nearestDroneDist / 75) : 0;
        this.fpvBufferGain.gain.setTargetAtTime(prox * prox * 0.19, now, 0.12);
        this.fpvBufferSrc.playbackRate.setTargetAtTime(0.9 + prox * 0.18, now, 0.08);
        this.fpvBufferFilter?.frequency.setTargetAtTime(1000 + prox * 3600, now, 0.08);
        this.staticGain.gain.setTargetAtTime(0, now, 0.08);
      }
      return;
    }

    // Fallback synth drone while fpv_loop is still decoding
    if (!this.droneGain || !this.droneOsc1 || !this.droneOsc2) return;
    if (activeFpv) {
      this.droneGain.gain.setTargetAtTime(0.11, now, 0.08);
      this.droneOsc1.frequency.setTargetAtTime(148 + Math.sin(now * 7.2) * 8, now, 0.05);
      this.droneOsc2.frequency.setTargetAtTime(296 + Math.sin(now * 5.8) * 14, now, 0.05);
      this.staticGain.gain.setTargetAtTime(jam * 0.16, now, 0.08);
      if (this.staticFilter) {
        this.staticFilter.frequency.setTargetAtTime(1600 + jam * 1900, now, 0.06);
      }
    } else {
      const prox = nearestDroneDist < 70 ? Math.max(0, 1 - nearestDroneDist / 70) : 0;
      this.droneGain.gain.setTargetAtTime(prox * prox * 0.065, now, 0.12);
      this.droneOsc1.frequency.setTargetAtTime(122, now, 0.08);
      this.droneOsc2.frequency.setTargetAtTime(244, now, 0.08);
      this.staticGain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  public playUiClick(): void {
    if (this.muted || !this.ctx || !this.compressor || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    this.playTone(t, 0.032, 'triangle', 980, 620, 0.14, 0, 5000);
  }

  public dispose(): void {
    this.disposed = true;
    this.stopActiveRadio();
    this.stopSynthDrone();
    try {
      this.fpvBufferSrc?.stop();
      this.ambienceSrc?.stop();
      this.staticSrc?.stop();
      if (this.ctx) {
        void this.ctx.close();
      }
    } catch {
      // Ignore audio teardown errors
    }
    this.fpvBufferSrc = null;
    this.ambienceSrc = null;
    this.staticSrc = null;
    this.sfxBuffers.clear();
    this.radioBuffers.clear();
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.radioBusIn = null;
    this.radioGain = null;
    this.ambienceGain = null;
    this.fpvBufferGain = null;
    this.fpvBufferFilter = null;
  }
}

export function createAudioEngine(): AudioEngine {
  return new AudioEngine();
}
