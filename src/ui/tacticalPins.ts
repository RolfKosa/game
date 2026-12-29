import type {
  BuildingKind,
  FlagPoint,
  Language,
  RenderSnapshot,
  SoldierState,
  SquadState,
  UnitKind,
} from '../sim/types';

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
  visible: boolean;
}

const SVG_RING_CIRCUMFERENCE = 2 * Math.PI * 15; // r = 15 in 36x36 viewBox (~94.25)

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
        return '★ HQ';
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
      return '★ HQ';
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

function getSquadGlyph(kind: UnitKind): string {
  switch (kind) {
    case 'RIFLE_SQUAD':
      return '▲';
    case 'MG_TEAM':
      return '⚯';
    case 'AT_TEAM':
      return '◈';
    case 'RECON_TEAM':
      return '◎';
    case 'ENGINEER_TEAM':
      return '⚒';
    case 'MEDEVAC_TEAM':
      return '✚';
    default:
      return '●';
  }
}

function getSquadShortName(kind: UnitKind, lang: Language): string {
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
      default:
        return 'SQD';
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
    default:
      return 'TRUPP';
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
      entry = { el, sig: '', visible: true };
      this.pins.set(key, entry);
    }
    return entry;
  }

  private placePin(entry: PinEntry, x: number, y: number): void {
    if (!entry.visible) {
      entry.el.hidden = false;
      entry.visible = true;
    }
    entry.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    this.visiblePinCount++;
  }

  private hidePin(entry: PinEntry): void {
    if (entry.visible) {
      entry.el.hidden = true;
      entry.visible = false;
    }
  }

  public update(snapshot: RenderSnapshot, ctx: TacticalPinsUpdateContext): void {
    if (!ctx.visible) {
      this.layer.hidden = true;
      this.visiblePinCount = 0;
      return;
    }
    this.layer.hidden = false;

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const minY = 44;
    const maxY = Math.max(minY + 40, vh - 196);

    this.activeKeys.clear();
    this.visiblePinCount = 0;

    // Index living soldiers strictly (exclude dead corpses with alive === false & deathTimer > 0)
    this.soldierById.clear();
    for (let i = 0; i < snapshot.soldiers.length; i++) {
      const s = snapshot.soldiers[i];
      if (s.alive) {
        this.soldierById.set(s.id, s);
      }
    }

    // 1. Flag sector pins (compact 28px CoH3 diamond + SVG circular progress ring)
    for (let i = 0; i < snapshot.flags.length; i++) {
      const f = snapshot.flags[i];
      const key = `flag:${f.id}`;
      this.activeKeys.add(key);

      const proj = ctx.projectWorldToScreen(f.x, f.y + 4.4, f.z);
      const entry = this.acquirePin(key, 'tpin tpin-flag');

      if (!proj || !proj.inView || proj.x < -28 || proj.x > vw + 28 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      const hoverDist = Math.hypot(ctx.pointerX - proj.x, ctx.pointerY - proj.y);
      const contested = f.capturingFaction !== null || (Math.abs(f.captureProgress) > 0.02 && Math.abs(f.captureProgress) < 0.98);
      const showSub = hoverDist < 48 || contested || ctx.cameraZoom >= 1.85 || ctx.altHeld;
      const pctBucket = Math.round(Math.max(-1, Math.min(1, f.captureProgress)) * 40);
      const ownerKey = f.owner ?? 'N';
      const sig = `${ownerKey}|${pctBucket}|${contested ? 1 : 0}|${showSub ? 1 : 0}|${ctx.lang}`;

      if (entry.sig !== sig) {
        entry.sig = sig;
        this.renderFlagPin(entry.el, f, contested, showSub, ctx.lang);
      }
      this.placePin(entry, proj.x, proj.y);
    }

    // 2. Player base building pins (hidden in normal close-up; revealed on hover, Alt, construction/production, cutoff, or zoom < 0.90)
    for (let i = 0; i < snapshot.buildings.length; i++) {
      const b = snapshot.buildings[i];
      if (!b.alive || b.faction !== snapshot.playerFaction) continue;

      const key = `bld:${b.id}`;
      this.activeKeys.add(key);

      const anchorY = b.y + (b.kind === 'HQ' ? 5.6 : b.kind === 'FACTORY' ? 4.8 : 4.2);
      const proj = ctx.projectWorldToScreen(b.x, anchorY, b.z);
      const entry = this.acquirePin(key, 'tpin tpin-bld');

      if (!proj || !proj.inView || proj.x < -36 || proj.x > vw + 36 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      const hoverDist = Math.hypot(ctx.pointerX - proj.x, ctx.pointerY - proj.y);
      const isConstructing = !b.complete;
      const isProducing = b.productionQueue.length > 0;
      const isCutOff = b.complete && !b.connectedToDepot && b.kind !== 'HQ';
      const shouldShow =
        hoverDist < 58 ||
        ctx.altHeld ||
        isConstructing ||
        isProducing ||
        isCutOff ||
        ctx.cameraZoom < 0.9;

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
        const stateTag = isConstructing
          ? `<span class="tpin-bld-meta tabular">${progPct}%</span>`
          : isCutOff
            ? `<span class="tpin-bld-warn">⚠</span>`
            : isProducing
              ? `<span class="tpin-bld-prod tabular">●${qLen}</span>`
              : '';
        const facCls = b.faction === 'WEST' ? 'west' : 'east';
        const warnCls = isConstructing ? 'building' : isCutOff ? 'cutoff' : '';
        entry.el.className = `tpin tpin-bld ${facCls} ${warnCls}`.trim();
        entry.el.innerHTML = `<span class="tpin-bld-bar"></span><span class="tpin-bld-name">${escapeHtml(label)}</span>${stateTag}`;
      }
      this.placePin(entry, proj.x, proj.y);
    }

    // 3. Squad tactical pills (compact 20px-tall pill; strictly counts s.alive members, never dead corpses!)
    for (let i = 0; i < snapshot.squads.length; i++) {
      const sq = snapshot.squads[i];
      const stats = this.computeLivingSquadStats(sq);
      if (stats.aliveCount <= 0) continue;

      const key = `sq:${sq.id}`;
      this.activeKeys.add(key);

      const baseY = ctx.getHeightAt(sq.center.x, sq.center.z);
      const proj = ctx.projectWorldToScreen(sq.center.x, baseY + 2.8, sq.center.z);
      const entry = this.acquirePin(key, 'tpin tpin-squad');

      if (!proj || !proj.inView || proj.x < -36 || proj.x > vw + 36 || proj.y < minY || proj.y > maxY) {
        this.hidePin(entry);
        continue;
      }

      const hpBucket = Math.round(stats.avgHpFrac * 20);
      const suppBucket = Math.round(Math.max(0, Math.min(100, sq.avgSuppression)) / 10);
      const alertKey = stats.downedCount > 0 ? 'D' : sq.avgSuppression > 50 ? 'S' : sq.inContact ? 'C' : '';
      const sig = `${sq.faction}|${sq.kind}|${stats.aliveCount}|${sq.selected ? 1 : 0}|${hpBucket}|${suppBucket}|${alertKey}|${ctx.lang}`;

      if (entry.sig !== sig) {
        entry.sig = sig;
        this.renderSquadPin(entry.el, sq, stats.aliveCount, stats.avgHpFrac, alertKey, ctx.lang);
      }
      this.placePin(entry, proj.x, proj.y);
    }

    // Prune stale pins no longer in active snapshot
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
    el: HTMLDivElement,
    f: FlagPoint,
    contested: boolean,
    showSub: boolean,
    lang: Language
  ): void {
    const ownerCls = f.owner === 'WEST' ? 'west' : f.owner === 'EAST' ? 'east' : 'neutral';
    const progress = Math.max(-1, Math.min(1, f.captureProgress));
    const absP = Math.abs(progress);
    const dashOffset = SVG_RING_CIRCUMFERENCE * (1 - absP);
    const progColor = progress > 0.01 ? '#4f94ea' : progress < -0.01 ? '#df5b4e' : '#e8c547';
    const sectorName = getFlagSectorName(f.id, f.name, lang);

    el.className = `tpin tpin-flag ${ownerCls}${contested ? ' contested' : ''}`;
    el.innerHTML = `
      <div class="tpin-flag-core">
        <svg class="tpin-flag-ring" viewBox="0 0 36 36" width="34" height="34" aria-hidden="true">
          <circle class="tpin-ring-bg" cx="18" cy="18" r="15" />
          <circle
            class="tpin-ring-fill"
            cx="18"
            cy="18"
            r="15"
            stroke="${progColor}"
            stroke-dasharray="${SVG_RING_CIRCUMFERENCE.toFixed(2)}"
            stroke-dashoffset="${dashOffset.toFixed(2)}"
          />
        </svg>
        <div class="tpin-flag-diamond"><span>${escapeHtml(f.id)}</span></div>
      </div>
      ${showSub ? `<div class="tpin-flag-sub">${escapeHtml(sectorName)}</div>` : ''}
    `;
  }

  private renderSquadPin(
    el: HTMLDivElement,
    sq: SquadState,
    aliveCount: number,
    avgHpFrac: number,
    alertKey: string,
    lang: Language
  ): void {
    const facCls = sq.faction === 'WEST' ? 'west' : 'east';
    const selCls = sq.selected ? ' selected' : '';
    const hpPct = Math.round(avgHpFrac * 100);
    const suppPct = Math.round(Math.max(0, Math.min(100, sq.avgSuppression)));
    const hpBarCol = hpPct < 38 ? '#e45649' : sq.faction === 'WEST' ? '#6cc37c' : '#df5b4e';

    let alertHtml = '';
    if (alertKey === 'D') {
      alertHtml = '<span class="tpin-sq-alert downed">✚</span>';
    } else if (alertKey === 'S') {
      alertHtml = '<span class="tpin-sq-alert supp">⚠</span>';
    } else if (alertKey === 'C') {
      alertHtml = '<span class="tpin-sq-alert contact">⚔</span>';
    }

    el.className = `tpin tpin-squad ${facCls}${selCls}`;
    el.innerHTML = `
      <div class="tpin-sq-row">
        <span class="tpin-sq-bar"></span>
        <span class="tpin-sq-glyph">${getSquadGlyph(sq.kind)}</span>
        <span class="tpin-sq-name">${escapeHtml(getSquadShortName(sq.kind, lang))}</span>
        <span class="tpin-sq-cnt tabular">${aliveCount}</span>
        ${alertHtml}
      </div>
      <div class="tpin-sq-meters">
        <span class="tpin-sq-hp" style="width:${hpPct}%;background:${hpBarCol}"></span>
        ${suppPct > 4 ? `<span class="tpin-sq-supp" style="width:${suppPct}%"></span>` : ''}
      </div>
    `;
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
