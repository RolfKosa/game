import { getTranslations } from '../i18n/translations';
import type { DroneState, Language } from '../sim/types';

export interface FpvOverlayCallbacks {
  onExit: () => void;
}

export class FpvOverlay {
  private root: HTMLElement;
  private callbacks: FpvOverlayCallbacks;
  private mounted = false;
  private lastLang: Language | null = null;

  private staticEl!: HTMLElement;
  private modeEl!: HTMLElement;
  private armedEl!: HTMLElement;
  private altEl!: HTMLElement;
  private spdEl!: HTMLElement;
  private batValEl!: HTMLElement;
  private batFillEl!: HTMLElement;
  private sigValEl!: HTMLElement;
  private sigFillEl!: HTMLElement;
  private warnEl!: HTMLElement;
  private controlsEl!: HTMLElement;
  private exitBtn!: HTMLButtonElement;
  private overlayEl!: HTMLElement;
  private altLabelEl!: HTMLElement;
  private spdLabelEl!: HTMLElement;
  private batLabelEl!: HTMLElement;
  private sigLabelEl!: HTMLElement;

  constructor(root: HTMLElement, callbacks: FpvOverlayCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
  }

  private ensureMounted(lang: Language): void {
    if (this.mounted) {
      if (this.lastLang !== lang) {
        this.applyLanguage(lang);
      }
      return;
    }

    this.root.innerHTML = `
      <div class="fpv-overlay" data-testid="fpv-overlay">
        <div class="fpv-scanlines"></div>
        <div class="fpv-static" data-fpv="static" style="opacity:0"></div>
        <div class="fpv-osd-top">
          <div style="display:flex;flex-direction:column;gap:5px">
            <div class="fpv-stat">
              <span data-fpv="mode-label"></span>
              <span data-fpv="armed" style="color:#ffd166;font-weight:700"></span>
            </div>
            <div class="fpv-stat">
              <span><span data-fpv="alt-label"></span> <strong data-fpv="alt">0.0</strong> m</span>
              <span>|</span>
              <span><span data-fpv="spd-label"></span> <strong data-fpv="spd">0.0</strong> m/s</span>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px">
            <div class="fpv-stat">
              <span data-fpv="sig-label"></span>
              <div class="fpv-bar"><div class="fpv-bar-fill" data-fpv="sig-fill"></div></div>
              <strong data-fpv="sig-val">100%</strong>
            </div>
            <button type="button" class="fpv-exit-btn" data-fpv="exit" data-testid="fpv-exit-btn"></button>
          </div>
        </div>
        <div class="fpv-warn" data-fpv="warn" hidden></div>
        <svg class="fpv-reticle" viewBox="0 0 140 140" fill="none" aria-hidden="true">
          <circle cx="70" cy="70" r="38" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.72" />
          <line x1="16" y1="70" x2="54" y2="70" stroke="currentColor" stroke-width="1.4" />
          <line x1="86" y1="70" x2="124" y2="70" stroke="currentColor" stroke-width="1.4" />
          <line x1="70" y1="16" x2="70" y2="54" stroke="currentColor" stroke-width="1.4" />
          <line x1="70" y1="86" x2="70" y2="124" stroke="currentColor" stroke-width="1.4" />
          <circle cx="70" cy="70" r="3" fill="currentColor" />
          <path d="M22 30 L10 30 L10 42" stroke="currentColor" stroke-width="1.6" stroke-opacity="0.65" />
          <path d="M118 30 L130 30 L130 42" stroke="currentColor" stroke-width="1.6" stroke-opacity="0.65" />
          <path d="M22 110 L10 110 L10 98" stroke="currentColor" stroke-width="1.6" stroke-opacity="0.65" />
          <path d="M118 110 L130 110 L130 98" stroke="currentColor" stroke-width="1.6" stroke-opacity="0.65" />
        </svg>
        <div class="fpv-osd-bottom">
          <div class="fpv-stat">
            <span data-fpv="bat-label"></span>
            <div class="fpv-bar"><div class="fpv-bar-fill" data-fpv="bat-fill"></div></div>
            <strong data-fpv="bat-val">82s</strong>
          </div>
          <div class="fpv-stat" data-fpv="controls"></div>
        </div>
      </div>
    `;

    this.overlayEl = this.root.querySelector('.fpv-overlay') as HTMLElement;
    this.staticEl = this.root.querySelector('[data-fpv="static"]') as HTMLElement;
    this.modeEl = this.root.querySelector('[data-fpv="mode-label"]') as HTMLElement;
    this.armedEl = this.root.querySelector('[data-fpv="armed"]') as HTMLElement;
    this.altLabelEl = this.root.querySelector('[data-fpv="alt-label"]') as HTMLElement;
    this.spdLabelEl = this.root.querySelector('[data-fpv="spd-label"]') as HTMLElement;
    this.batLabelEl = this.root.querySelector('[data-fpv="bat-label"]') as HTMLElement;
    this.sigLabelEl = this.root.querySelector('[data-fpv="sig-label"]') as HTMLElement;
    this.altEl = this.root.querySelector('[data-fpv="alt"]') as HTMLElement;
    this.spdEl = this.root.querySelector('[data-fpv="spd"]') as HTMLElement;
    this.batValEl = this.root.querySelector('[data-fpv="bat-val"]') as HTMLElement;
    this.batFillEl = this.root.querySelector('[data-fpv="bat-fill"]') as HTMLElement;
    this.sigValEl = this.root.querySelector('[data-fpv="sig-val"]') as HTMLElement;
    this.sigFillEl = this.root.querySelector('[data-fpv="sig-fill"]') as HTMLElement;
    this.warnEl = this.root.querySelector('[data-fpv="warn"]') as HTMLElement;
    this.controlsEl = this.root.querySelector('[data-fpv="controls"]') as HTMLElement;
    this.exitBtn = this.root.querySelector('[data-fpv="exit"]') as HTMLButtonElement;

    this.exitBtn.addEventListener('click', () => this.callbacks.onExit());
    this.mounted = true;
    this.applyLanguage(lang);
  }

