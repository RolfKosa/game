import type {
  BuildingKind,
  FlagPoint,
  Language,
  RenderSnapshot,
  SoldierState,
  SquadState,
  UnitKind,
  VehicleState,
} from '../sim/types';
import { natoIcon, unitKindToIcon } from './natoIcons';

export interface TacticalPinsUpdateContext {
  visible: boolean;
  lang: Language;
  cameraZoom: number;
  altHeld: boolean;
  pointerX: number;
  pointerY: number;
  projectWorldToScreen: (x: number, y: number, z: number) => { x: number; y: number; inView: boolean } | null;
  getHeightAt: (x: number, z: number) => number;
}

interface PinEntry {
  el: HTMLDivElement;
  sig: string;
  lastX: number;
  lastY: number;
  lastVisible: boolean;
  lastHpPct: number;
  lastSuppPct: number;
  lastAmmoPct: number;
  lastSelected: boolean;
  lastDashOffset: number;
  hpEl: HTMLElement | null;
  suppEl: HTMLElement | null;
  ammoEl: HTMLElement | null;
  ringEl: SVGCircleElement | null;
}

const SVG_RING_CIRCUMFERENCE = 2 * Math.PI * 15; // r = 15 in 36x36 viewBox (~94.25)
const COMBAT_VEHICLES = new Set<UnitKind>(['BRADLEY', 'LEOPARD_2A7V', 'BMP3', 'T90']);

function getFlagSectorName(id: string, name: string, lang: Language): string {
  if (lang === 'en') {
    if (id === 'A') return 'NORTH SLOPE';
    if (id === 'B') return 'EAST RIDGE';
    if (id === 'C') return 'SOUTH ROAD';
    return name.toUpperCase();
  }
  if (id === 'A') return 'NORDHANG';
  if (id === 'B') return 'OSTKAMM';
  if (id === 'C') return 'SÜDWEG';
  return name.toUpperCase();
}

function getBuildingPinLabel(kind: BuildingKind, lang: Language): string {
  if (lang === 'en') {
    switch (kind) {
      case 'HQ':
        return 'HQ';
      case 'BARRACKS':
        return 'BARRACKS';
      case 'FACTORY':
        return 'FACTORY';
      case 'RESEARCH':
        return 'RESEARCH';
      case 'MEDIC_TENT':
        return 'AID STN';
      case 'FOB':
        return 'FOB';
    }
  }
  switch (kind) {
    case 'HQ':
      return 'HQ';
    case 'BARRACKS':
      return 'KASERNE';
    case 'FACTORY':
      return 'FABRIK';
    case 'RESEARCH':
      return 'FORSCHUNG';
    case 'MEDIC_TENT':
      return 'LAZARETT';
    case 'FOB':
      return 'FOB';
  }
}

