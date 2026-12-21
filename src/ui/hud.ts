import { PORTRAIT_ASSETS } from '../assets/manifest';
import { getTranslations } from '../i18n/translations';
import {
  ARTILLERY_COST,
  BUILDING_SPECS,
  FORTIFICATION_SPECS,
  MAP_SIZE,
  UNIT_SPECS,
} from '../sim/constants';
import type {
  BuildingKind,
  DrillKind,
  Faction,
  FortificationKind,
  Language,
  RenderSnapshot,
  SoldierState,
  SquadState,
  Stance,
  TrenchShape,
  TrenchType,
  UnitKind,
  Vec2,
  VehicleState,
} from '../sim/types';

export type PaletteTab = 'units' | 'trenches' | 'base';

export interface OffscreenAlert {
  id: string;
  kind: 'FLAG' | 'COMBAT';
  label: string;
  worldX: number;
  worldZ: number;
  screenX: number;
  screenY: number;
  angleDeg: number;
}

export type ActiveTool =
  | { kind: 'NONE' }
  | { kind: 'GARRISON' }
  | { kind: 'FORTIFY' }
  | { kind: 'SMOKE' }
  | { kind: 'MOVE' }
  | { kind: 'ATTACK' }
  | { kind: 'ARTILLERY' }
  | { kind: 'TRENCH_DRAW'; shape: TrenchShape; trenchType: TrenchType }
  | { kind: 'PLACE_FORT'; fortKind: FortificationKind }
  | { kind: 'BUILD_STRUCTURE'; buildingKind: BuildingKind }
  | { kind: 'SANDBOX_SPAWN'; faction: Faction; unitKind: UnitKind }
  | { kind: 'SANDBOX_ARTILLERY' };

export interface HudViewState {
  visible: boolean;
  lang: Language;
  muted: boolean;
  fps: number;
  coverLensActive: boolean;
  floorViewActive: boolean;
  paletteTab: PaletteTab;
  trenchShape: TrenchShape;
  trenchType: TrenchType;
  activeTool: ActiveTool;
  trenchPointCount: number;
  sandboxOpen: boolean;
  sandboxFaction: Faction;
  sandboxInstantBuild: boolean;
  cameraTarget: Vec2;
  cameraZoom: number;
  toastText: string | null;
  tutorialActive: boolean;
  tutorialStep: number | null;
  offscreenAlerts: OffscreenAlert[];
}

export interface HudCallbacks {
  onTogglePause: () => void;
  onSetSpeed: (speed: number) => void;
  onToggleCoverLens: () => void;
  onToggleFloorView: () => void;
  onToggleSandbox: () => void;
  onOpenSaveLoad: () => void;
  onOpenAar: () => void;
  onToggleLang: () => void;
  onToggleMute: () => void;
  onOpenHelp: () => void;
  onOpenMenu: () => void;
  onMinimapClick: (x: number, z: number) => void;
  onJumpToWorld: (x: number, z: number) => void;
  onQuickSelectUnit: (kind: 'SQUAD' | 'VEHICLE', id: number, focus: boolean) => void;
  onSetDrill: (drill: DrillKind) => void;
  onSetStance: (stance: Stance) => void;
  onStartMoveTool: () => void;
  onStartAttackTool: () => void;
  onStartArtilleryTool: () => void;
  onStartGarrisonTool: () => void;
  onExitGarrison: () => void;
  onStartFortifyTool: () => void;
  onStartSmokeTool: () => void;
  onOrderRetreat: () => void;
  onLaunchFpv: (manual: boolean) => void;
  onSetPaletteTab: (tab: PaletteTab) => void;
  onProduceUnit: (unitKind: UnitKind) => void;
  onSetTrenchShape: (shape: TrenchShape) => void;
  onSetTrenchType: (type: TrenchType) => void;
  onStartTrenchDraw: () => void;
  onFinishTrenchDraw: () => void;
  onCancelTool: () => void;
  onStartPlaceFort: (kind: FortificationKind) => void;
  onStartBuildStructure: (kind: BuildingKind) => void;
  onSandboxSetFaction: (faction: Faction) => void;
  onSandboxSpawnTool: (unitKind: UnitKind) => void;
  onSandboxGiveSupply: () => void;
  onSandboxHealAll: () => void;
  onSandboxArtilleryTool: () => void;
  onSandboxToggleInstant: () => void;
}

const DRILL_ORDER: DrillKind[] = [
  'AUTO',
  'DEFAULT',
  'SQUAD_ASSAULT',
  'SMOKE_ASSAULT',
  'TRENCH_ASSAULT',
  'HOUSE_ASSAULT',
  'SUPPORT_BY_FIRE',
  'TACTICAL_RETREAT',
];