  private applyLanguage(lang: Language): void {
    const t = getTranslations(lang);
    this.modeEl.textContent = t.fpv.modeLabel;
    this.armedEl.textContent = `[${t.fpv.armed}]`;
    this.altLabelEl.textContent = t.fpv.alt;
    this.spdLabelEl.textContent = t.fpv.spd;
    this.batLabelEl.textContent = t.fpv.bat;
    this.sigLabelEl.textContent = t.fpv.sig;
    this.controlsEl.textContent = t.fpv.controls;
    this.exitBtn.textContent = t.fpv.exit;
    this.lastLang = lang;
  }

  public update(drone: DroneState | null, groundY: number, lang: Language): void {
    if (!drone) {
      this.root.hidden = true;
      return;
    }

    this.ensureMounted(lang);
    this.root.hidden = false;

    const t = getTranslations(lang);
    const agl = Math.max(0, drone.y - groundY);
    const speed = Math.hypot(drone.vx, drone.vy, drone.vz);
    const batPct = Math.max(0, Math.min(100, (drone.battery / Math.max(1, drone.maxBattery)) * 100));
    const sigPct = Math.max(0, Math.min(100, drone.signal));

    this.altEl.textContent = agl.toFixed(1);
    this.spdEl.textContent = speed.toFixed(1);
    this.batValEl.textContent = `${Math.ceil(drone.battery)}s`;
    this.batFillEl.style.width = `${batPct.toFixed(0)}%`;
    this.sigValEl.textContent = `${Math.round(sigPct)}%`;
    this.sigFillEl.style.width = `${sigPct.toFixed(0)}%`;

    const jamming = drone.jammed || sigPct < 75;
    const lowBat = batPct < 20;
    const staticOpacity = drone.jammed
      ? 0.78
      : sigPct < 88
      ? Math.min(0.68, ((88 - sigPct) / 88) * 0.74)
      : 0.04;

    this.staticEl.style.opacity = staticOpacity.toFixed(2);
    this.overlayEl.style.color = jamming || lowBat ? '#ffc15c' : '#63f09b';

    if (jamming) {
      this.warnEl.hidden = false;
      this.warnEl.textContent = t.fpv.jammingWarning;
    } else if (lowBat) {
      this.warnEl.hidden = false;
      this.warnEl.textContent = t.fpv.lowBattery;
    } else {
      this.warnEl.hidden = true;
    }
  }
}