function getUnitShortName(kind: UnitKind, lang: Language): string {
  if (lang === 'en') {
    switch (kind) {
      case 'RIFLE_SQUAD':
        return 'RIFLE';
      case 'MG_TEAM':
        return 'MG';
      case 'AT_TEAM':
        return 'AT';
      case 'RECON_TEAM':
        return 'RECON';
      case 'ENGINEER_TEAM':
        return 'ENG';
      case 'MEDEVAC_TEAM':
        return 'MED';
      case 'BRADLEY':
        return 'M2A3';
      case 'LEOPARD_2A7V':
        return 'LEO 2';
      case 'BMP3':
        return 'BMP-3';
      case 'T90':
        return 'T-90';
      case 'SUPPLY_LORRY':
        return 'SUP';
      case 'AMMO_TRUCK':
        return 'AMMO';
      case 'DIGGER':
        return 'DIG';
    }
  }
  switch (kind) {
    case 'RIFLE_SQUAD':
      return 'JÄGER';
    case 'MG_TEAM':
      return 'MG';
    case 'AT_TEAM':
      return 'AT';
    case 'RECON_TEAM':
      return 'AUFKL';
    case 'ENGINEER_TEAM':
      return 'PION';
    case 'MEDEVAC_TEAM':
      return 'SAN';
    case 'BRADLEY':
      return 'M2A3';
    case 'LEOPARD_2A7V':
      return 'LEO 2';
    case 'BMP3':
      return 'BMP-3';
    case 'T90':
      return 'T-90';
    case 'SUPPLY_LORRY':
      return 'NACH';
    case 'AMMO_TRUCK':
      return 'MUN';
    case 'DIGGER':
      return 'BAG';
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class TacticalPinsController {
  private readonly layer: HTMLElement;
  private readonly pins = new Map<string, PinEntry>();
  private readonly activeKeys = new Set<string>();
  private readonly soldierById = new Map<number, SoldierState>();
  private visiblePinCount = 0;

  constructor(layer: HTMLElement) {
    this.layer = layer;
  }

  public getVisiblePinCount(): number {
    return this.visiblePinCount;
  }

  private acquirePin(key: string, className: string): PinEntry {
    let entry = this.pins.get(key);
    if (!entry) {
      const el = document.createElement('div');
      el.className = className;
      el.dataset.pinKey = key;
      this.layer.appendChild(el);
      entry = {
        el,
        sig: '',
        lastX: Number.NaN,
        lastY: Number.NaN,
        lastVisible: true,
        lastHpPct: -1,
        lastSuppPct: -1,
        lastAmmoPct: -1,
        lastSelected: false,
        lastDashOffset: Number.NaN,
        hpEl: null,
        suppEl: null,
        ammoEl: null,
        ringEl: null,
      };
      this.pins.set(key, entry);
    }
    return entry;
  }

  private placePin(entry: PinEntry, x: number, y: number): void {
    if (!entry.lastVisible) {
      entry.el.hidden = false;
      entry.lastVisible = true;
    }
    // Snap to 0.5px increments (crisp at 2x Retina, skips subpixel jitter churn)
    const rx = Math.round(x * 2) * 0.5;
    const ry = Math.round(y * 2) * 0.5;
    if (rx !== entry.lastX || ry !== entry.lastY) {
      entry.lastX = rx;
      entry.lastY = ry;
      entry.el.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
    }
    this.visiblePinCount++;
  }

  private hidePin(entry: PinEntry): void {
    if (entry.lastVisible) {
      entry.el.hidden = true;
      entry.lastVisible = false;
    }
  }

  private applySelected(entry: PinEntry, selected: boolean): void {
    if (entry.lastSelected !== selected) {
      entry.lastSelected = selected;
      entry.el.classList.toggle('selected', selected);
    }
  }

  private applyMeters(
    entry: PinEntry,
    hpPct: number,
    hpColor: string,
    suppPct: number,
    ammoPct = -1
  ): void {
    if (entry.hpEl && hpPct !== entry.lastHpPct) {
      entry.lastHpPct = hpPct;
      entry.hpEl.style.width = `${hpPct}%`;
      entry.hpEl.style.backgroundColor = hpColor;
    }
    if (entry.suppEl && suppPct !== entry.lastSuppPct) {
      entry.lastSuppPct = suppPct;
      entry.suppEl.style.width = `${suppPct}%`;
    }
    if (entry.ammoEl && ammoPct >= 0 && ammoPct !== entry.lastAmmoPct) {
      entry.lastAmmoPct = ammoPct;
      entry.ammoEl.style.width = `${ammoPct}%`;
    }
  }

  public update(snapshot: RenderSnapshot, ctx: TacticalPinsUpdateContext): void {
    if (!ctx.visible) {
      if (!this.layer.hidden) this.layer.hidden = true;
      this.visiblePinCount = 0;
      return;
    }
    if (this.layer.hidden) this.layer.hidden = false;

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const minY = 56;
    const maxY = Math.max(minY + 40, vh - 260);

    this.activeKeys.clear();
    this.visiblePinCount = 0;

    // Index living soldiers strictly (exclude dead corpses)
    this.soldierById.clear();
    for (let i = 0; i < snapshot.soldiers.length; i++) {
      const s = snapshot.soldiers[i];
      if (s.alive) {
        this.soldierById.set(s.id, s);
      }
    }

    // 1. Flag sector pins (CoH3 diamond + SVG circular capture progress ring)
    for (let i = 0; i < snapshot.flags.length; i++) {
      const f = snapshot.flags[i];
      const key = `flag:${f.id}`;
      this.activeKeys.add(key);

      const proj = ctx.projectWorldToScreen(f.x, f.y + 4.4, f.z);
      const entry = this.acquirePin(key, 'tpin tpin-flag');

      if (!proj || !proj.inView || proj.x < -30 || proj.x > vw + 30 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      const hoverDist = Math.hypot(ctx.pointerX - proj.x, ctx.pointerY - proj.y);
      const contested =
        f.capturingFaction !== null ||
        (Math.abs(f.captureProgress) > 0.02 && Math.abs(f.captureProgress) < 0.98);
      const showSub = hoverDist < 48 || contested || ctx.cameraZoom >= 1.85 || ctx.altHeld;
      const ownerKey = f.owner ?? 'N';
      const sig = `${ownerKey}|${contested ? 1 : 0}|${showSub ? 1 : 0}|${ctx.lang}`;

      if (entry.sig !== sig) {
        entry.sig = sig;
        entry.lastDashOffset = Number.NaN;
        this.renderFlagPin(entry, f, contested, showSub, ctx.lang);
      }
      this.updateFlagProgressRing(entry, f);
      this.placePin(entry, proj.x, proj.y);
    }

    // 2. Player base building pins (context-aware + 1-pass screen-space declutter)
    const pendingBldPins: Array<{ entry: PinEntry; x: number; y: number; priority: number }> = [];
    for (let i = 0; i < snapshot.buildings.length; i++) {
      const b = snapshot.buildings[i];
      if (!b.alive || b.faction !== snapshot.playerFaction) continue;

      const key = `bld:${b.id}`;
      this.activeKeys.add(key);

      const anchorY = b.y + (b.kind === 'HQ' ? 5.6 : b.kind === 'FACTORY' ? 4.8 : 4.2);
      const proj = ctx.projectWorldToScreen(b.x, anchorY, b.z);
      const entry = this.acquirePin(key, 'tpin tpin-bld');

      if (!proj || !proj.inView || proj.x < -40 || proj.x > vw + 40 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      const hoverDist = Math.hypot(ctx.pointerX - proj.x, ctx.pointerY - proj.y);
      const isConstructing = !b.complete;
      const isProducing = b.productionQueue.length > 0;
      const isCutOff = b.complete && !b.connectedToDepot && b.kind !== 'HQ';
      const isCore = b.kind === 'HQ' || b.kind === 'BARRACKS' || b.kind === 'FACTORY' || b.kind === 'FOB';
      const shouldShow =
        hoverDist < 58 ||
        ctx.altHeld ||
        isConstructing ||
        isProducing ||
        isCutOff ||
        (ctx.cameraZoom < 0.9 && (isCore || ctx.cameraZoom >= 0.72));

      if (!shouldShow) {
        this.hidePin(entry);
        continue;
      }

      const progPct = Math.round(b.progress * 100);
      const qLen = b.productionQueue.length;
      const sig = `${b.kind}|${b.faction}|${isConstructing ? progPct : 'C'}|${qLen}|${isCutOff ? 1 : 0}|${ctx.lang}`;
      if (entry.sig !== sig) {
        entry.sig = sig;
        const label = getBuildingPinLabel(b.kind, ctx.lang);
        const hqIcon = b.kind === 'HQ' ? natoIcon('STAR', 'tpin-bld-ico') : '';
        const stateTag = isConstructing
          ? `<span class="tpin-bld-meta tabular">${progPct}%</span>`
          : isCutOff
            ? `<span class="tpin-bld-warn">${natoIcon('WARNING', 'tpin-bld-warn-ico')}</span>`
            : isProducing
              ? `<span class="tpin-bld-prod tabular">${natoIcon('DOT', 'tpin-bld-dot')}${qLen}</span>`
              : '';
        const facCls = b.faction === 'WEST' ? 'west' : 'east';
        const warnCls = isConstructing ? 'building' : isCutOff ? 'cutoff' : '';
        entry.el.className = `tpin tpin-bld ${facCls} ${warnCls}`.trim();
        entry.el.innerHTML = `<span class="tpin-bld-bar"></span>${hqIcon}<span class="tpin-bld-name">${escapeHtml(label)}</span>${stateTag}`;
      }
      const priority = b.kind === 'HQ' ? 0 : isConstructing || isCutOff ? 1 : isProducing ? 2 : isCore ? 3 : 4;
      pendingBldPins.push({ entry, x: proj.x, y: proj.y, priority });
    }

    // Sort priority (HQ first) then screen Y, and nudge overlapping building labels vertically
    pendingBldPins.sort((a, b) => a.priority - b.priority || a.y - b.y);
    const placedBld: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < pendingBldPins.length; i++) {
      const p = pendingBldPins[i];
      let py = p.y;
      for (let pass = 0; pass < 4; pass++) {
        let shifted = false;
        for (let j = 0; j < placedBld.length; j++) {
          const o = placedBld[j];
          if (Math.abs(p.x - o.x) < 62 && Math.abs(py - o.y) < 19) {
            py = py >= o.y ? o.y + 19 : o.y - 19;
            shifted = true;
          }
        }
        if (!shifted) break;
      }
      py = Math.max(minY, Math.min(maxY, py));
      placedBld.push({ x: p.x, y: py });
      this.placePin(p.entry, p.x, py);
    }

    // 3. Infantry Squad NATO APP-6 tactical pins
    for (let i = 0; i < snapshot.squads.length; i++) {
      const sq = snapshot.squads[i];
      const stats = this.computeLivingSquadStats(sq);
      if (stats.aliveCount <= 0) continue;

      const key = `sq:${sq.id}`;
      this.activeKeys.add(key);

      const baseY = ctx.getHeightAt(sq.center.x, sq.center.z);
      const proj = ctx.projectWorldToScreen(sq.center.x, baseY + 2.85, sq.center.z);
      const entry = this.acquirePin(key, 'tpin tpin-squad');

      if (!proj || !proj.inView || proj.x < -42 || proj.x > vw + 42 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      const hpPct = Math.round(Math.max(0, Math.min(100, stats.avgHpFrac * 100)));
      const suppPct = Math.round(Math.max(0, Math.min(100, sq.avgSuppression)));
      const alertKey = stats.downedCount > 0 ? 'D' : sq.avgSuppression > 50 ? 'S' : sq.inContact ? 'C' : '';
      const sig = `${sq.faction}|${sq.kind}|${stats.aliveCount}|${alertKey}|${ctx.lang}`;

      if (entry.sig !== sig) {
        entry.sig = sig;
        entry.lastHpPct = -1;
        entry.lastSuppPct = -1;
        entry.lastSelected = sq.selected;
        this.renderSquadPin(entry, sq, stats.aliveCount, alertKey, ctx.lang);
      } else {
        this.applySelected(entry, sq.selected);
      }

      const hpBarCol = hpPct < 38 ? '#e45649' : sq.faction === 'WEST' ? '#4da3ff' : '#df5b4e';
      this.applyMeters(entry, hpPct, hpBarCol, suppPct);
      this.placePin(entry, proj.x, proj.y);
    }

    // 4. Vehicle NATO APP-6 tactical pins (replaces 3D floating chevrons!)
    for (let i = 0; i < snapshot.vehicles.length; i++) {
      const vh = snapshot.vehicles[i];
      if (!vh.alive) continue;

      const isCombat = COMBAT_VEHICLES.has(vh.kind);
      const key = `vh:${vh.id}`;
      this.activeKeys.add(key);

      const anchorY = vh.y + (isCombat ? 3.55 : 2.95);
      const proj = ctx.projectWorldToScreen(vh.x, anchorY, vh.z);
      const entry = this.acquirePin(key, 'tpin tpin-vehicle tactical-pin--vehicle');

      if (!proj || !proj.inView || proj.x < -46 || proj.x > vw + 46 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      // Show all combat vehicles; hide idle rear logistics pins on overview zoom to keep HQ/base labels uncluttered
      if (!isCombat) {
        const hoverDist = Math.hypot(ctx.pointerX - proj.x, ctx.pointerY - proj.y);
        const damaged = vh.hp < vh.maxHp * 0.92;
        const showSupport =
          vh.selected ||
          damaged ||
          hoverDist < 54 ||
          ctx.altHeld ||
          (vh.faction === snapshot.playerFaction && ctx.cameraZoom >= 0.95);
        if (!showSupport) {
          this.hidePin(entry);
          continue;
        }
      }

      const hpPct = Math.round(Math.max(0, Math.min(100, (vh.hp / Math.max(1, vh.maxHp)) * 100)));
      const suppPct = Math.round(Math.max(0, Math.min(100, vh.suppression)));
      const ammoPct =
        vh.maxAmmo > 0
          ? Math.round(Math.max(0, Math.min(100, (vh.ammo / vh.maxAmmo) * 100)))
          : vh.maxCargoCrates > 0
            ? Math.round(Math.max(0, Math.min(100, (vh.cargoCrates / vh.maxCargoCrates) * 100)))
            : -1;
      const reloading = vh.fireCooldown > 0.35 && isCombat;
      const lowAmmo = vh.maxAmmo > 0 && vh.ammo <= Math.max(2, vh.maxAmmo * 0.2);
      const statusKey = vh.tracked ? 'T' : reloading ? 'R' : lowAmmo ? 'A' : '';
      const sig = `${vh.faction}|${vh.kind}|${isCombat ? 1 : 0}|${statusKey}|${ctx.lang}`;

      if (entry.sig !== sig) {
        entry.sig = sig;
        entry.lastHpPct = -1;
        entry.lastSuppPct = -1;
        entry.lastAmmoPct = -1;
        entry.lastSelected = vh.selected;
        this.renderVehiclePin(entry, vh, isCombat, statusKey, ctx.lang);
      } else {
        this.applySelected(entry, vh.selected);
      }

      const hpBarCol = hpPct < 35 ? '#e45649' : vh.faction === 'WEST' ? '#4da3ff' : '#df5b4e';
      this.applyMeters(entry, hpPct, hpBarCol, suppPct, ammoPct);
      this.placePin(entry, proj.x, proj.y);
    }

    // Prune stale pins no longer active in snapshot
    for (const [key, entry] of this.pins) {
      if (!this.activeKeys.has(key)) {
        entry.el.remove();
        this.pins.delete(key);
      }
    }
  }

  private computeLivingSquadStats(sq: SquadState): {
    aliveCount: number;
    downedCount: number;
    avgHpFrac: number;
  } {
    let aliveCount = 0;
    let downedCount = 0;
    let hpSum = 0;

    for (let i = 0; i < sq.soldierIds.length; i++) {
      const s = this.soldierById.get(sq.soldierIds[i]);
      if (!s || !s.alive) continue;
      aliveCount++;
      if (s.downed) downedCount++;
      hpSum += Math.max(0, Math.min(1, s.hp / Math.max(1, s.maxHp)));
    }

    return {
      aliveCount,
      downedCount,
      avgHpFrac: aliveCount > 0 ? hpSum / aliveCount : 0,
    };
  }

  private renderFlagPin(
    entry: PinEntry,
    f: FlagPoint,
    contested: boolean,
    showSub: boolean,
    lang: Language
  ): void {
    const ownerCls = f.owner === 'WEST' ? 'west' : f.owner === 'EAST' ? 'east' : 'neutral';
    const sectorName = getFlagSectorName(f.id, f.name, lang);

    entry.el.className = `tpin tpin-flag ${ownerCls}${contested ? ' contested' : ''}`;
    entry.el.innerHTML = `
      <div class="tpin-flag-core">
        <svg class="tpin-flag-ring" viewBox="0 0 36 36" width="34" height="34" aria-hidden="true">
          <circle class="tpin-ring-bg" cx="18" cy="18" r="15" />
          <circle
            class="tpin-ring-fill"
            cx="18"
            cy="18"
            r="15"
            stroke="#e3b341"
            stroke-dasharray="${SVG_RING_CIRCUMFERENCE.toFixed(2)}"
            stroke-dashoffset="${SVG_RING_CIRCUMFERENCE.toFixed(2)}"
          />
        </svg>
        <div class="tpin-flag-diamond"><span>${escapeHtml(f.id)}</span></div>
      </div>
      ${showSub ? `<div class="tpin-flag-sub">${escapeHtml(sectorName)}</div>` : ''}
    `;
    entry.ringEl = entry.el.querySelector('.tpin-ring-fill') as SVGCircleElement | null;
    entry.hpEl = null;
    entry.suppEl = null;
    entry.ammoEl = null;
  }

  private updateFlagProgressRing(entry: PinEntry, f: FlagPoint): void {
    if (!entry.ringEl) return;
    const progress = Math.max(-1, Math.min(1, f.captureProgress));
    const absP = Math.round(Math.abs(progress) * 40) / 40;
    const dashOffset = Math.round(SVG_RING_CIRCUMFERENCE * (1 - absP) * 10) / 10;
    if (dashOffset !== entry.lastDashOffset) {
      entry.lastDashOffset = dashOffset;
      entry.ringEl.setAttribute('stroke-dashoffset', dashOffset.toFixed(1));
      const progColor = progress > 0.01 ? '#4da3ff' : progress < -0.01 ? '#df5b4e' : '#e3b341';
      entry.ringEl.setAttribute('stroke', progColor);
    }
  }

  private renderSquadPin(
    entry: PinEntry,
    sq: SquadState,
    aliveCount: number,
    alertKey: string,
    lang: Language
  ): void {
    const facCls = sq.faction === 'WEST' ? 'west' : 'east';
    const selCls = sq.selected ? ' selected' : '';
    const iconName = unitKindToIcon(sq.kind);

    let alertHtml = '';
    if (alertKey === 'D') {
      alertHtml = `<span class="tpin-sq-alert downed">${natoIcon('MEDIC', 'tpin-alert-ico')}</span>`;
    } else if (alertKey === 'S') {
      alertHtml = `<span class="tpin-sq-alert supp">${natoIcon('WARNING', 'tpin-alert-ico')}</span>`;
    } else if (alertKey === 'C') {
      alertHtml = `<span class="tpin-sq-alert contact">${natoIcon('ATTACK', 'tpin-alert-ico')}</span>`;
    }

    entry.el.className = `tpin tpin-squad ${facCls}${selCls}`;
    entry.el.innerHTML = `
      <div class="tpin-sq-row">
        <span class="tpin-sq-bar"></span>
        <span class="tpin-nato-box">${natoIcon(iconName, 'tpin-unit-ico')}</span>
        <span class="tpin-sq-name">${escapeHtml(getUnitShortName(sq.kind, lang))}</span>
        <span class="tpin-sq-cnt tabular">${aliveCount}</span>
        ${alertHtml}
      </div>
      <div class="tpin-sq-meters">
        <span class="tpin-sq-hp"></span>
        <span class="tpin-sq-supp"></span>
      </div>
    `;
    entry.hpEl = entry.el.querySelector('.tpin-sq-hp');
    entry.suppEl = entry.el.querySelector('.tpin-sq-supp');
    entry.ammoEl = null;
    entry.ringEl = null;
  }

  private renderVehiclePin(
    entry: PinEntry,
    vh: VehicleState,
    isCombat: boolean,
    statusKey: string,
    lang: Language
  ): void {
    const facCls = vh.faction === 'WEST' ? 'west' : 'east';
    const selCls = vh.selected ? ' selected' : '';
    const roleCls = isCombat ? 'combat' : 'support';
    const iconName = unitKindToIcon(vh.kind);

    let statusHtml = '';
    if (statusKey === 'T') {
      statusHtml = `<span class="tpin-vh-status tracked">${natoIcon('WARNING', 'tpin-alert-ico')}</span>`;
    } else if (statusKey === 'R') {
      statusHtml = `<span class="tpin-vh-status reload" title="RELOAD"></span>`;
    } else if (statusKey === 'A') {
      statusHtml = `<span class="tpin-vh-status ammo-low">${natoIcon('SUPPLY', 'tpin-alert-ico')}</span>`;
    }

    const hasAmmoBar = vh.maxAmmo > 0 || vh.maxCargoCrates > 0;
    const ammoBarCls = vh.maxAmmo > 0 ? 'tpin-vh-ammo' : 'tpin-vh-ammo cargo';

    entry.el.className = `tpin tpin-vehicle tactical-pin--vehicle ${facCls} ${roleCls}${selCls}`;
    entry.el.innerHTML = `
      <div class="tpin-sq-row">
        <span class="tpin-sq-bar"></span>
        <span class="tpin-nato-box vehicle">${natoIcon(iconName, 'tpin-unit-ico')}</span>
        <span class="tpin-sq-name">${escapeHtml(getUnitShortName(vh.kind, lang))}</span>
        ${statusHtml}
      </div>
      <div class="tpin-sq-meters vehicle-meters">
        <span class="tpin-sq-hp"></span>
        <span class="tpin-sq-supp"></span>
        ${hasAmmoBar ? `<span class="${ammoBarCls}"></span>` : ''}
      </div>
    `;
    entry.hpEl = entry.el.querySelector('.tpin-sq-hp');
    entry.suppEl = entry.el.querySelector('.tpin-sq-supp');
    entry.ammoEl = hasAmmoBar ? entry.el.querySelector('.tpin-vh-ammo') : null;
    entry.ringEl = null;
  }

  public dispose(): void {
    for (const entry of this.pins.values()) {
      entry.el.remove();
    }
    this.pins.clear();
    this.activeKeys.clear();
    this.soldierById.clear();
    this.visiblePinCount = 0;
  }
}