const STANCE_ORDER: Stance[] = ['AUTO', 'STAND', 'CROUCH', 'PRONE'];
const TRENCH_SHAPES: TrenchShape[] = ['ZIGZAG', 'STRAIGHT', 'BAYS', 'RING'];
const TRENCH_TYPES: TrenchType[] = ['FIRE', 'COMMS'];
const FORT_ORDER: FortificationKind[] = ['MG_NEST', 'BUNKER', 'BARBED_WIRE', 'ANTI_FPV_NET'];
const BUILD_ORDER: BuildingKind[] = ['FOB', 'BARRACKS', 'FACTORY', 'RESEARCH', 'MEDIC_TENT'];
const COMBAT_VEHICLE_KINDS = new Set<UnitKind>(['BRADLEY', 'LEOPARD_2A7V', 'BMP3', 'T90']);
const SANDBOX_UNITS: UnitKind[] = [
  'RIFLE_SQUAD',
  'MG_TEAM',
  'AT_TEAM',
  'RECON_TEAM',
  'ENGINEER_TEAM',
  'MEDEVAC_TEAM',
  'BRADLEY',
  'LEOPARD_2A7V',
  'BMP3',
  'T90',
  'SUPPLY_LORRY',
  'AMMO_TRUCK',
  'DIGGER',
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function orderGlyph(order: SquadState['order'] | VehicleState['order']): string {
  switch (order) {
    case 'MOVE': return '➔';
    case 'ATTACK_MOVE': return '⚔';
    case 'GARRISON': return '⌂';
    case 'DIG': return '⛏';
    case 'RESCUE': return '✚';
    case 'RETREAT':
    case 'RETURN_BASE': return '↩';
    case 'SUPPLY_ROUTE':
    case 'REARM_UNIT': return '⇄';
    default: return '•';
  }
}

function unitGlyph(kind: UnitKind): string {
  switch (kind) {
    case 'RIFLE_SQUAD': return '▲';
    case 'MG_TEAM': return '≡';
    case 'AT_TEAM': return '◈';
    case 'RECON_TEAM': return '◎';
    case 'ENGINEER_TEAM': return '⛏';
    case 'MEDEVAC_TEAM': return '✚';
    case 'BRADLEY':
    case 'BMP3': return '▰';
    case 'LEOPARD_2A7V':
    case 'T90': return '■';
    default: return '▪';
  }
}

function renderPortraitHtml(kind: UnitKind, cls: string, alt: string): string {
  const src = PORTRAIT_ASSETS[kind];
  if (src) {
    return `<img class="${cls}" src="${src}" alt="${escapeHtml(alt)}" loading="eager" decoding="async" />`;
  }
  return `<span class="${cls} fallback" aria-hidden="true">${unitGlyph(kind)}</span>`;
}

export class HudController {
  private root: HTMLElement;
  private callbacks: HudCallbacks;

  private topEl: HTMLElement;
  private statusEl: HTMLElement;
  private objectiveEl: HTMLElement;
  private legendEl: HTMLElement;
  private sandboxEl: HTMLElement;
  private tutorialSlotEl: HTMLElement;
  private trenchFloatEl: HTMLElement;
  private toastEl: HTMLElement;
  private radioFeedEl: HTMLElement;
  private offscreenAlertsEl: HTMLElement;
  private rosterEl: HTMLElement;
  private bottomEl: HTMLElement;
  private minimapCardEl: HTMLElement;
  private minimapTitleEl: HTMLElement;
  private minimapCanvas: HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D | null;
  private minimapLockEl: HTMLElement;
  private selectionEl: HTMLElement;
  private paletteEl: HTMLElement;

  private lastTopKey = '';
  private lastStatusKey = '';
  private lastObjectiveKey = '';
  private lastRadioFeedKey = '';
  private lastAlertsStructKey = '';
  private alertNodes = new Map<string, HTMLButtonElement>();
  private lastTrenchFloatKey = '';
  private lastRosterKey = '';
  private lastSandboxKey = '';
  private lastSelKey = '';
  private lastPalKey = '';
  private lastLegendKey = '';
  private lastToastText: string | null = null;
  private lastMinimapLockKey = '';
  private lastHudRefreshMs = 0;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;

    this.root.innerHTML = `
      <header class="hud-topbar panel-glass interactive" data-testid="hud-topbar"></header>
      <div class="hud-status-strip"></div>
      <aside class="objective-banner panel-glass interactive" data-testid="objective-banner" hidden></aside>
      <div class="cover-lens-legend panel-glass" hidden></div>
      <aside class="sandbox-drawer panel-glass interactive" data-testid="sandbox-drawer" hidden></aside>
      <div class="tutorial-slot" data-hud="tutorial-root" hidden></div>
      <div class="offscreen-alerts" data-testid="offscreen-alerts" hidden></div>
      <aside class="radio-feed panel-glass interactive" data-testid="radio-feed" hidden></aside>
      <div class="trench-float-pill panel-glass interactive" data-testid="trench-tool-pill" hidden></div>
      <div class="hud-toast" hidden></div>
      <nav class="quick-roster-strip interactive" data-testid="quick-roster-strip" hidden></nav>
      <footer class="hud-bottom">
        <div class="minimap-card panel-glass interactive" data-testid="minimap-card">
          <div class="minimap-header">
            <span data-mm="title"></span>
            <span data-mm="hint"></span>
          </div>
          <div class="minimap-wrap">
            <canvas id="minimap-canvas" width="160" height="160"></canvas>
            <div class="minimap-lock" data-mm="lock" hidden></div>
          </div>
        </div>
        <section class="selection-card panel-glass interactive" data-testid="selection-card"></section>
        <section class="palette-card panel-glass interactive" data-testid="palette-card"></section>
      </footer>
    `;

    this.topEl = this.root.querySelector('.hud-topbar') as HTMLElement;
    this.statusEl = this.root.querySelector('.hud-status-strip') as HTMLElement;
    this.objectiveEl = this.root.querySelector('.objective-banner') as HTMLElement;
    this.legendEl = this.root.querySelector('.cover-lens-legend') as HTMLElement;
    this.sandboxEl = this.root.querySelector('.sandbox-drawer') as HTMLElement;
    this.tutorialSlotEl = this.root.querySelector('[data-hud="tutorial-root"]') as HTMLElement;
    this.offscreenAlertsEl = this.root.querySelector('.offscreen-alerts') as HTMLElement;
    this.radioFeedEl = this.root.querySelector('.radio-feed') as HTMLElement;
    this.trenchFloatEl = this.root.querySelector('.trench-float-pill') as HTMLElement;
    this.toastEl = this.root.querySelector('.hud-toast') as HTMLElement;
    this.rosterEl = this.root.querySelector('.quick-roster-strip') as HTMLElement;
    this.bottomEl = this.root.querySelector('.hud-bottom') as HTMLElement;
    this.minimapCardEl = this.root.querySelector('.minimap-card') as HTMLElement;
    this.minimapTitleEl = this.root.querySelector('[data-mm="title"]') as HTMLElement;
    this.minimapCanvas = this.root.querySelector('#minimap-canvas') as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    this.minimapLockEl = this.root.querySelector('[data-mm="lock"]') as HTMLElement;
    this.selectionEl = this.root.querySelector('.selection-card') as HTMLElement;
    this.paletteEl = this.root.querySelector('.palette-card') as HTMLElement;

    this.minimapCanvas.addEventListener('click', (e) => {
      const rect = this.minimapCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const nz = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      this.callbacks.onMinimapClick(nx * MAP_SIZE, nz * MAP_SIZE);
    });
  }

  public getTutorialContainer(): HTMLElement {
    return this.tutorialSlotEl;
  }

  public invalidateRefresh(): void {
    this.lastHudRefreshMs = 0;
  }

  public update(snapshot: RenderSnapshot, state: HudViewState, force = false): void {
    const show = state.visible;
    this.root.classList.toggle('has-tutorial', show && state.tutorialActive);
    this.root.classList.toggle('has-trench-pill', show && state.activeTool.kind === 'TRENCH_DRAW');
    this.topEl.hidden = !show;
    this.rosterEl.hidden = !show;
    this.bottomEl.hidden = !show;
    this.minimapCardEl.hidden = !show;
    if (!show) {
      this.statusEl.innerHTML = '';
      this.objectiveEl.hidden = true;
      this.legendEl.hidden = true;
      this.sandboxEl.hidden = true;
      this.offscreenAlertsEl.hidden = true;
      this.radioFeedEl.hidden = true;
      this.trenchFloatEl.hidden = true;
      this.toastEl.hidden = true;
      return;
    }

    const now = performance.now();
    const shouldRefreshText = force || now - this.lastHudRefreshMs >= 160;

    if (shouldRefreshText) {
      this.lastHudRefreshMs = now;
      this.renderTopBar(snapshot, state);
      this.renderStatusStrip(snapshot, state);
      this.renderObjectiveBanner(snapshot, state);
      this.renderTrenchFloatPill(state);
      this.renderLegend(state);
      this.renderSandbox(state);
      this.renderRadioFeed(snapshot, state);
      this.renderQuickRoster(snapshot, state);
      this.renderSelection(snapshot, state);
      this.renderPalette(snapshot, state);
      this.renderToast(state.toastText);
    }

    this.renderOffscreenAlerts(state);
    this.renderMinimap(snapshot, state);
  }

  private renderTopBar(snapshot: RenderSnapshot, state: HudViewState): void {
    const t = getTranslations(state.lang);
    const econ = snapshot.economy[snapshot.playerFaction];
    const westTickets = Math.round(snapshot.economy.WEST.tickets);
    const eastTickets = Math.round(snapshot.economy.EAST.tickets);
    const maxT = Math.max(1, snapshot.economy.WEST.maxTickets, snapshot.economy.EAST.maxTickets);
    const westPct = Math.max(0, Math.min(50, (westTickets / maxT) * 50));
    const eastPct = Math.max(0, Math.min(50, (eastTickets / maxT) * 50));
    const cutOff = snapshot.buildings.some(
      (b) => b.faction === snapshot.playerFaction && b.alive && b.complete && !b.connectedToDepot
    );

    const key = [
      state.lang,
      westTickets,
      eastTickets,
      snapshot.flags.map((f) => `${f.id}:${f.owner ?? 'N'}`).join(','),
      Math.round(econ.supply),
      Math.floor(econ.manpower),
      econ.manpowerCap,
      econ.armyUsed,
      econ.armyCap,
      Math.round(econ.ammoCratesTotal),
      Math.floor(snapshot.timeSec),
      snapshot.paused ? 1 : 0,
      snapshot.gameSpeed,
      state.coverLensActive ? 1 : 0,
      state.floorViewActive ? 1 : 0,
      state.sandboxOpen ? 1 : 0,
      state.muted ? 1 : 0,
      Math.round(state.fps),
      snapshot.stats.lastTickMs.toFixed(1),
      cutOff ? 1 : 0,
    ].join('|');

    if (key === this.lastTopKey) return;
    this.lastTopKey = key;

    const flagHtml = snapshot.flags
      .map((f) => {
        const cls = f.owner === 'WEST' ? 'west' : f.owner === 'EAST' ? 'east' : '';
        return `<span class="flag-pill ${cls}" title="${escapeHtml(f.name)}">${escapeHtml(f.id)}</span>`;
      })
      .join('');

    this.topEl.innerHTML = `
      <div class="topbar-section">
        <div class="resource-chip">
          <span class="label">${escapeHtml(t.topBar.supply)}</span>
          <span class="value" data-testid="res-supply">${Math.round(econ.supply)}</span>
        </div>
        <div class="resource-chip">
          <span class="label">${escapeHtml(t.topBar.manpower)}</span>
          <span class="value">${Math.floor(econ.manpower)}/${econ.manpowerCap}</span>
        </div>
        <div class="resource-chip">
          <span class="label">${escapeHtml(t.topBar.army)}</span>
          <span class="value">${econ.armyUsed}/${econ.armyCap}</span>
        </div>
        <div class="resource-chip">
          <span class="label">${escapeHtml(t.topBar.ammo)}</span>
          <span class="value">${Math.round(econ.ammoCratesTotal)}</span>
        </div>
        ${cutOff ? `<span class="badge badge-danger">${escapeHtml(t.topBar.cutOff)}</span>` : ''}
      </div>

      <div class="topbar-center">
        <div class="ticket-row">
          <span class="ticket-num west">${westTickets}</span>
          <div class="ticket-bar">
            <div class="ticket-bar-west" style="width:${westPct.toFixed(1)}%"></div>
            <div class="ticket-bar-east" style="width:${eastPct.toFixed(1)}%"></div>
          </div>
          <span class="ticket-num east">${eastTickets}</span>
        </div>
        <div class="flag-pills">
          ${flagHtml}
          <span class="match-timer">${formatClock(snapshot.timeSec)}</span>
        </div>
      </div>

      <div class="topbar-section">
        <button type="button" data-top="pause" data-testid="pause-btn" class="${snapshot.paused ? 'blue-active' : ''}">
          ${escapeHtml(snapshot.paused ? t.topBar.resume : t.topBar.pause)}
        </button>
        <div class="speed-group">
          ${[0.5, 1, 2]
            .map(
              (spd) => `<button type="button" data-top="speed" data-spd="${spd}" class="${Math.abs(snapshot.gameSpeed - spd) < 0.05 ? 'active' : ''}">${spd}×</button>`
            )
            .join('')}
        </div>
        <button type="button" data-top="lens" data-testid="cover-lens-btn" title="${escapeHtml(t.topBar.coverLensTip)}" class="${state.coverLensActive ? 'blue-active' : ''}">
          ${escapeHtml(t.topBar.coverLens)}
        </button>
        <button type="button" data-top="floor" data-testid="floorview-btn" title="${escapeHtml(t.topBar.floorViewTip)}" class="${state.floorViewActive ? 'amber-active' : ''}">
          ${escapeHtml(t.topBar.floorView)}
        </button>
        <button type="button" data-top="sandbox" data-testid="sandbox-btn" class="${state.sandboxOpen ? 'amber-active' : ''}">
          ${escapeHtml(t.topBar.sandbox)}
        </button>
        <button type="button" data-top="saveload" data-testid="saveload-btn">${escapeHtml(t.topBar.saveLoad)}</button>
        <button type="button" data-top="aar" data-testid="aar-btn">${escapeHtml(t.topBar.analyse)}</button>
        <button type="button" data-top="lang" data-testid="lang-toggle-btn">${state.lang.toUpperCase()}</button>
        <button type="button" data-top="mute" title="${escapeHtml(state.muted ? t.topBar.unmute : t.topBar.mute)}">${state.muted ? '🔇' : '🔊'}</button>
        <button type="button" data-top="help" data-testid="help-btn" title="${escapeHtml(t.topBar.help)}">?</button>
        <button type="button" data-top="menu" title="${escapeHtml(t.topBar.menu)}">☰</button>
        <span class="perf-readout" data-testid="perf-readout">${Math.round(state.fps)} ${escapeHtml(t.topBar.fps)} · ${snapshot.stats.lastTickMs.toFixed(1)}ms</span>
      </div>
    `;

    this.topEl.querySelectorAll<HTMLButtonElement>('button[data-top]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switch (btn.dataset.top) {
          case 'pause': this.callbacks.onTogglePause(); break;
          case 'speed': this.callbacks.onSetSpeed(Number(btn.dataset.spd)); break;
          case 'lens': this.callbacks.onToggleCoverLens(); break;
          case 'floor': this.callbacks.onToggleFloorView(); break;
          case 'sandbox': this.callbacks.onToggleSandbox(); break;
          case 'saveload': this.callbacks.onOpenSaveLoad(); break;
          case 'aar': this.callbacks.onOpenAar(); break;
          case 'lang': this.callbacks.onToggleLang(); break;
          case 'mute': this.callbacks.onToggleMute(); break;
          case 'help': this.callbacks.onOpenHelp(); break;
          case 'menu': this.callbacks.onOpenMenu(); break;
        }
      });
    });
  }

  private renderStatusStrip(snapshot: RenderSnapshot, state: HudViewState): void {
    const t = getTranslations(state.lang);
    const showStartPause = snapshot.paused && (snapshot.timeSec < 2 || state.tutorialStep === 2);
    const key = `${state.lang}|${snapshot.paused}|${showStartPause}|${state.floorViewActive}|${state.activeTool.kind}`;
    if (key === this.lastStatusKey) return;
    this.lastStatusKey = key;

    const pills: string[] = [];
    if (showStartPause) {
      pills.push(`
        <div class="mode-pill start-pause-banner" data-testid="start-pause-banner">
          <span>⏸ ${escapeHtml(t.deck.startPauseBanner)}</span>
          <button type="button" data-strip="resume" class="primary">${escapeHtml(t.deck.startPauseBtn)}</button>
        </div>
      `);
    } else if (snapshot.paused) {
      pills.push(`<div class="mode-pill pause">${escapeHtml(t.topBar.paused)}</div>`);
    }

    if (state.floorViewActive) {
      pills.push(`<div class="mode-pill">${escapeHtml(t.deck.floorCutawayActive)} (F)</div>`);
    }

    if (state.activeTool.kind === 'PLACE_FORT' || state.activeTool.kind === 'BUILD_STRUCTURE') {
      const msg = state.activeTool.kind === 'PLACE_FORT' ? t.deck.placeHint : t.deck.buildHint;
      pills.push(`
        <div class="mode-pill">
          <span>${escapeHtml(msg)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'GARRISON' || state.activeTool.kind === 'FORTIFY') {
      pills.push(`
        <div class="mode-pill">
          <span>${escapeHtml(t.deck.selectBuildingHint)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'SANDBOX_SPAWN') {
      pills.push(`
        <div class="mode-pill">
          <span>${escapeHtml(t.sandbox.spawnHint)} (${escapeHtml(t.unitsShort[state.activeTool.unitKind])})</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'SANDBOX_ARTILLERY') {
      pills.push(`
        <div class="mode-pill">
          <span>${escapeHtml(t.sandbox.artilleryHint)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'MOVE') {
      pills.push(`
        <div class="mode-pill">
          <span>➔ ${escapeHtml(t.deck.moveClickHint)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'ATTACK') {
      pills.push(`
        <div class="mode-pill attack-pill">
          <span>⚔ ${escapeHtml(t.deck.attackClickHint)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'SMOKE') {
      pills.push(`
        <div class="mode-pill">
          <span>💨 ${escapeHtml(t.deck.smokeClickHint)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    } else if (state.activeTool.kind === 'ARTILLERY') {
      pills.push(`
        <div class="mode-pill artillery-pill" data-testid="artillery-aim-pill">
          <span>💥 ${escapeHtml(t.deck.artilleryHint)}</span>
          <button type="button" data-strip="cancel">${escapeHtml(t.deck.cancelTool)}</button>
        </div>
      `);
    }

    this.statusEl.innerHTML = pills.join('');
    this.statusEl.querySelector('[data-strip="resume"]')?.addEventListener('click', () => {
      this.callbacks.onTogglePause();
    });
    this.statusEl.querySelectorAll('[data-strip="cancel"]').forEach((btn) => {
      btn.addEventListener('click', () => this.callbacks.onCancelTool());
    });
  }

  private renderObjectiveBanner(snapshot: RenderSnapshot, state: HudViewState): void {
    const show = !state.tutorialActive && snapshot.mode !== 'SANDBOX' && !state.sandboxOpen && snapshot.flags.length > 0;
    this.objectiveEl.hidden = !show;
    if (!show) {
      this.lastObjectiveKey = '';
      return;
    }

    const t = getTranslations(state.lang);
    const fac = snapshot.playerFaction;
    const heldFlags = snapshot.flags.filter((f) => f.owner === fac);
    const held = heldFlags.length;
    const contestedFlag = snapshot.flags.find(
      (f) =>
        f.owner === fac &&
        ((f.capturingFaction !== null && f.capturingFaction !== fac) ||
          (fac === 'WEST' ? f.captureProgress < 0.92 : f.captureProgress > -0.92))
    );

    let mode: 'contested' | 'capture' | 'holding';
    let targetFlag = snapshot.flags.find((f) => f.id === 'B') ?? snapshot.flags[0];
    let text = '';

    if (contestedFlag) {
      mode = 'contested';
      targetFlag = contestedFlag;
      text = `⚠ ${t.objective.defendFlag
        .replace('{id}', contestedFlag.id)
        .replace('{name}', contestedFlag.name)}`;
    } else if (held < 2) {
      mode = 'capture';
      const unownedB = snapshot.flags.find((f) => f.id === 'B' && f.owner !== fac);
      const nextFlag = unownedB ?? snapshot.flags.find((f) => f.owner !== fac) ?? targetFlag;
      targetFlag = nextFlag;
      text = `🎯 ${t.objective.objectiveTitle}: ${t.objective.captureFlag
        .replace('{id}', nextFlag.id)
        .replace('{name}', nextFlag.name)
        .replace('{held}', String(held))}`;
    } else {
      mode = 'holding';
      targetFlag = heldFlags.find((f) => f.id === 'B') ?? heldFlags[0] ?? targetFlag;
      text = `🏆 ${t.objective.holdMajority.replace('{held}', String(held))}`;
    }

    const key = `${state.lang}|${mode}|${targetFlag.id}|${held}|${text}`;
    if (key === this.lastObjectiveKey) return;
    this.lastObjectiveKey = key;

    this.objectiveEl.className = `objective-banner panel-glass interactive ${mode}`;
    this.objectiveEl.innerHTML = `
      <span class="objective-text">${escapeHtml(text)}</span>
      <button type="button" class="objective-fly-btn" data-obj-fly="1" data-testid="objective-fly-btn">
        ${escapeHtml(t.objective.flyThere)}
      </button>
    `;
    const tx = targetFlag.x;
    const tz = targetFlag.z;
    this.objectiveEl.querySelector('[data-obj-fly="1"]')?.addEventListener('click', () => {
      this.callbacks.onJumpToWorld(tx, tz);
    });
  }

  private renderRadioFeed(snapshot: RenderSnapshot, state: HudViewState): void {
    const items = snapshot.combatFeed.slice(-3);
    const show = items.length > 0;
    this.radioFeedEl.hidden = !show;
    if (!show) {
      this.lastRadioFeedKey = '';
      return;
    }

    const t = getTranslations(state.lang);
    const key = `${state.lang}|${items.map((it) => `${it.id}:${Math.floor(it.timeSec)}`).join(',')}`;
    if (key === this.lastRadioFeedKey) return;
    this.lastRadioFeedKey = key;

    const rowsHtml = items
      .map((item) => {
        const msg = state.lang === 'de' ? item.textDe : item.textEn;
        const hasCoords = typeof item.x === 'number' && typeof item.z === 'number';
        const kindCls = item.kind.toLowerCase();
        const inner = `<span class="rf-time tabular">${formatClock(item.timeSec)}</span><span class="rf-msg">${escapeHtml(msg)}</span>`;
        if (hasCoords) {
          return `<button type="button" class="radio-feed-item clickable ${kindCls}" data-rf-x="${item.x}" data-rf-z="${item.z}">${inner}</button>`;
        }
        return `<div class="radio-feed-item ${kindCls}">${inner}</div>`;
      })
      .join('');

    this.radioFeedEl.innerHTML = `
      <div class="radio-feed-head">📻 ${escapeHtml(t.deck.radioFeedTitle)}</div>
      <div class="radio-feed-list">${rowsHtml}</div>
    `;

    this.radioFeedEl.querySelectorAll<HTMLButtonElement>('button[data-rf-x]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const x = Number(btn.dataset.rfX);
        const z = Number(btn.dataset.rfZ);
        if (Number.isFinite(x) && Number.isFinite(z)) {
          this.callbacks.onJumpToWorld(x, z);
        }
      });
    });
  }

  private renderOffscreenAlerts(state: HudViewState): void {
    const alerts = state.offscreenAlerts;
    if (alerts.length === 0) {
      this.offscreenAlertsEl.hidden = true;
      if (this.lastAlertsStructKey !== '') {
        this.lastAlertsStructKey = '';
        this.offscreenAlertsEl.innerHTML = '';
        this.alertNodes.clear();
      }
      return;
    }

    this.offscreenAlertsEl.hidden = false;
    const structKey = alerts.map((a) => `${a.id}:${a.kind}:${a.label}`).join('|');
    if (structKey !== this.lastAlertsStructKey) {
      this.lastAlertsStructKey = structKey;
      const keepIds = new Set(alerts.map((a) => a.id));
      for (const [id, node] of this.alertNodes) {
        if (!keepIds.has(id)) {
          node.remove();
          this.alertNodes.delete(id);
        }
      }
      for (const a of alerts) {
        let btn = this.alertNodes.get(a.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `edge-alert interactive ${a.kind.toLowerCase()}`;
          btn.dataset.alertId = a.id;
          btn.innerHTML = `
            <span class="edge-arrow" aria-hidden="true">▲</span>
            <span class="edge-label">${escapeHtml(a.label)}</span>
          `;
          btn.addEventListener('click', () => {
            const wx = Number(btn?.dataset.wx);
            const wz = Number(btn?.dataset.wz);
            if (Number.isFinite(wx) && Number.isFinite(wz)) {
              this.callbacks.onJumpToWorld(wx, wz);
            }
          });
          this.alertNodes.set(a.id, btn);
          this.offscreenAlertsEl.appendChild(btn);
        } else {
          btn.className = `edge-alert interactive ${a.kind.toLowerCase()}`;
          const lbl = btn.querySelector('.edge-label');
          if (lbl) lbl.textContent = a.label;
        }
      }
    }

    for (const a of alerts) {
      const btn = this.alertNodes.get(a.id);
      if (!btn) continue;
      btn.dataset.wx = String(a.worldX);
      btn.dataset.wz = String(a.worldZ);
      btn.style.left = `${a.screenX.toFixed(1)}px`;
      btn.style.top = `${a.screenY.toFixed(1)}px`;
      const arrow = btn.querySelector('.edge-arrow') as HTMLElement | null;
      if (arrow) {
        arrow.style.transform = `rotate(${a.angleDeg.toFixed(1)}deg)`;
      }
    }
  }

  private renderTrenchFloatPill(state: HudViewState): void {
    const isDrawing = state.activeTool.kind === 'TRENCH_DRAW';
    this.trenchFloatEl.hidden = !isDrawing;
    if (!isDrawing) {
      this.lastTrenchFloatKey = '';
      return;
    }

    const t = getTranslations(state.lang);
    const key = `${state.lang}|${state.trenchPointCount}`;
    if (key === this.lastTrenchFloatKey) return;
    this.lastTrenchFloatKey = key;

    this.trenchFloatEl.innerHTML = `
      <span class="trench-float-hint">${escapeHtml(t.deck.drawHint)} (${state.trenchPointCount})</span>
      <button type="button" class="trench-finish-btn" data-trench="finish" data-testid="finish-trench-btn" ${state.trenchPointCount < 2 ? 'disabled' : ''}>
        ${escapeHtml(t.deck.finishTrenchFloat)}
      </button>
      <button type="button" data-trench="cancel">${escapeHtml(t.deck.cancelTool)}</button>
    `;

    this.trenchFloatEl.querySelector('[data-trench="finish"]')?.addEventListener('click', () => {
      this.callbacks.onFinishTrenchDraw();
    });
    this.trenchFloatEl.querySelector('[data-trench="cancel"]')?.addEventListener('click', () => {
      this.callbacks.onCancelTool();
    });
  }

  private renderLegend(state: HudViewState): void {
    const t = getTranslations(state.lang);
    this.legendEl.hidden = !state.coverLensActive;
    if (!state.coverLensActive) return;

    const key = state.lang;
    if (key === this.lastLegendKey) return;
    this.lastLegendKey = key;

    this.legendEl.innerHTML = `
      <span><span class="legend-swatch" style="background:#3a8ef6"></span>${escapeHtml(t.deck.coverLensLegend.blue)}</span>
      <span><span class="legend-swatch" style="background:#f59e0b"></span>${escapeHtml(t.deck.coverLensLegend.orange)}</span>
      <span><span class="legend-swatch" style="background:#ef4444"></span>${escapeHtml(t.deck.coverLensLegend.red)}</span>
    `;
  }

  private renderSandbox(state: HudViewState): void {
    this.sandboxEl.hidden = !state.sandboxOpen;
    if (!state.sandboxOpen) return;

    const t = getTranslations(state.lang);
    const activeSpawnKind =
      state.activeTool.kind === 'SANDBOX_SPAWN' ? state.activeTool.unitKind : '';
    const key = `${state.lang}|${state.sandboxFaction}|${state.sandboxInstantBuild}|${activeSpawnKind}|${state.activeTool.kind}`;
    if (key === this.lastSandboxKey) return;
    this.lastSandboxKey = key;

    this.sandboxEl.innerHTML = `
      <div class="sandbox-drawer-head">
        <strong>${escapeHtml(t.sandbox.title)}</strong>
        <button type="button" data-sb="close">✕</button>
      </div>
      <div class="sandbox-row">
        <button type="button" data-sb="fac" data-fac="WEST" class="${state.sandboxFaction === 'WEST' ? 'blue-active' : ''}">${escapeHtml(t.factions.WEST)}</button>
        <button type="button" data-sb="fac" data-fac="EAST" class="${state.sandboxFaction === 'EAST' ? 'danger' : ''}">${escapeHtml(t.factions.EAST)}</button>
      </div>
      <div class="sandbox-grid">
        ${SANDBOX_UNITS.map(
          (u) => `<button type="button" data-sb="spawn" data-unit="${u}" class="${activeSpawnKind === u ? 'amber-active' : ''}">${escapeHtml(t.unitsShort[u])}</button>`
        ).join('')}
      </div>
      <div class="sandbox-row">
        <button type="button" data-sb="supply">${escapeHtml(t.sandbox.giveSupply)}</button>
        <button type="button" data-sb="heal">${escapeHtml(t.sandbox.healAll)}</button>
      </div>
      <div class="sandbox-row">
        <button type="button" data-sb="arty" class="${state.activeTool.kind === 'SANDBOX_ARTILLERY' ? 'amber-active' : 'danger'}">${escapeHtml(t.sandbox.artillery)}</button>
        <button type="button" data-sb="instant" class="${state.sandboxInstantBuild ? 'active' : ''}">${escapeHtml(t.sandbox.instantBuild)}</button>
      </div>
    `;

    this.sandboxEl.querySelectorAll<HTMLButtonElement>('button[data-sb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switch (btn.dataset.sb) {
          case 'close': this.callbacks.onToggleSandbox(); break;
          case 'fac': this.callbacks.onSandboxSetFaction(btn.dataset.fac as Faction); break;
          case 'spawn': this.callbacks.onSandboxSpawnTool(btn.dataset.unit as UnitKind); break;
          case 'supply': this.callbacks.onSandboxGiveSupply(); break;
          case 'heal': this.callbacks.onSandboxHealAll(); break;
          case 'arty': this.callbacks.onSandboxArtilleryTool(); break;
          case 'instant': this.callbacks.onSandboxToggleInstant(); break;
        }
      });
    });
  }

  private renderQuickRoster(snapshot: RenderSnapshot, state: HudViewState): void {
    const t = getTranslations(state.lang);
    const fac = snapshot.playerFaction;
    const squads = snapshot.squads.filter((s) => s.faction === fac && (s.aliveCount > 0 || s.downedCount > 0));
    const vehicles = snapshot.vehicles.filter(
      (v) => v.faction === fac && v.alive && COMBAT_VEHICLE_KINDS.has(v.kind)
    );
    const cdSec = Math.ceil(Math.max(0, snapshot.artilleryCooldown ?? 0));
    const isAimingArty = state.activeTool.kind === 'ARTILLERY';
    const isSkirmish = snapshot.mode === 'SKIRMISH';
    const canAffordArty = !isSkirmish || snapshot.economy[fac].supply >= ARTILLERY_COST;
    const artyDisabled = !isAimingArty && (cdSec > 0 || !canAffordArty);

    const key = [
      state.lang,
      snapshot.mode,
      cdSec,
      isAimingArty ? 1 : 0,
      canAffordArty ? 1 : 0,
      squads.map((s) => `${s.id}:${s.selected ? 1 : 0}:${s.aliveCount}:${s.order}:${s.inContact ? 1 : 0}`).join(','),
      vehicles.map((v) => `${v.id}:${v.selected ? 1 : 0}:${Math.round(v.hp / 10)}:${v.order}`).join(','),
    ].join('|');

    if (key === this.lastRosterKey) return;
    this.lastRosterKey = key;

    const squadPills = squads
      .map((sq) => {
        const maxCount = Math.max(1, UNIT_SPECS[sq.kind].squadSize);
        const pct = Math.max(0, Math.min(100, (sq.aliveCount / maxCount) * 100));
        const low = pct < 45;
        return `
          <button
            type="button"
            class="roster-pill ${sq.selected ? 'selected' : ''} ${sq.inContact ? 'contact' : ''}"
            data-roster-kind="SQUAD"
            data-roster-id="${sq.id}"
            data-testid="roster-pill-${sq.kind}-${sq.id}"
            title="${escapeHtml(t.units[sq.kind])} ${escapeHtml(sq.label)} · ${escapeHtml(t.orders[sq.order])}"
          >
            <span class="roster-pill-top">
              <span class="roster-glyph">${unitGlyph(sq.kind)}</span>
              <span class="roster-name">${escapeHtml(t.unitsShort[sq.kind])}</span>
              <span class="roster-count tabular">${sq.aliveCount}/${maxCount}</span>
              <span class="roster-order">${orderGlyph(sq.order)}</span>
            </span>
            <span class="roster-bar"><span class="roster-bar-fill ${low ? 'low' : ''}" style="width:${pct.toFixed(0)}%"></span></span>
          </button>
        `;
      })
      .join('');

    const vehiclePills = vehicles
      .map((vh) => {
        const pct = Math.max(0, Math.min(100, (vh.hp / Math.max(1, vh.maxHp)) * 100));
        const low = pct < 40;
        return `
          <button
            type="button"
            class="roster-pill vehicle ${vh.selected ? 'selected' : ''}"
            data-roster-kind="VEHICLE"
            data-roster-id="${vh.id}"
            data-testid="roster-pill-${vh.kind}-${vh.id}"
            title="${escapeHtml(t.units[vh.kind])} ${escapeHtml(vh.label)} · ${escapeHtml(t.orders[vh.order])}"
          >
            <span class="roster-pill-top">
              <span class="roster-glyph">${unitGlyph(vh.kind)}</span>
              <span class="roster-name">${escapeHtml(t.unitsShort[vh.kind])}</span>
              <span class="roster-count tabular">${Math.round(pct)}%</span>
              <span class="roster-order">${orderGlyph(vh.order)}</span>
            </span>
            <span class="roster-bar"><span class="roster-bar-fill ${low ? 'low' : ''}" style="width:${pct.toFixed(0)}%"></span></span>
          </button>
        `;
      })
      .join('');

    const artyMeta =
      cdSec > 0
        ? `<span class="arty-badge cd tabular">${escapeHtml(t.deck.artilleryCooldown.replace('{s}', String(cdSec)))}</span>`
        : isSkirmish
        ? `<span class="arty-badge cost tabular">${ARTILLERY_COST}</span>`
        : '';

    this.rosterEl.innerHTML = `
      <div class="roster-scroll">
        ${squads.length > 0 || vehicles.length > 0 ? `<span class="roster-label">${escapeHtml(t.deck.quickSquads)}</span>${squadPills}${vehiclePills}` : ''}
      </div>
      <div class="roster-actions">
        <button
          type="button"
          class="artillery-btn ${isAimingArty ? 'artillery-active' : ''}"
          data-action="artillery"
          data-testid="artillery-btn"
          title="${escapeHtml(t.deck.artilleryTooltip)}"
          ${artyDisabled ? 'disabled' : ''}
        >
          <span>${escapeHtml(t.deck.artilleryBtn)}</span>
          ${artyMeta}
        </button>
      </div>
    `;

    this.rosterEl.querySelectorAll<HTMLButtonElement>('button[data-roster-id]').forEach((btn) => {
      const kind = btn.dataset.rosterKind as 'SQUAD' | 'VEHICLE';
      const id = Number(btn.dataset.rosterId);
      btn.addEventListener('click', () => {
        this.callbacks.onQuickSelectUnit(kind, id, false);
      });
      btn.addEventListener('dblclick', () => {
        this.callbacks.onQuickSelectUnit(kind, id, true);
      });
    });
    this.rosterEl.querySelector<HTMLButtonElement>('button[data-action="artillery"]')?.addEventListener('click', () => {
      this.callbacks.onStartArtilleryTool();
    });
  }

  private renderSelection(snapshot: RenderSnapshot, state: HudViewState): void {
    const t = getTranslations(state.lang);
    const selSquads = snapshot.squads.filter((s) => s.selected && (s.aliveCount > 0 || s.downedCount > 0));
    const selVehicles = snapshot.vehicles.filter((v) => v.selected && v.alive);

    const soldierById = new Map<number, SoldierState>();
    for (const s of snapshot.soldiers) {
      soldierById.set(s.id, s);
    }

    const totalFpvCharges = selSquads.reduce((sum, sq) => {
      return (
        sum +
        sq.soldierIds.reduce((s2, id) => {
          const sol = soldierById.get(id);
          return s2 + (sol && sol.alive && !sol.downed ? sol.fpvCharges : 0);
        }, 0)
      );
    }, 0);

    const sig = JSON.stringify({
      lang: state.lang,
      sq: selSquads.map((s) => [
        s.id,
        s.drill,
        s.drillStage,
        s.stance,
        Math.round(s.avgSuppression),
        Math.round(s.morale),
        s.aliveCount,
        s.downedCount,
        s.garrisonBuildingId,
        s.order,
      ]),
      vh: selVehicles.map((v) => [
        v.id,
        Math.round(v.hp),
        v.ammo,
        v.cargoCrates,
        v.tracked,
        v.order,
        v.kills,
      ]),
      sols:
        selSquads.length === 1
          ? selSquads[0].soldierIds.map((id) => {
              const s = soldierById.get(id);
              return s
                ? [s.id, Math.round(s.hp), s.alive, s.downed, s.posture, s.rescueState, s.jammed, s.fpvCharges, s.inBuildingId, s.inTrenchId, s.rank]
                : null;
            })
          : [],
      fpv: totalFpvCharges,
      tool: state.activeTool.kind,
    });

    if (sig === this.lastSelKey) return;
    this.lastSelKey = sig;

    if (selSquads.length === 0 && selVehicles.length === 0) {
      this.selectionEl.innerHTML = `
        <div class="sel-empty">
          <strong>${escapeHtml(t.deck.noSelection)}</strong>
          <span class="hint-line">${escapeHtml(t.deck.noSelectionHint)}</span>
        </div>
      `;
      return;
    }

    const primarySquad = selSquads[0] ?? null;
    const primaryVehicle = selVehicles[0] ?? null;

    if (selSquads.length > 0) {
      const headerTitle =
        selSquads.length === 1 && selVehicles.length === 0
          ? `${t.units[primarySquad.kind]} · ${primarySquad.label}`
          : `${t.deck.multiSelected}: ${selSquads.length} ${t.deck.squadsWord}${selVehicles.length > 0 ? ` + ${selVehicles.length} ${t.deck.vehiclesWord}` : ''}`;

      const supp = Math.round(primarySquad.avgSuppression);
      const morale = Math.round(primarySquad.morale);
      const anyGarrisoned = selSquads.some((sq) => sq.garrisonBuildingId !== null);

      const headerBadge = `
        <span class="badge ${primarySquad.faction === 'WEST' ? 'badge-west' : 'badge-east'}">${escapeHtml(t.factions[primarySquad.faction])}</span>
        <span class="badge badge-stage" data-testid="drill-stage-badge">${escapeHtml(t.drillStages[primarySquad.drillStage])}</span>
        <span class="badge" style="background:rgba(255,255,255,0.06);border-color:var(--border-subtle);color:var(--text-secondary)">${escapeHtml(t.orders[primarySquad.order])}</span>
      `;
      const metricsHtml = `
        <span>${escapeHtml(t.deck.alive)}: <strong class="tabular">${primarySquad.aliveCount}</strong></span>
        ${primarySquad.downedCount > 0 ? `<span style="color:#ff9d93">${escapeHtml(t.deck.downed)}: <strong class="tabular">${primarySquad.downedCount}</strong></span>` : ''}
        <span class="meter">${escapeHtml(t.deck.suppression)} <span class="meter-track"><span class="meter-fill supp" style="width:${Math.min(100, supp)}%"></span></span></span>
        <span class="meter">${escapeHtml(t.deck.morale)} <span class="meter-track"><span class="meter-fill" style="width:${Math.min(100, morale)}%"></span></span></span>
      `;

      let bodyHtml = '';
      if (selSquads.length === 1) {
        const pills = primarySquad.soldierIds
          .map((id) => soldierById.get(id))
          .filter((s): s is SoldierState => s !== undefined && (s.alive || s.downed))
          .map((s) => {
            const hpPct = Math.max(0, Math.min(100, (s.hp / Math.max(1, s.maxHp)) * 100));
            const rescueBadge = t.rescueBadges[s.rescueState];
            const locTag =
              s.inBuildingId !== null
                ? `${t.deck.inBuilding} ${s.floorIndex + 1}`
                : s.inTrenchId !== null
                ? t.deck.inTrench
                : '';
            const cls = s.downed ? 'downed' : s.rescueState !== 'NONE' ? 'rescued' : '';
            return `
              <div class="soldier-pill ${cls}">
                <div class="soldier-top">
                  <span class="soldier-name" title="${escapeHtml(t.ranks[Math.max(0, Math.min(4, s.rank))])} ${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>
                  <span class="tabular" style="font-size:9px;color:${hpPct < 40 ? '#ff9489' : '#9ab36f'}">${Math.round(hpPct)}%</span>
                </div>
                <div class="soldier-meta">
                  <span>${escapeHtml(t.roles[s.role])} · ${escapeHtml(t.postures[s.posture])}</span>
                  ${
                    rescueBadge
                      ? `<span class="badge badge-rescue">${escapeHtml(rescueBadge)}</span>`
                      : s.jammed
                      ? `<span class="badge badge-alert">${escapeHtml(t.deck.jammed)}</span>`
                      : locTag
                      ? `<span>${escapeHtml(locTag)}</span>`
                      : s.fpvCharges > 0
                      ? `<span style="color:#63f09b">FPV ${s.fpvCharges}</span>`
                      : ''
                  }
                </div>
              </div>
            `;
          })
          .join('');
        bodyHtml = `<div class="soldier-strip">${pills}</div>`;
      } else {
        bodyHtml = `<div class="soldier-strip">${selSquads
          .map(
            (sq) => `
            <div class="soldier-pill">
              <div class="soldier-top">
                <span class="soldier-name">${escapeHtml(t.unitsShort[sq.kind])} ${escapeHtml(sq.label)}</span>
                <span class="tabular">${sq.aliveCount}</span>
              </div>
              <div class="soldier-meta">
                <span>${escapeHtml(t.drillStages[sq.drillStage])}</span>
                <span>${Math.round(sq.avgSuppression)}%</span>
              </div>
            </div>`
          )
          .join('')}</div>`;
      }

      const drillBtns = DRILL_ORDER.map(
        (d) => `<button type="button" class="drill-btn ${primarySquad.drill === d ? 'active' : ''}" data-sel="drill" data-drill="${d}" title="${escapeHtml(t.drillTips[d])}">${escapeHtml(t.drillsShort[d])}</button>`
      ).join('');
      const stanceBtns = STANCE_ORDER.map(
        (st) => `<button type="button" class="${primarySquad.stance === st ? 'active' : ''}" data-sel="stance" data-stance="${st}" title="${escapeHtml(t.deck.stanceTips[st])}">${escapeHtml(t.stances[st])}</button>`
      ).join('');

      const portraitHtml = renderPortraitHtml(primarySquad.kind, 'sel-portrait', t.units[primarySquad.kind]);
      this.selectionEl.innerHTML = `
        <div class="sel-top-row">
          ${portraitHtml}
          <div class="sel-head-stack">
            <div class="sel-header">
              <div class="sel-title-group">
                <span class="sel-title">${escapeHtml(headerTitle)}</span>
                ${headerBadge}
              </div>
              <div class="sel-metrics">${metricsHtml}</div>
            </div>
            <div class="quick-order-bar">
              <button type="button" data-sel="move" data-testid="quick-order-move" title="${escapeHtml(t.deck.orderButtons.moveTip)}" class="${state.activeTool.kind === 'MOVE' ? 'blue-active' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.move)}</button>
              <button type="button" data-sel="attack" data-testid="quick-order-attack" title="${escapeHtml(t.deck.orderButtons.attackTip)}" class="${state.activeTool.kind === 'ATTACK' ? 'danger' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.attack)}</button>
              <button type="button" data-sel="garrison" data-testid="quick-order-garrison" title="${escapeHtml(t.deck.orderButtons.garrisonTip)}" class="${state.activeTool.kind === 'GARRISON' ? 'amber-active' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.garrison)}</button>
              ${anyGarrisoned ? `<button type="button" data-sel="exit-garrison" title="${escapeHtml(t.deck.orderButtons.exitGarrisonTip)}" class="order-btn">${escapeHtml(t.deck.orderButtons.exitGarrison)}</button>` : ''}
              <button type="button" data-sel="fortify" title="${escapeHtml(t.deck.orderButtons.fortifyTip)}" class="${state.activeTool.kind === 'FORTIFY' ? 'amber-active' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.fortify)}</button>
              <button type="button" data-sel="smoke" title="${escapeHtml(t.deck.orderButtons.smokeTip)}" class="${state.activeTool.kind === 'SMOKE' ? 'amber-active' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.smoke)}</button>
              <button type="button" data-sel="retreat" data-testid="quick-order-retreat" title="${escapeHtml(t.deck.orderButtons.retreatTip)}" class="order-btn">${escapeHtml(t.deck.orderButtons.retreat)}</button>
            </div>
          </div>
        </div>
        ${bodyHtml}
        <div class="drill-bar">${drillBtns}</div>
        <div class="action-row">
          <div class="btn-group">${stanceBtns}</div>
          <div class="btn-group">
            <button type="button" class="fpv-launch-btn" data-sel="fpv-manual" data-testid="fpv-manual-btn" title="${escapeHtml(t.deck.flyFpvTip)}" ${totalFpvCharges <= 0 ? 'disabled' : ''}>
              ${escapeHtml(t.deck.flyFpv)}${totalFpvCharges > 0 ? ` (${totalFpvCharges})` : ''}
            </button>
            <button type="button" data-sel="fpv-auto" data-testid="fpv-auto-btn" title="${escapeHtml(t.deck.autoFpvTip)}" ${totalFpvCharges <= 0 ? 'disabled' : ''}>${escapeHtml(t.deck.autoFpv)}</button>
          </div>
        </div>
      `;
    } else if (primaryVehicle) {
      const hpPct = Math.max(0, Math.min(100, (primaryVehicle.hp / Math.max(1, primaryVehicle.maxHp)) * 100));
      const portraitHtml = renderPortraitHtml(primaryVehicle.kind, 'sel-portrait', t.units[primaryVehicle.kind]);
      this.selectionEl.innerHTML = `
        <div class="sel-top-row">
          ${portraitHtml}
          <div class="sel-head-stack">
            <div class="sel-header">
              <div class="sel-title-group">
                <span class="sel-title">${escapeHtml(t.units[primaryVehicle.kind])} · ${escapeHtml(primaryVehicle.label)}</span>
                <span class="badge ${primaryVehicle.faction === 'WEST' ? 'badge-west' : 'badge-east'}">${escapeHtml(t.factions[primaryVehicle.faction])}</span>
                ${primaryVehicle.tracked ? `<span class="badge badge-danger">${escapeHtml(t.deck.tracked)}</span>` : ''}
              </div>
              <div class="sel-metrics">
                <span>${escapeHtml(t.orders[primaryVehicle.order])}</span>
                <span>${escapeHtml(t.deck.kills)}: <strong class="tabular">${primaryVehicle.kills}</strong></span>
              </div>
            </div>
            <div class="quick-order-bar">
              <button type="button" data-sel="move" data-testid="quick-order-move" title="${escapeHtml(t.deck.orderButtons.moveTip)}" class="${state.activeTool.kind === 'MOVE' ? 'blue-active' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.move)}</button>
              <button type="button" data-sel="attack" data-testid="quick-order-attack" title="${escapeHtml(t.deck.orderButtons.attackTip)}" class="${state.activeTool.kind === 'ATTACK' ? 'danger' : 'order-btn'}">${escapeHtml(t.deck.orderButtons.attack)}</button>
              <button type="button" data-sel="retreat" data-testid="quick-order-retreat" title="${escapeHtml(t.deck.orderButtons.retreatTip)}" class="order-btn">${escapeHtml(t.deck.orderButtons.retreat)}</button>
            </div>
          </div>
        </div>
        <div class="soldier-strip">
          <div class="soldier-pill">
            <div class="soldier-top"><span>${escapeHtml(t.deck.hp)}</span><span class="tabular">${Math.round(primaryVehicle.hp)}/${primaryVehicle.maxHp}</span></div>
            <div class="meter-track" style="width:100%"><div class="meter-fill ${hpPct < 35 ? 'hp-low' : ''}" style="width:${hpPct.toFixed(0)}%"></div></div>
          </div>
          ${
            primaryVehicle.maxAmmo > 0
              ? `<div class="soldier-pill"><div class="soldier-top"><span>${escapeHtml(t.deck.ammo)}</span><span class="tabular">${primaryVehicle.ammo}/${primaryVehicle.maxAmmo}</span></div></div>`
              : ''
          }
          ${
            primaryVehicle.maxCargoCrates > 0
              ? `<div class="soldier-pill"><div class="soldier-top"><span>${escapeHtml(t.deck.cargo)}</span><span class="tabular">${primaryVehicle.cargoCrates}/${primaryVehicle.maxCargoCrates}</span></div></div>`
              : ''
          }
        </div>
        <div class="hint-line">${escapeHtml(t.deck.noSelectionHint)} · ${escapeHtml(t.deck.rotateHint)}</div>
      `;
    }

    this.selectionEl.querySelectorAll<HTMLButtonElement>('button[data-sel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switch (btn.dataset.sel) {
          case 'drill': this.callbacks.onSetDrill(btn.dataset.drill as DrillKind); break;
          case 'stance': this.callbacks.onSetStance(btn.dataset.stance as Stance); break;
          case 'move': this.callbacks.onStartMoveTool(); break;
          case 'attack': this.callbacks.onStartAttackTool(); break;
          case 'garrison': this.callbacks.onStartGarrisonTool(); break;
          case 'exit-garrison': this.callbacks.onExitGarrison(); break;
          case 'fortify': this.callbacks.onStartFortifyTool(); break;
          case 'smoke': this.callbacks.onStartSmokeTool(); break;
          case 'retreat': this.callbacks.onOrderRetreat(); break;
          case 'fpv-manual': this.callbacks.onLaunchFpv(true); break;
          case 'fpv-auto': this.callbacks.onLaunchFpv(false); break;
        }
      });
    });
  }

  private renderPalette(snapshot: RenderSnapshot, state: HudViewState): void {
    const t = getTranslations(state.lang);
    const fac = snapshot.playerFaction;
    const econ = snapshot.economy[fac];
    const buildings = snapshot.buildings.filter((b) => b.faction === fac && b.alive && b.complete);
    const availableKinds = new Set(buildings.map((b) => b.kind));
    const queueCount = buildings.reduce((sum, b) => sum + b.productionQueue.length, 0);

    const key = [
      state.lang,
      state.paletteTab,
      state.trenchShape,
      state.trenchType,
      state.activeTool.kind,
      state.activeTool.kind === 'PLACE_FORT' ? state.activeTool.fortKind : '',
      state.activeTool.kind === 'BUILD_STRUCTURE' ? state.activeTool.buildingKind : '',
      Math.floor(econ.supply / 5),
      Math.floor(econ.manpower),
      econ.hasResearch ? 1 : 0,
      Array.from(availableKinds).sort().join(','),
      queueCount,
    ].join('|');

    if (key === this.lastPalKey) return;
    this.lastPalKey = key;

    let bodyHtml = '';
    if (state.paletteTab === 'units') {
      const units = (Object.keys(UNIT_SPECS) as UnitKind[]).filter((u) => {
        const spec = UNIT_SPECS[u];
        return !spec.factionOnly || spec.factionOnly === fac;
      });
      bodyHtml = `
        <div class="palette-grid">
          ${units
            .map((u) => {
              const spec = UNIT_SPECS[u];
              const hasBuilding = availableKinds.has(spec.requiresBuilding) || (spec.requiresBuilding === 'BARRACKS' && availableKinds.has('HQ'));
              const needsResearch = spec.requiresResearch && !econ.hasResearch;
              const canAfford = econ.supply >= spec.supplyCost && econ.manpower >= spec.manpowerCost;
              const disabled = !hasBuilding || needsResearch || !canAfford;
              const costLine = needsResearch
                ? t.deck.researchLocked
                : !hasBuilding
                ? `${t.buildings[spec.requiresBuilding]}!`
                : `${spec.supplyCost} ${t.deck.supplyShortWord}${spec.manpowerCost > 0 ? ` · ${spec.manpowerCost} ${t.deck.menShortWord}` : ''}`;
              const supAbbr = state.lang === 'de' ? 'N' : 'S';
              const compactCost = needsResearch
                ? t.deck.researchLocked
                : !hasBuilding
                ? `${t.buildings[spec.requiresBuilding]}!`
                : `${spec.supplyCost} ${supAbbr}${spec.manpowerCost > 0 ? ` · ${spec.manpowerCost} M` : ''}`;
              return `
                <button
                  type="button"
                  class="palette-item unit-card ${needsResearch ? 'locked' : ''}"
                  data-pal="unit"
                  data-unit="${u}"
                  title="${escapeHtml(t.units[u])} — ${escapeHtml(costLine)} (${escapeHtml(t.buildings[spec.requiresBuilding])})"
                  ${disabled ? 'disabled' : ''}
                >
                  ${renderPortraitHtml(u, 'pal-portrait', t.unitsShort[u])}
                  <div class="palette-item-info">
                    <div class="palette-item-top">
                      <span>${escapeHtml(t.unitsShort[u])}</span>
                      ${needsResearch ? '<span class="badge badge-alert">🔒</span>' : ''}
                    </div>
                    <div class="palette-item-sub">
                      <span>${escapeHtml(compactCost)}</span>
                    </div>
                  </div>
                </button>
              `;
            })
            .join('')}
        </div>
        ${queueCount > 0 ? `<div class="hint-line tabular">${escapeHtml(t.deck.queue)}: ${queueCount}</div>` : ''}
      `;
    } else if (state.paletteTab === 'trenches') {
      const drawing = state.activeTool.kind === 'TRENCH_DRAW';
      bodyHtml = `
        <div class="sub-label">${escapeHtml(t.deck.trenchShape)}</div>
        <div class="chip-row">
          ${TRENCH_SHAPES.map(
            (sh) => `<button type="button" data-pal="shape" data-shape="${sh}" class="${state.trenchShape === sh ? 'active' : ''}">${escapeHtml(t.trenchShapes[sh])}</button>`
          ).join('')}
        </div>
        <div class="sub-label">${escapeHtml(t.deck.trenchType)}</div>
        <div class="chip-row two">
          ${TRENCH_TYPES.map(
            (tp) => `<button type="button" data-pal="ttype" data-ttype="${tp}" class="${state.trenchType === tp ? 'active' : ''}">${escapeHtml(t.trenchTypes[tp])}</button>`
          ).join('')}
        </div>
        <button type="button" data-pal="draw-trench" data-testid="draw-trench-btn" class="${drawing ? 'amber-active' : 'primary'}">
          ${escapeHtml(drawing ? t.deck.cancelTool : t.deck.startDrawTrench)}
        </button>
        <div class="sub-label">${escapeHtml(t.deck.fortifications)}</div>
        <div class="palette-grid">
          ${FORT_ORDER.map((fk) => {
            const spec = FORTIFICATION_SPECS[fk];
            const active = state.activeTool.kind === 'PLACE_FORT' && state.activeTool.fortKind === fk;
            return `
              <button type="button" class="palette-item ${active ? 'amber-active' : ''}" data-pal="fort" data-fort="${fk}">
                <div class="palette-item-top"><span>${escapeHtml(t.fortifications[fk])}</span></div>
                <div class="palette-item-sub"><span>${spec.cost} ${escapeHtml(t.deck.supplyShortWord)} · ${spec.buildTimeSec} ${escapeHtml(t.deck.secWord)}</span></div>
              </button>
            `;
          }).join('')}
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="palette-grid">
          ${BUILD_ORDER.map((bk) => {
            const spec = BUILDING_SPECS[bk];
            const active = state.activeTool.kind === 'BUILD_STRUCTURE' && state.activeTool.buildingKind === bk;
            return `
              <button type="button" class="palette-item ${active ? 'amber-active' : ''}" data-pal="build" data-build="${bk}">
                <div class="palette-item-top"><span>${escapeHtml(t.buildings[bk])}</span></div>
                <div class="palette-item-sub"><span>${spec.cost} ${escapeHtml(t.deck.supplyShortWord)} · ${spec.hp} ${escapeHtml(t.deck.hpWord)}</span></div>
              </button>
            `;
          }).join('')}
        </div>
        <div class="hint-line">${escapeHtml(t.deck.buildHint)}</div>
      `;
    }

    this.paletteEl.innerHTML = `
      <div class="palette-tabs">
        <button type="button" data-pal="tab" data-tab="units" class="${state.paletteTab === 'units' ? 'active' : ''}">${escapeHtml(t.deck.tabs.units)}</button>
        <button type="button" data-pal="tab" data-tab="trenches" data-testid="tab-trenches-btn" class="${state.paletteTab === 'trenches' ? 'active' : ''}">${escapeHtml(t.deck.tabs.trenches)}</button>
        <button type="button" data-pal="tab" data-tab="base" class="${state.paletteTab === 'base' ? 'active' : ''}">${escapeHtml(t.deck.tabs.base)}</button>
      </div>
      <div class="palette-body">${bodyHtml}</div>
    `;

    this.paletteEl.querySelectorAll<HTMLButtonElement>('button[data-pal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switch (btn.dataset.pal) {
          case 'tab': this.callbacks.onSetPaletteTab(btn.dataset.tab as PaletteTab); break;
          case 'unit': this.callbacks.onProduceUnit(btn.dataset.unit as UnitKind); break;
          case 'shape': this.callbacks.onSetTrenchShape(btn.dataset.shape as TrenchShape); break;
          case 'ttype': this.callbacks.onSetTrenchType(btn.dataset.ttype as TrenchType); break;
          case 'draw-trench':
            if (state.activeTool.kind === 'TRENCH_DRAW') this.callbacks.onCancelTool();
            else this.callbacks.onStartTrenchDraw();
            break;
          case 'fort': this.callbacks.onStartPlaceFort(btn.dataset.fort as FortificationKind); break;
          case 'build': this.callbacks.onStartBuildStructure(btn.dataset.build as BuildingKind); break;
        }
      });
    });
  }

  private renderToast(toastText: string | null): void {
    if (toastText === this.lastToastText) return;
    this.lastToastText = toastText;
    if (!toastText) {
      this.toastEl.hidden = true;
      return;
    }
    this.toastEl.textContent = toastText;
    this.toastEl.hidden = false;
  }

  private renderMinimap(snapshot: RenderSnapshot, state: HudViewState): void {
    const t = getTranslations(state.lang);
    const hasMap = snapshot.economy[snapshot.playerFaction].hasLiveMinimap;
    const lockKey = `${state.lang}|${hasMap}`;
    if (lockKey !== this.lastMinimapLockKey) {
      this.lastMinimapLockKey = lockKey;
      this.minimapTitleEl.textContent = t.minimap.title;
      this.minimapLockEl.hidden = hasMap;
      if (!hasMap) {
        this.minimapLockEl.innerHTML = `
          <strong>${escapeHtml(t.minimap.lockedTitle)}</strong>
          <span>${escapeHtml(t.minimap.lockedSub)}</span>
        `;
      }
    }

    const ctx = this.minimapCtx;
    if (!ctx) return;

    const size = this.minimapCanvas.width;
    const scale = size / MAP_SIZE;

    ctx.fillStyle = '#252e23';
    ctx.fillRect(0, 0, size, size);

    const ridgeGrad = ctx.createLinearGradient(size * 0.36, 0, size * 0.64, 0);
    ridgeGrad.addColorStop(0, 'rgba(130, 128, 92, 0)');
    ridgeGrad.addColorStop(0.5, 'rgba(155, 145, 102, 0.36)');
    ridgeGrad.addColorStop(1, 'rgba(130, 128, 92, 0)');
    ctx.fillStyle = ridgeGrad;
    ctx.fillRect(size * 0.34, 0, size * 0.32, size);

    if (!hasMap) return;

    ctx.strokeStyle = 'rgba(165, 160, 144, 0.52)';
    ctx.lineWidth = 2;
    for (const poly of snapshot.roadPolylines) {
      if (poly.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(poly[0].x * scale, poly[0].z * scale);
      for (let i = 1; i < poly.length; i++) {
        ctx.lineTo(poly[i].x * scale, poly[i].z * scale);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = '#9b8356';
    ctx.lineWidth = 1.6;
    for (const tr of snapshot.trenches) {
      if (tr.collapsed) continue;
      ctx.beginPath();
      ctx.moveTo(tr.x1 * scale, tr.z1 * scale);
      ctx.lineTo(tr.x2 * scale, tr.z2 * scale);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(195, 198, 186, 0.55)';
    for (const wb of snapshot.worldBuildings) {
      if (wb.collapsed) continue;
      const bw = Math.max(3, wb.width * scale);
      const bd = Math.max(3, wb.depth * scale);
      ctx.fillRect(wb.x * scale - bw / 2, wb.z * scale - bd / 2, bw, bd);
    }

    for (const b of snapshot.buildings) {
      if (!b.alive) continue;
      ctx.fillStyle = b.faction === 'WEST' ? '#4f94ea' : '#df5b4e';
      ctx.fillRect(b.x * scale - 2.5, b.z * scale - 2.5, 5, 5);
    }

    for (const f of snapshot.flags) {
      const fx = f.x * scale;
      const fz = f.z * scale;
      ctx.beginPath();
      ctx.arc(fx, fz, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = f.owner === 'WEST' ? '#4f94ea' : f.owner === 'EAST' ? '#df5b4e' : '#9aa095';
      ctx.fill();
      ctx.strokeStyle = '#f2f5ec';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 7px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(f.id, fx, fz + 0.5);
    }

    for (const s of snapshot.soldiers) {
      if (!s.alive) continue;
      ctx.fillStyle = s.faction === 'WEST' ? '#85beff' : '#ff8c82';
      ctx.fillRect(s.x * scale - 1, s.z * scale - 1, 2, 2);
    }

    for (const v of snapshot.vehicles) {
      if (!v.alive) continue;
      ctx.fillStyle = v.faction === 'WEST' ? '#b8d9ff' : '#ffb8b1';
      ctx.fillRect(v.x * scale - 2.2, v.z * scale - 2.2, 4.4, 4.4);
    }

    const halfH = 68 / Math.max(0.55, state.cameraZoom);
    const viewW = halfH * 2 * (16 / 9);
    const viewH = halfH * 2;
    const bx = (state.cameraTarget.x - viewW * 0.5) * scale;
    const bz = (state.cameraTarget.z - viewH * 0.5) * scale;
    ctx.strokeStyle = 'rgba(242, 248, 224, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(bx, bz, viewW * scale, viewH * scale);
  }
}
