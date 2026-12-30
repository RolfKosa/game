import './ui/styles.css';
import { createAudioEngine } from './audio/audioEngine';
import { getTranslations } from './i18n/translations';
import { ARTILLERY_COST, BASE_BUILD_RADIUS, MAP_SIZE } from './sim/constants';
import { createSimulation } from './sim/simulation';
import type {
  BuildingKind,
  CommanderPersonality,
  Difficulty,
  DrillKind,
  Faction,
  FortificationKind,
  GameMode,
  Language,
  MatchConfig,
  RenderSnapshot,
  SaveGamePayload,
  Stance,
  TrenchShape,
  TrenchType,
  UnitKind,
  Vec2,
} from './sim/types';
import { FpvOverlay } from './ui/fpvOverlay';
import { type ActiveTool, HudController, type OffscreenAlert, type PaletteTab } from './ui/hud';
import {
  type AarTab,
  type ActiveModal,
  MenuAndModals,
  type SaveSlotMeta,
} from './ui/menuAndModals';
import { TacticalPinsController } from './ui/tacticalPins';
import { TutorialController } from './ui/tutorial';
import type { QualityPreset, RenderStats } from './view/api';
import { parseQualityPreset, QUALITY_STORAGE_KEY } from './view/postProcessing';
import { createWorldRenderer } from './view/scene';

const SAVE_PREFIX = 'scarpline_slot_';
const LANG_KEY = 'scarpline_lang';

function safeStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeStorageRemove(key: string): boolean {
  try {
    window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function isStorageUsable(): boolean {
  try {
    const probe = '__scarpline_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function readSaveSlots(): SaveSlotMeta[] {
  const slots: SaveSlotMeta[] = [];
  for (let slot = 1; slot <= 3; slot++) {
    const raw = safeStorageGet(`${SAVE_PREFIX}${slot}`);
    if (!raw) {
      slots.push({
        slot,
        label: '',
        savedAtIso: '',
        tick: 0,
        timeSec: 0,
        mode: 'SKIRMISH',
        difficulty: 'BEGINNER',
        exists: false,
      });
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as SaveGamePayload;
      slots.push({
        slot,
        label: parsed.label || `Slot ${slot}`,
        savedAtIso: parsed.savedAtIso || '',
        tick: parsed.tick ?? 0,
        timeSec: parsed.timeSec ?? 0,
        mode: parsed.config?.mode ?? 'SKIRMISH',
        difficulty: parsed.config?.difficulty ?? 'BEGINNER',
        exists: true,
      });
    } catch {
      slots.push({
        slot,
        label: '',
        savedAtIso: '',
        tick: 0,
        timeSec: 0,
        mode: 'SKIRMISH',
        difficulty: 'BEGINNER',
        exists: false,
      });
    }
  }
  return slots;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

function createInitialConfig(
  mode: GameMode = 'SKIRMISH',
  difficulty: Difficulty = 'BEGINNER',
  personality: CommanderPersonality = 'ECHELON'
): MatchConfig {
  return {
    mode,
    difficulty,
    personality,
    playerFaction: 'WEST',
    seed: 20261215,
    maxTickets: 400,
  };
}

function showFatalInitBanner(canvas: HTMLCanvasElement, err: unknown): void {
  const parent = canvas.parentElement ?? document.body;
  const existing = document.getElementById('scarpline-init-error');
  if (existing) existing.remove();
  const banner = document.createElement('div');
  banner.id = 'scarpline-init-error';
  banner.setAttribute('role', 'alert');
  banner.style.cssText =
    'position:fixed;inset:24px auto auto 50%;transform:translateX(-50%);z-index:9999;max-width:560px;' +
    'padding:14px 18px;border:1px solid rgba(255,140,80,0.6);border-radius:8px;' +
    'background:rgba(16,18,22,0.92);color:#f3e8d8;font:13px/1.45 system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,0.5);';
  const msg = err instanceof Error ? err.message : String(err);
  banner.textContent = `Renderer initialization error: ${msg}`;
  parent.appendChild(banner);
}

async function bootstrap(): Promise<void> {
  const canvas = getEl<HTMLCanvasElement>('game-canvas');
  const tacticalPinsLayer = getEl<HTMLDivElement>('tactical-pins-layer');
  const selBoxEl = getEl<HTMLDivElement>('selection-box');
  const hudRoot = getEl<HTMLDivElement>('hud-root');
  const fpvRoot = getEl<HTMLDivElement>('fpv-root');
  const modalRoot = getEl<HTMLDivElement>('modal-root');

  const storedLang = safeStorageGet(LANG_KEY);
  let lang: Language = storedLang === 'en' ? 'en' : 'de';
  let menuMode: GameMode = 'SKIRMISH';
  let menuDifficulty: Difficulty = 'BEGINNER';
  let menuPersonality: CommanderPersonality = 'ECHELON';
  let hasActiveMatch = false;
  let activeModal: ActiveModal = 'MAIN_MENU';
  let aarTab: AarTab = 'battle';
  let modalNotice: string | null = null;
  const storageAvailable = isStorageUsable();

  let paletteTab: PaletteTab = 'units';
  let trenchShape: TrenchShape = 'ZIGZAG';
  let trenchType: TrenchType = 'FIRE';
  let activeTool: ActiveTool = { kind: 'NONE' };
  let trenchPoints: Vec2[] = [];
  let ghostRotation = 0;
  let sandboxOpen = false;
  let sandboxFaction: Faction = 'WEST';
  let sandboxInstantBuild = false;

  let coverLensPinned = false;
  let coverLensHeld = false;
  let lastCoverLensActive = false;
  let lastCoverLensUpdateMs = 0;
  let floorViewActive = false;

  let selectedSquadIds = new Set<number>();
  let selectedVehicleIds = new Set<number>();

  let toastText: string | null = null;
  let toastUntilMs = 0;
  let lastAmbienceActive: boolean | null = null;
  let pointerX = -9999;
  let pointerY = -9999;

  const sim = createSimulation(createInitialConfig(menuMode, menuDifficulty, menuPersonality));
  const renderer = createWorldRenderer(canvas);
  try {
    await renderer.init();
  } catch (err) {
    console.error('[bootstrap] Failed to initialize WorldRenderer:', err);
    showFatalInitBanner(canvas, err);
    return;
  }
  const tacticalPins = new TacticalPinsController(tacticalPinsLayer);
  const audio = createAudioEngine();

  let qualityPreset: QualityPreset = renderer.getQualityPreset();
  const setQualityPreset = (next: QualityPreset): void => {
    const parsed = parseQualityPreset(next);
    if (!parsed) return;
    qualityPreset = parsed;
    renderer.setQualityPreset(parsed);
    safeStorageSet(QUALITY_STORAGE_KEY, parsed);
  };

  const syncTerrainToRenderer = (): void => {
    const raw = sim.getTerrainArrays();
    renderer.setRawTerrain(raw.heights, raw.surface);
  };

  syncTerrainToRenderer();
  // Focus central Eastern Ridge / Flag B immediately behind the Main Menu
  renderer.focusCamera(192, 192);
  renderer.resize(window.innerWidth, window.innerHeight);

  const showToast = (msg: string, durationMs = 2400): void => {
    toastText = msg;
    toastUntilMs = performance.now() + durationMs;
  };

  const computeOffscreenAlerts = (
    snap: RenderSnapshot,
    camTarget: Vec2,
    tutorialActive: boolean
  ): OffscreenAlert[] => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw < 320 || vh < 320) return [];
    const t = getTranslations(lang);
    const fac = snap.playerFaction;
    const cx = vw * 0.5;
    const cy = vh * 0.5;
    const minX = 48;
    const maxX = vw - 48;
    const minY = 112;
    const maxY = vh - 266;

    const candidates: Array<{ id: string; kind: 'FLAG' | 'COMBAT'; label: string; x: number; z: number }> = [];

    for (const f of snap.flags) {
      const contested =
        (f.capturingFaction !== null && f.capturingFaction !== fac) ||
        (f.owner === fac && (fac === 'WEST' ? f.captureProgress < 0.92 : f.captureProgress > -0.92));
      if (contested) {
        candidates.push({
          id: `flag-${f.id}`,
          kind: 'FLAG',
          label: t.deck.alertFlag.replace('{id}', f.id),
          x: f.x,
          z: f.z,
        });
      }
    }

    const combatSpots: Vec2[] = [];
    for (const sq of snap.squads) {
      if (sq.faction !== fac || !sq.inContact || sq.aliveCount <= 0) continue;
      if (combatSpots.some((p) => Math.hypot(p.x - sq.center.x, p.z - sq.center.z) < 30)) continue;
      combatSpots.push({ x: sq.center.x, z: sq.center.z });
      candidates.push({
        id: `combat-${sq.id}`,
        kind: 'COMBAT',
        label: t.deck.alertCombat,
        x: sq.center.x,
        z: sq.center.z,
      });
    }

    const alerts: OffscreenAlert[] = [];
    for (const c of candidates) {
      if (alerts.length >= 3) break;
      const wy = sim.getWorldHeightAt(c.x, c.z) + 2;
      const proj = renderer.projectWorldToScreen(c.x, wy, c.z);
      const isVisible =
        proj !== null &&
        proj.inView &&
        proj.x >= 20 &&
        proj.x <= vw - 20 &&
        proj.y >= 54 &&
        proj.y <= vh - 216;
      if (isVisible) continue;

      let dx = proj ? proj.x - cx : c.x - camTarget.x;
      let dy = proj ? proj.y - cy : c.z - camTarget.z;
      const len = Math.hypot(dx, dy);
      if (len < 0.001) {
        dx = c.x - camTarget.x || 1;
        dy = c.z - camTarget.z || 0;
      }
      const norm = Math.hypot(dx, dy) || 1;
      const nx = dx / norm;
      const ny = dy / norm;

      const tx = nx > 0.0001 ? (maxX - cx) / nx : nx < -0.0001 ? (minX - cx) / nx : Infinity;
      const ty = ny > 0.0001 ? (maxY - cy) / ny : ny < -0.0001 ? (minY - cy) / ny : Infinity;
      const hitT = Math.min(tx, ty);
      let sx = Math.max(minX, Math.min(maxX, cx + nx * hitT));
      let sy = Math.max(minY, Math.min(maxY, cy + ny * hitT));

      if (tutorialActive && sy < 378 && sx > vw - 356) {
        sx = Math.max(minX, vw - 356);
      }

      const angleDeg = (Math.atan2(ny, nx) * 180) / Math.PI + 90;
      alerts.push({
        id: c.id,
        kind: c.kind,
        label: c.label,
        worldX: c.x,
        worldZ: c.z,
        screenX: sx,
        screenY: sy,
        angleDeg,
      });
    }

    return alerts;
  };

  const applySelectionToSnapshot = (snap: RenderSnapshot): void => {
    for (const sq of snap.squads) {
      sq.selected = selectedSquadIds.has(sq.id) && sq.faction === snap.playerFaction;
    }
    for (const vh of snap.vehicles) {
      vh.selected = selectedVehicleIds.has(vh.id) && vh.faction === snap.playerFaction;
    }
  };

  const getPlayerSelectionIds = (): { squadIds: number[]; vehicleIds: number[] } => ({
    squadIds: Array.from(selectedSquadIds),
    vehicleIds: Array.from(selectedVehicleIds),
  });

  const clearTool = (): void => {
    activeTool = { kind: 'NONE' };
    trenchPoints = [];
    renderer.setTrenchPreview([], trenchShape, trenchType, false);
    renderer.setPlacementGhost(null);
  };

  const isCoverLensActive = (): boolean => coverLensPinned || coverLensHeld;

  const refreshCoverOverlay = (force = false): void => {
    const inFpv = sim.getActiveFpvDroneId() !== null;
    const active = isCoverLensActive() && activeModal === 'NONE' && !inFpv;
    if (!active) {
      if (lastCoverLensActive) {
        renderer.setCoverLens(null);
        lastCoverLensActive = false;
      }
      return;
    }
    const now = performance.now();
    if (!force && lastCoverLensActive && now - lastCoverLensUpdateMs < 450) return;
    lastCoverLensActive = true;
    lastCoverLensUpdateMs = now;
    const target = renderer.getCameraTarget();
    const lens = sim.computeCoverOverlay(target.x, target.z, 192, 64);
    renderer.setCoverLens(lens);
  };

  const isPlacementValid = (snap: RenderSnapshot, kind: 'BUILDING' | 'FORTIFICATION', x: number, z: number): boolean => {
    if (x < 12 || z < 12 || x > MAP_SIZE - 12 || z > MAP_SIZE - 12) return false;
    if (kind === 'BUILDING') {
      if (sandboxInstantBuild) return true;
      return snap.buildings.some(
        (b) =>
          b.faction === snap.playerFaction &&
          b.alive &&
          b.complete &&
          Math.hypot(b.x - x, b.z - z) <= BASE_BUILD_RADIUS
      );
    }
    return true;
  };

  let tutorial: TutorialController | null = null;
  let hudRef: HudController | null = null;

  const submitTrench = (): void => {
    const t = getTranslations(lang);
    if (trenchPoints.length < 2) {
      showToast(t.notices.trenchNeedPoints);
      return;
    }
    const first = trenchPoints[0];
    const last = trenchPoints[trenchPoints.length - 1];
    const dx = last.x - first.x;
    const dz = last.z - first.z;
    const len = Math.hypot(dx, dz) || 1;
    const facingX = -dz / len;
    const facingZ = dx / len;
    const midX = (first.x + last.x) * 0.5;
    const midZ = (first.z + last.z) * 0.5;
    const snap = sim.getSnapshot();
    sim.enqueueCommand({
      type: 'DIG_TRENCH',
      faction: snap.playerFaction,
      points: trenchPoints.map((p) => ({ x: p.x, z: p.z })),
      shape: trenchShape,
      trenchType,
      facingX,
      facingZ,
      instant: sandboxInstantBuild || undefined,
    });
    renderer.addOrderPing(midX, midZ, 'TRENCH');
    tutorial?.markTrenchCarved();
    audio.playUiClick();
    audio.playRadio('TRENCH');
    showToast(t.notices.trenchDrawn);
    clearTool();
  };

  const launchFpv = (manual: boolean): void => {
    const t = getTranslations(lang);
    const snap = sim.getSnapshot();
    const chosen = snap.squads.find((sq) => {
      if (!selectedSquadIds.has(sq.id) || sq.faction !== snap.playerFaction) return false;
      return sq.soldierIds.some((id) => {
        const sol = snap.soldiers.find((s) => s.id === id);
        return Boolean(sol && sol.alive && !sol.downed && sol.fpvCharges > 0);
      });
    });

    if (!chosen) {
      showToast(t.notices.noFpvAvailable);
      return;
    }

    const target = renderer.getCameraTarget();
    sim.enqueueCommand({
      type: 'LAUNCH_FPV',
      faction: snap.playerFaction,
      squadId: chosen.id,
      manual,
      targetX: target.x,
      targetZ: target.z,
    });
    tutorial?.markFpvLaunched();
    audio.unlock();
    audio.playUiClick();
    showToast(t.notices.fpvLaunched);
  };

  const produceUnit = (unitKind: UnitKind): void => {
    const snap = sim.getSnapshot();
    const fac = snap.playerFaction;
    const buildings = snap.buildings.filter((b) => b.faction === fac && b.alive && b.complete);
    let producer = buildings.find((b) => {
      if (unitKind === 'MEDEVAC_TEAM') return b.kind === 'MEDIC_TENT';
      if (
        unitKind === 'BRADLEY' ||
        unitKind === 'LEOPARD_2A7V' ||
        unitKind === 'BMP3' ||
        unitKind === 'T90' ||
        unitKind === 'SUPPLY_LORRY' ||
        unitKind === 'AMMO_TRUCK' ||
        unitKind === 'DIGGER'
      ) {
        return b.kind === 'FACTORY';
      }
      return b.kind === 'BARRACKS';
    });
    if (!producer) {
      producer = buildings.find((b) => b.kind === 'HQ');
    }
    if (!producer) return;
    sim.enqueueCommand({
      type: 'PRODUCE_UNIT',
      faction: fac,
      buildingId: producer.id,
      unitKind,
    });
    audio.unlock();
    audio.playUiClick();
  };

  const startNewMatch = (): void => {
    audio.unlock();
    audio.playUiClick();
    const cfg = createInitialConfig(menuMode, menuDifficulty, menuPersonality);
    sim.reset(cfg);
    syncTerrainToRenderer();
    hasActiveMatch = true;
    activeModal = 'NONE';
    modalNotice = null;
    clearTool();
    coverLensPinned = false;
    coverLensHeld = false;
    floorViewActive = false;
    renderer.setFloorViewCutaway(false);
    renderer.setFpvMode(null);
    sandboxOpen = menuMode === 'SANDBOX';
    sandboxInstantBuild = menuMode === 'SANDBOX';

    const snap = sim.getSnapshot();
    const firstRifleSquad = snap.squads.find(
      (s) => s.faction === snap.playerFaction && s.kind === 'RIFLE_SQUAD' && s.aliveCount > 0
    );
    const firstWestSquad =
      firstRifleSquad ?? snap.squads.find((s) => s.faction === snap.playerFaction && s.aliveCount > 0);
    selectedSquadIds = new Set(firstWestSquad ? [firstWestSquad.id] : []);
    selectedVehicleIds = new Set();

    // Frame the player's advancing units and Flag B ridge
    const focusX = firstWestSquad ? Math.min(188, firstWestSquad.center.x + 28) : 192;
    const focusZ = firstWestSquad ? firstWestSquad.center.z : 192;
    renderer.focusCamera(focusX, focusZ);

    if (cfg.mode === 'TUTORIAL') {
      tutorial?.start({ x: focusX, z: focusZ });
      if (firstRifleSquad) {
        tutorial?.markRifleSquadSelected();
      }
    } else {
      tutorial?.stop();
    }
    hudRef?.invalidateRefresh();
    refreshCoverOverlay(true);
  };

  const startBootcamp = (): void => {
    menuMode = 'TUTORIAL';
    menuDifficulty = 'BEGINNER';
    startNewMatch();
  };

  const startBeginnerSkirmish = (): void => {
    menuMode = 'SKIRMISH';
    menuDifficulty = 'BEGINNER';
    startNewMatch();
  };

  const setLang = (next: Language): void => {
    lang = next;
    document.documentElement.lang = next;
    safeStorageSet(LANG_KEY, next);
    audio.playUiClick();
  };

  const saveToSlot = (slot: number): void => {
    const t = getTranslations(lang);
    const snap = sim.getSnapshot();
    const payload = sim.serializeSave(
      `${t.menu.modes[snap.mode]} · ${new Date().toLocaleTimeString(lang === 'de' ? 'de-DE' : 'en-US')}`
    );
    const ok = safeStorageSet(`${SAVE_PREFIX}${slot}`, JSON.stringify(payload));
    modalNotice = ok ? t.saveLoad.savedNotice : t.saveLoad.storageUnavailable;
  };

  const loadFromPayload = (payload: SaveGamePayload): void => {
    const t = getTranslations(lang);
    sim.loadSave(payload);
    syncTerrainToRenderer();
    hasActiveMatch = true;
    menuMode = payload.config.mode === 'TUTORIAL' ? 'SKIRMISH' : payload.config.mode;
    menuDifficulty = payload.config.difficulty;
    menuPersonality = payload.config.personality;
    clearTool();
    tutorial?.stop();
    renderer.setFpvMode(null);
    activeModal = 'NONE';
    modalNotice = null;
    const snap = sim.getSnapshot();
    selectedSquadIds = new Set(snap.squads.filter((s) => s.selected).map((s) => s.id));
    selectedVehicleIds = new Set(snap.vehicles.filter((v) => v.selected).map((v) => v.id));
    hudRef?.invalidateRefresh();
    refreshCoverOverlay(true);
    showToast(t.saveLoad.loadedNotice);
  };

  const fpvOverlay = new FpvOverlay(fpvRoot, {
    onExit: () => {
      sim.enqueueCommand({ type: 'EXIT_FPV' });
      renderer.setFpvMode(null);
      audio.playUiClick();
    },
  });

  const modals = new MenuAndModals(modalRoot, {
    onChangeLang: setLang,
    onChangeMenuConfig: (cfg) => {
      if (cfg.mode) menuMode = cfg.mode;
      if (cfg.difficulty) menuDifficulty = cfg.difficulty;
      if (cfg.personality) menuPersonality = cfg.personality;
      audio.playUiClick();
    },
    onChangeQuality: (preset) => {
      setQualityPreset(preset);
      audio.playUiClick();
    },
    onStartBootcamp: startBootcamp,
    onStartMatch: () => {
      if (menuMode === 'TUTORIAL') menuMode = 'SKIRMISH';
      startNewMatch();
    },
    onResumeMatch: () => {
      activeModal = 'NONE';
      modalNotice = null;
      audio.playUiClick();
    },
    onOpenSaveLoad: () => {
      activeModal = 'SAVE_LOAD';
      modalNotice = null;
      audio.playUiClick();
    },
    onOpenAar: (tab) => {
      activeModal = 'AAR';
      if (tab) aarTab = tab;
      modalNotice = null;
      audio.playUiClick();
    },
    onChangeAarTab: (tab) => {
      aarTab = tab;
      audio.playUiClick();
    },
    onCloseModal: () => {
      activeModal = hasActiveMatch ? 'NONE' : 'MAIN_MENU';
      modalNotice = null;
      audio.playUiClick();
    },
    onSaveSlot: (slot) => {
      saveToSlot(slot);
      audio.playUiClick();
    },
    onLoadSlot: (slot) => {
      const raw = safeStorageGet(`${SAVE_PREFIX}${slot}`);
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as SaveGamePayload;
        loadFromPayload(parsed);
        audio.playUiClick();
      } catch {
        modalNotice = getTranslations(lang).saveLoad.importError;
      }
    },
    onDeleteSlot: (slot) => {
      safeStorageRemove(`${SAVE_PREFIX}${slot}`);
      modalNotice = null;
      audio.playUiClick();
    },
    onExportJson: () => {
      const t = getTranslations(lang);
      const payload = sim.serializeSave(`Scarpline_${new Date().toISOString().slice(0, 16)}`);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `scarpline-save-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      modalNotice = t.saveLoad.exportedNotice;
      audio.playUiClick();
    },
    onImportJson: (payload) => {
      loadFromPayload(payload);
      audio.playUiClick();
    },
    onImportError: () => {
      modalNotice = getTranslations(lang).saveLoad.importError;
    },
  });

  const hud = new HudController(hudRoot, {
    onTogglePause: () => {
      sim.enqueueCommand({ type: 'TOGGLE_PAUSE' });
      tutorial?.markPauseToggled();
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSetSpeed: (speed) => {
      sim.enqueueCommand({ type: 'SET_GAME_SPEED', speed });
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onToggleCoverLens: () => {
      coverLensPinned = !coverLensPinned;
      if (coverLensPinned) tutorial?.markCoverLensToggled();
      refreshCoverOverlay(true);
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onToggleFloorView: () => {
      floorViewActive = !floorViewActive;
      renderer.setFloorViewCutaway(floorViewActive);
      tutorial?.markFloorViewToggled();
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onToggleSandbox: () => {
      sandboxOpen = !sandboxOpen;
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onOpenSaveLoad: () => {
      activeModal = 'SAVE_LOAD';
      modalNotice = null;
      audio.playUiClick();
    },
    onOpenAar: () => {
      activeModal = 'AAR';
      modalNotice = null;
      audio.playUiClick();
    },
    onToggleLang: () => {
      setLang(lang === 'de' ? 'en' : 'de');
      hudRef?.invalidateRefresh();
    },
    onToggleMute: () => {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
      hudRef?.invalidateRefresh();
    },
    onOpenHelp: () => {
      activeModal = 'HELP';
      audio.playUiClick();
    },
    onOpenMenu: () => {
      if (menuMode === 'TUTORIAL') menuMode = 'SKIRMISH';
      activeModal = 'MAIN_MENU';
      audio.playUiClick();
    },
    onMinimapClick: (x, z) => {
      renderer.focusCamera(x, z);
      refreshCoverOverlay(true);
      audio.playUiClick();
    },
    onJumpToWorld: (x, z) => {
      renderer.focusCamera(x, z);
      refreshCoverOverlay(true);
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onQuickSelectUnit: (kind, id, focus) => {
      const snap = sim.getSnapshot();
      if (kind === 'SQUAD') {
        const sq = snap.squads.find((s) => s.id === id && s.faction === snap.playerFaction);
        if (!sq) return;
        selectedSquadIds = new Set([id]);
        selectedVehicleIds = new Set();
        if (sq.kind === 'RIFLE_SQUAD') tutorial?.markRifleSquadSelected();
        if (sq.kind === 'RECON_TEAM') tutorial?.markReconSelected();
        if (focus) renderer.focusCamera(sq.center.x, sq.center.z);
      } else {
        const vh = snap.vehicles.find((v) => v.id === id && v.faction === snap.playerFaction);
        if (!vh) return;
        selectedSquadIds = new Set();
        selectedVehicleIds = new Set([id]);
        if (focus) renderer.focusCamera(vh.x, vh.z);
      }
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSetDrill: (drill: DrillKind) => {
      const { squadIds } = getPlayerSelectionIds();
      if (squadIds.length === 0) return;
      sim.enqueueCommand({ type: 'SET_DRILL', squadIds, drill });
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSetStance: (stance: Stance) => {
      const { squadIds } = getPlayerSelectionIds();
      if (squadIds.length === 0) return;
      sim.enqueueCommand({ type: 'SET_STANCE', squadIds, stance });
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartMoveTool: () => {
      clearTool();
      activeTool = { kind: 'MOVE' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartAttackTool: () => {
      clearTool();
      activeTool = { kind: 'ATTACK' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartArtilleryTool: () => {
      if (activeTool.kind === 'ARTILLERY') {
        clearTool();
      } else {
        clearTool();
        activeTool = { kind: 'ARTILLERY' };
      }
      hudRef?.invalidateRefresh();
      audio.unlock();
      audio.playUiClick();
    },
    onStartGarrisonTool: () => {
      clearTool();
      activeTool = { kind: 'GARRISON' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onExitGarrison: () => {
      const { squadIds } = getPlayerSelectionIds();
      if (squadIds.length === 0) return;
      sim.enqueueCommand({ type: 'EXIT_GARRISON', squadIds });
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartFortifyTool: () => {
      clearTool();
      activeTool = { kind: 'FORTIFY' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartSmokeTool: () => {
      clearTool();
      activeTool = { kind: 'SMOKE' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onOrderRetreat: () => {
      const snap = sim.getSnapshot();
      const { squadIds, vehicleIds } = getPlayerSelectionIds();
      if (squadIds.length === 0 && vehicleIds.length === 0) return;
      const hq = snap.buildings.find(
        (b) => b.faction === snap.playerFaction && b.kind === 'HQ' && b.alive
      );
      const depot = snap.depots[snap.playerFaction];
      const rx = (hq ? hq.x : depot.x) + (snap.playerFaction === 'WEST' ? 14 : -14);
      const rz = hq ? hq.z : depot.z;
      if (squadIds.length > 0) {
        sim.enqueueCommand({ type: 'SET_DRILL', squadIds, drill: 'TACTICAL_RETREAT' });
      }
      sim.enqueueCommand({ type: 'MOVE', squadIds, vehicleIds, x: rx, z: rz });
      renderer.addOrderPing(rx, rz, 'MOVE');
      showToast(getTranslations(lang).notices.retreatOrdered);
      hudRef?.invalidateRefresh();
      audio.playUiClick();
      audio.playRadio('MOVE');
    },
    onLaunchFpv: launchFpv,
    onSetPaletteTab: (tab) => {
      paletteTab = tab;
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onProduceUnit: produceUnit,
    onSetTrenchShape: (shape) => {
      trenchShape = shape;
      if (activeTool.kind === 'TRENCH_DRAW') {
        activeTool = { kind: 'TRENCH_DRAW', shape, trenchType };
        renderer.setTrenchPreview(trenchPoints, trenchShape, trenchType, true);
      }
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSetTrenchType: (type) => {
      trenchType = type;
      if (activeTool.kind === 'TRENCH_DRAW') {
        activeTool = { kind: 'TRENCH_DRAW', shape: trenchShape, trenchType: type };
        renderer.setTrenchPreview(trenchPoints, trenchShape, trenchType, true);
      }
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartTrenchDraw: () => {
      clearTool();
      activeTool = { kind: 'TRENCH_DRAW', shape: trenchShape, trenchType };
      trenchPoints = [];
      renderer.setTrenchPreview([], trenchShape, trenchType, true);
      tutorial?.markTrenchToolOpened();
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onFinishTrenchDraw: () => {
      submitTrench();
      hudRef?.invalidateRefresh();
    },
    onCancelTool: () => {
      clearTool();
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartPlaceFort: (fortKind: FortificationKind) => {
      clearTool();
      activeTool = { kind: 'PLACE_FORT', fortKind };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onStartBuildStructure: (buildingKind: BuildingKind) => {
      clearTool();
      activeTool = { kind: 'BUILD_STRUCTURE', buildingKind };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSandboxSetFaction: (faction) => {
      sandboxFaction = faction;
      if (activeTool.kind === 'SANDBOX_SPAWN') {
        activeTool = { kind: 'SANDBOX_SPAWN', faction, unitKind: activeTool.unitKind };
      }
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSandboxSpawnTool: (unitKind) => {
      if (activeTool.kind === 'SANDBOX_SPAWN' && activeTool.unitKind === unitKind) {
        clearTool();
      } else {
        clearTool();
        activeTool = { kind: 'SANDBOX_SPAWN', faction: sandboxFaction, unitKind };
      }
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSandboxGiveSupply: () => {
      const snap = sim.getSnapshot();
      sim.enqueueCommand({ type: 'SANDBOX_GIVE_SUPPLY', faction: snap.playerFaction, amount: 1000 });
      showToast(getTranslations(lang).notices.supplyAdded);
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSandboxHealAll: () => {
      sim.enqueueCommand({ type: 'SANDBOX_HEAL_ALL' });
      showToast(getTranslations(lang).notices.allHealed);
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSandboxArtilleryTool: () => {
      clearTool();
      activeTool = { kind: 'SANDBOX_ARTILLERY' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
    onSandboxToggleInstant: () => {
      sandboxInstantBuild = !sandboxInstantBuild;
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    },
  });
  hudRef = hud;

  tutorial = new TutorialController(hud.getTutorialContainer(), {
    onFocusTarget: () => {
      const snap = sim.getSnapshot();
      if (tutorial) {
        const pt = tutorial.getFocusTarget(snap);
        renderer.focusCamera(pt.x, pt.z);
        refreshCoverOverlay(true);
      }
      audio.playUiClick();
    },
    onSkipStep: () => {
      tutorial?.skipStep();
      audio.playUiClick();
    },
    onExit: () => {
      tutorial?.stop();
      menuMode = 'SKIRMISH';
      menuDifficulty = 'BEGINNER';
      activeModal = 'MAIN_MENU';
      audio.playUiClick();
    },
    onStartBeginnerMatch: () => {
      startBeginnerSkirmish();
    },
  });

  // ==================== INPUT HANDLING (macOS Trackpad + Mouse + Keys) ====================
  const pressedKeys = new Set<string>();
  let isBoxDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let pointerMoved = false;

  const isTypingTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;

  const issueOrderAt = (clientX: number, clientY: number, attackMove: boolean): void => {
    const snap = sim.getSnapshot();
    const { squadIds, vehicleIds } = getPlayerSelectionIds();
    if (squadIds.length === 0 && vehicleIds.length === 0) return;

    const pick = renderer.pickEntityAtScreen(clientX, clientY, snap);
    if (!pick.worldPoint) return;

    // Right-clicking an enterable world building garrisons selected squads inside
    if (pick.hitWorldBuildingId !== null && squadIds.length > 0 && !attackMove) {
      const wb = snap.worldBuildings.find((b) => b.id === pick.hitWorldBuildingId);
      sim.enqueueCommand({
        type: 'GARRISON',
        squadIds,
        buildingId: pick.hitWorldBuildingId,
      });
      renderer.addOrderPing(wb ? wb.x : pick.worldPoint.x, wb ? wb.z : pick.worldPoint.z, 'GARRISON');
      tutorial?.markGarrisonOrdered();
      showToast(getTranslations(lang).notices.garrisonOrdered);
      audio.playUiClick();
      audio.playRadio('GARRISON');
      return;
    }

    const hitEnemySquad = pick.hitSquadIds.some((id) => {
      const sq = snap.squads.find((s) => s.id === id);
      return sq && sq.faction !== snap.playerFaction;
    });
    const hitEnemyVeh = pick.hitVehicleIds.some((id) => {
      const v = snap.vehicles.find((vh) => vh.id === id);
      return v && v.faction !== snap.playerFaction;
    });

    const useAttack = attackMove || hitEnemySquad || hitEnemyVeh;
    sim.enqueueCommand({
      type: useAttack ? 'ATTACK_MOVE' : 'MOVE',
      squadIds,
      vehicleIds,
      x: pick.worldPoint.x,
      z: pick.worldPoint.z,
    });
    renderer.addOrderPing(pick.worldPoint.x, pick.worldPoint.z, useAttack ? 'ATTACK' : 'MOVE');
    const flagB = snap.flags.find((f) => f.id === 'B');
    tutorial?.markOrderIssued(
      pick.worldPoint.x,
      pick.worldPoint.z,
      flagB ? { x: flagB.x, z: flagB.z } : { x: 192, z: 192 }
    );
    showToast(
      useAttack
        ? getTranslations(lang).notices.attackMoveOrdered
        : getTranslations(lang).notices.moveOrdered
    );
    audio.playUiClick();
    audio.playRadio(useAttack ? 'ATTACK' : 'MOVE');
  };

  window.addEventListener('resize', () => {
    renderer.resize(window.innerWidth, window.innerHeight);
  });

  // Prevent Safari page pinch-zoom rubber-banding
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false } as AddEventListenerOptions);
  document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false } as AddEventListenerOptions);

  canvas.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      e.preventDefault();
      if (activeModal !== 'NONE') return;
      if (sim.getActiveFpvDroneId() !== null) return;

      if (e.ctrlKey || e.altKey) {
        // Trackpad Pinch-to-Zoom (ctrlKey=true on macOS Safari/Chrome) or Option+Wheel
        // Negative deltaY = pinch-out / scroll-up -> zoom IN (higher zoom factor)
        renderer.zoomCamera(-e.deltaY * 0.14);
        refreshCoverOverlay();
        return;
      }

      const isDiscreteMouseWheel =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE ||
        (Math.abs(e.deltaX) === 0 && Math.abs(e.deltaY) >= 40);

      if (isDiscreteMouseWheel) {
        const lineScale = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 0.55 : 0.024;
        renderer.zoomCamera(-e.deltaY * lineScale);
        refreshCoverOverlay();
      } else {
        // Two-finger trackpad pan (inversely scaled by zoom factor)
        const panScale = 0.11 / Math.max(0.48, renderer.getCameraZoom());
        renderer.panCamera(e.deltaX * panScale, e.deltaY * panScale);
      }
    },
    { passive: false }
  );

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e: PointerEvent) => {
    audio.unlock();
    if (activeModal !== 'NONE') return;
    if (sim.getActiveFpvDroneId() !== null) return;
    const snap = sim.getSnapshot();

    // RMB or macOS Ctrl+Click
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) {
      e.preventDefault();
      if (activeTool.kind === 'TRENCH_DRAW') {
        submitTrench();
        return;
      }
      if (activeTool.kind !== 'NONE') {
        clearTool();
        return;
      }
      issueOrderAt(e.clientX, e.clientY, e.shiftKey);
      return;
    }

    if (e.button !== 0) return;

    // Active tool clicks
    if (activeTool.kind !== 'NONE') {
      const worldPt = renderer.screenToWorld(e.clientX, e.clientY);
      if (!worldPt) return;
      const t = getTranslations(lang);

      if (activeTool.kind === 'TRENCH_DRAW') {
        trenchPoints.push({ x: worldPt.x, z: worldPt.z });
        renderer.setTrenchPreview(trenchPoints, trenchShape, trenchType, true);
        audio.playUiClick();
        return;
      }
      if (activeTool.kind === 'PLACE_FORT') {
        sim.enqueueCommand({
          type: 'PLACE_FORTIFICATION',
          faction: snap.playerFaction,
          kind: activeTool.fortKind,
          x: worldPt.x,
          z: worldPt.z,
          rotation: ghostRotation,
          instant: sandboxInstantBuild || undefined,
        });
        showToast(t.notices.fortPlaced);
        audio.playUiClick();
        clearTool();
        return;
      }
      if (activeTool.kind === 'BUILD_STRUCTURE') {
        if (!isPlacementValid(snap, 'BUILDING', worldPt.x, worldPt.z)) return;
        sim.enqueueCommand({
          type: 'BUILD_STRUCTURE',
          faction: snap.playerFaction,
          kind: activeTool.buildingKind,
          x: worldPt.x,
          z: worldPt.z,
          instant: sandboxInstantBuild || undefined,
        });
        showToast(t.notices.structurePlaced);
        audio.playUiClick();
        clearTool();
        return;
      }
      if (activeTool.kind === 'GARRISON') {
        const b = sim.getBuildingAt(worldPt.x, worldPt.z);
        const { squadIds } = getPlayerSelectionIds();
        if (b && !b.collapsed && squadIds.length > 0) {
          const wb = snap.worldBuildings.find((item) => item.id === b.id);
          sim.enqueueCommand({ type: 'GARRISON', squadIds, buildingId: b.id });
          renderer.addOrderPing(wb ? wb.x : worldPt.x, wb ? wb.z : worldPt.z, 'GARRISON');
          tutorial?.markGarrisonOrdered();
          showToast(t.notices.garrisonOrdered);
          audio.playUiClick();
          audio.playRadio('GARRISON');
          clearTool();
        }
        return;
      }
      if (activeTool.kind === 'FORTIFY') {
        const b = sim.getBuildingAt(worldPt.x, worldPt.z);
        if (b && !b.collapsed) {
          sim.enqueueCommand({ type: 'FORTIFY_BUILDING', buildingId: b.id, faction: snap.playerFaction });
          showToast(t.notices.fortifyOrdered);
          audio.playUiClick();
          clearTool();
        }
        return;
      }
      if (activeTool.kind === 'SMOKE') {
        const { squadIds } = getPlayerSelectionIds();
        if (squadIds.length > 0) {
          sim.enqueueCommand({ type: 'CALL_SMOKE', squadIds, x: worldPt.x, z: worldPt.z });
          audio.playUiClick();
        }
        clearTool();
        return;
      }
      if (activeTool.kind === 'MOVE') {
        issueOrderAt(e.clientX, e.clientY, false);
        clearTool();
        return;
      }
      if (activeTool.kind === 'ATTACK') {
        issueOrderAt(e.clientX, e.clientY, true);
        clearTool();
        return;
      }
      if (activeTool.kind === 'ARTILLERY') {
        const isSkirmish = snap.mode === 'SKIRMISH';
        const canFire =
          snap.artilleryCooldown <= 0 &&
          (!isSkirmish || snap.economy[snap.playerFaction].supply >= ARTILLERY_COST);
        if (canFire) {
          sim.enqueueCommand({
            type: 'CALL_ARTILLERY',
            faction: snap.playerFaction,
            x: worldPt.x,
            z: worldPt.z,
          });
          renderer.addOrderPing(worldPt.x, worldPt.z, 'ARTILLERY');
          audio.playRadio('ARTILLERY');
          audio.playUiClick();
          showToast(t.notices.artilleryFired);
        }
        clearTool();
        hudRef?.invalidateRefresh();
        return;
      }
      if (activeTool.kind === 'SANDBOX_SPAWN') {
        sim.enqueueCommand({
          type: 'SANDBOX_SPAWN',
          faction: activeTool.faction,
          unitKind: activeTool.unitKind,
          x: worldPt.x,
          z: worldPt.z,
        });
        audio.playUiClick();
        return;
      }
      if (activeTool.kind === 'SANDBOX_ARTILLERY') {
        sim.enqueueCommand({ type: 'SANDBOX_ARTILLERY', x: worldPt.x, z: worldPt.z });
        renderer.addOrderPing(worldPt.x, worldPt.z, 'ARTILLERY');
        audio.playRadio('ARTILLERY');
        showToast(t.notices.artilleryFired);
        audio.playUiClick();
        clearTool();
        hudRef?.invalidateRefresh();
        return;
      }
    }

    // Begin box drag / click selection
    isBoxDragging = true;
    pointerMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointerleave', () => {
    pointerX = -9999;
    pointerY = -9999;
  });

  canvas.addEventListener('pointermove', (e: PointerEvent) => {
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (activeModal !== 'NONE') return;
    const snap = sim.getSnapshot();

    if (activeTool.kind === 'TRENCH_DRAW' && trenchPoints.length > 0) {
      const worldPt = renderer.screenToWorld(e.clientX, e.clientY);
      if (worldPt) {
        renderer.setTrenchPreview([...trenchPoints, { x: worldPt.x, z: worldPt.z }], trenchShape, trenchType, true);
      }
    } else if (activeTool.kind === 'PLACE_FORT') {
      const worldPt = renderer.screenToWorld(e.clientX, e.clientY);
      if (worldPt) {
        renderer.setPlacementGhost({
          kind: 'FORTIFICATION',
          fortificationKind: activeTool.fortKind,
          x: worldPt.x,
          z: worldPt.z,
          rotation: ghostRotation,
          valid: isPlacementValid(snap, 'FORTIFICATION', worldPt.x, worldPt.z),
        });
      }
    } else if (activeTool.kind === 'BUILD_STRUCTURE') {
      const worldPt = renderer.screenToWorld(e.clientX, e.clientY);
      if (worldPt) {
        renderer.setPlacementGhost({
          kind: 'BUILDING',
          buildingKind: activeTool.buildingKind,
          x: worldPt.x,
          z: worldPt.z,
          rotation: 0,
          valid: isPlacementValid(snap, 'BUILDING', worldPt.x, worldPt.z),
        });
      }
    }

    if (!isBoxDragging) return;
    const dist = Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY);
    if (dist > 6) {
      pointerMoved = true;
      const left = Math.min(dragStartX, e.clientX);
      const top = Math.min(dragStartY, e.clientY);
      selBoxEl.hidden = false;
      selBoxEl.style.left = `${left}px`;
      selBoxEl.style.top = `${top}px`;
      selBoxEl.style.width = `${Math.abs(e.clientX - dragStartX)}px`;
      selBoxEl.style.height = `${Math.abs(e.clientY - dragStartY)}px`;
    }
  });

  canvas.addEventListener('pointerup', (e: PointerEvent) => {
    if (!isBoxDragging) return;
    isBoxDragging = false;
    selBoxEl.hidden = true;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if capture lost
    }

    const snap = sim.getSnapshot();
    if (pointerMoved) {
      const hits = renderer.pickEntitiesInBox(
        dragStartX,
        dragStartY,
        e.clientX,
        e.clientY,
        snap,
        snap.playerFaction
      );
      if (e.shiftKey) {
        hits.squadIds.forEach((id) => selectedSquadIds.add(id));
        hits.vehicleIds.forEach((id) => selectedVehicleIds.add(id));
      } else {
        selectedSquadIds = new Set(hits.squadIds);
        selectedVehicleIds = new Set(hits.vehicleIds);
      }
      audio.playUiClick();
    } else {
      const pick = renderer.pickEntityAtScreen(e.clientX, e.clientY, snap);
      const friendlySquads = pick.hitSquadIds.filter((id) =>
        snap.squads.some((s) => s.id === id && s.faction === snap.playerFaction)
      );
      const friendlyVehs = pick.hitVehicleIds.filter((id) =>
        snap.vehicles.some((v) => v.id === id && v.faction === snap.playerFaction)
      );

      if (e.shiftKey) {
        friendlySquads.forEach((id) => selectedSquadIds.add(id));
        friendlyVehs.forEach((id) => selectedVehicleIds.add(id));
      } else {
        selectedSquadIds = new Set(friendlySquads);
        selectedVehicleIds = new Set(friendlyVehs);
      }
      if (friendlySquads.length > 0 || friendlyVehs.length > 0) {
        audio.playUiClick();
      } else if (pick.hitBuildingId !== null) {
        const bld = snap.buildings.find(
          (b) => b.id === pick.hitBuildingId && b.faction === snap.playerFaction && b.alive
        );
        if (bld) {
          paletteTab = 'units';
          const n = getTranslations(lang).notices;
          const hint =
            bld.kind === 'BARRACKS'
              ? n.clickedBarracks
              : bld.kind === 'FACTORY'
              ? n.clickedFactory
              : bld.kind === 'MEDIC_TENT'
              ? n.clickedMedic
              : bld.kind === 'RESEARCH'
              ? n.clickedResearch
              : bld.kind === 'FOB'
              ? n.clickedFob
              : n.clickedHq;
          showToast(hint, 3200);
          audio.playUiClick();
        }
      }
    }
    hudRef?.invalidateRefresh();
  });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (isTypingTarget(e.target)) return;
    const code = e.code;

    // macOS Option (Alt) hold shows Cover Lens; Ctrl is reserved strictly for Ctrl+Click secondary-click
    if (code === 'AltLeft' || code === 'AltRight') {
      if (!coverLensHeld) {
        coverLensHeld = true;
        tutorial?.markCoverLensToggled();
        refreshCoverOverlay(true);
        hudRef?.invalidateRefresh();
      }
    }

    pressedKeys.add(code);

    const inFpv = sim.getActiveFpvDroneId() !== null;

    if (code === 'Space') {
      e.preventDefault();
      if (!inFpv && activeModal === 'NONE') {
        sim.enqueueCommand({ type: 'TOGGLE_PAUSE' });
        tutorial?.markPauseToggled();
        hudRef?.invalidateRefresh();
        audio.playUiClick();
      }
      return;
    }

    if (code === 'Escape') {
      e.preventDefault();
      if (inFpv) {
        sim.enqueueCommand({ type: 'EXIT_FPV' });
        renderer.setFpvMode(null);
      } else if (activeTool.kind !== 'NONE') {
        clearTool();
      } else if (activeModal !== 'NONE' && activeModal !== 'MAIN_MENU') {
        activeModal = hasActiveMatch ? 'NONE' : 'MAIN_MENU';
      }
      hudRef?.invalidateRefresh();
      audio.playUiClick();
      return;
    }

    if (code === 'Enter' && activeTool.kind === 'TRENCH_DRAW') {
      e.preventDefault();
      submitTrench();
      hudRef?.invalidateRefresh();
      return;
    }

    if (activeModal !== 'NONE' || inFpv) return;

    if (code === 'KeyV') {
      e.preventDefault();
      coverLensPinned = !coverLensPinned;
      if (coverLensPinned) tutorial?.markCoverLensToggled();
      refreshCoverOverlay(true);
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    } else if (code === 'KeyF') {
      e.preventDefault();
      floorViewActive = !floorViewActive;
      renderer.setFloorViewCutaway(floorViewActive);
      tutorial?.markFloorViewToggled();
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    } else if (code === 'KeyM') {
      clearTool();
      activeTool = { kind: 'MOVE' };
      hudRef?.invalidateRefresh();
      audio.playUiClick();
    } else if (code === 'KeyQ' && activeTool.kind === 'PLACE_FORT') {
      ghostRotation -= Math.PI / 8;
    } else if (code === 'KeyE' && activeTool.kind === 'PLACE_FORT') {
      ghostRotation += Math.PI / 8;
    }
  });

  window.addEventListener('keyup', (e: KeyboardEvent) => {
    const code = e.code;
    pressedKeys.delete(code);
    if (!pressedKeys.has('AltLeft') && !pressedKeys.has('AltRight')) {
      if (coverLensHeld) {
        coverLensHeld = false;
        refreshCoverOverlay();
      }
    }
  });

  window.addEventListener('blur', () => {
    pressedKeys.clear();
    coverLensHeld = false;
    refreshCoverOverlay();
  });

  // ==================== MAIN LOOP ====================
  let lastFrameMs = performance.now();
  let smoothedFps = 60;
  let lastFpvDroneId: number | null = null;
  let rafId = 0;

  const frame = (nowMs: number): void => {
    const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    const instFps = 1 / dtSec;
    smoothedFps = smoothedFps * 0.9 + Math.min(120, instFps) * 0.1;

    if (toastText && nowMs >= toastUntilMs) {
      toastText = null;
    }

    const fpvId = sim.getActiveFpvDroneId();

    // Continuous camera / FPV keyboard controls
    if (activeModal === 'NONE') {
      if (fpvId !== null) {
        let throttle = 0;
        let yawInput = 0;
        let pitchInput = 0;
        if (pressedKeys.has('KeyW')) throttle += 1;
        if (pressedKeys.has('KeyS')) throttle -= 0.7;
        if (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft')) yawInput -= 1;
        if (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight')) yawInput += 1;
        if (pressedKeys.has('ArrowUp')) pitchInput += 1;
        if (pressedKeys.has('ArrowDown')) pitchInput -= 1;
        const dive = pressedKeys.has('Space');
        sim.enqueueCommand({
          type: 'PILOT_FPV_INPUT',
          droneId: fpvId,
          throttle,
          yawInput,
          pitchInput,
          dive,
        });
      } else {
        const panSpeed = (68 * dtSec) / Math.max(0.48, renderer.getCameraZoom());
        let px = 0;
        let pz = 0;
        if (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp')) pz -= panSpeed;
        if (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown')) pz += panSpeed;
        if (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft')) px -= panSpeed;
        if (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight')) px += panSpeed;
        if (px !== 0 || pz !== 0) renderer.panCamera(px, pz);

        if (activeTool.kind !== 'PLACE_FORT') {
          if (pressedKeys.has('KeyQ')) renderer.rotateCamera(-1.4 * dtSec);
          if (pressedKeys.has('KeyE')) renderer.rotateCamera(1.4 * dtSec);
        }
      }
    } else if (activeModal === 'MAIN_MENU') {
      // Gentle cinematic drift across Eastern Ridge behind Main Menu
      renderer.rotateCamera(0.03 * dtSec);
    }

    // Step simulation (keeps battlefield visibly alive behind Main Menu too)
    sim.step(dtSec);

    const snapshot = sim.getSnapshot();
    const dirtyChunks = sim.consumeDirtyChunks();
    const impactDecals = sim.drainImpactDecals();
    applySelectionToSnapshot(snapshot);

    // Sync FPV camera transition
    if (snapshot.activeFpvDroneId !== lastFpvDroneId) {
      lastFpvDroneId = snapshot.activeFpvDroneId;
      renderer.setFpvMode(lastFpvDroneId);
    }

    // Update Cover Lens overlay periodically when enabled
    if (isCoverLensActive()) {
      refreshCoverOverlay();
    }

    // Read camera target & active FPV drone once per frame
    const preCamTarget = renderer.getCameraTarget();
    const activeDrone =
      snapshot.activeFpvDroneId !== null
        ? snapshot.drones.find((d) => d.id === snapshot.activeFpvDroneId && d.alive) ?? null
        : null;

    // Update Bootcamp tutorial state & golden 3D beacon
    if (tutorial) {
      if (activeModal === 'NONE' && !activeDrone) {
        tutorial.update(snapshot, preCamTarget, selectedSquadIds, nowMs);
      }
      renderer.setTutorialBeacon(
        activeModal === 'NONE' && !activeDrone ? tutorial.getBeacon(snapshot, lang) : null
      );
    }

    // Render 3D scene
    renderer.update(snapshot, dtSec, dirtyChunks, impactDecals);
    const renderStats = renderer.getRenderStats();
    const cameraYaw = renderer.getCameraYaw();

    // Audio propagation, radio chatter, ambience & FPV drone hum
    const camTarget = renderer.getCameraTarget();
    const audioEvents = sim.drainAudioEvents();
    audio.processEvents(audioEvents, camTarget.x, camTarget.z, renderer.getCameraZoom());

    const radioEvents = sim.drainRadioEvents();
    if (activeModal === 'NONE') {
      for (const ev of radioEvents) {
        if (ev.faction === snapshot.playerFaction) {
          audio.playRadio(ev.cue);
        }
      }
    }

    const ambienceActive = activeModal === 'NONE';
    if (ambienceActive !== lastAmbienceActive) {
      lastAmbienceActive = ambienceActive;
      audio.setAmbienceActive(ambienceActive);
    }

    const nearestDroneDist = snapshot.drones.reduce((best, d) => {
      if (!d.alive) return best;
      return Math.min(best, Math.hypot(d.x - camTarget.x, d.z - camTarget.z));
    }, 999);
    audio.updateDroneLoop(Boolean(activeDrone), nearestDroneDist, activeDrone ? activeDrone.signal : 100);

    // Update FPV HUD overlay
    const groundY = activeDrone ? sim.getWorldHeightAt(activeDrone.x, activeDrone.z) : 0;
    fpvOverlay.update(activeDrone, groundY, lang);

    const hudVisible = activeModal === 'NONE' && !activeDrone;
    const tutorialActive = Boolean(tutorial?.isActive());
    const offscreenAlerts = hudVisible
      ? computeOffscreenAlerts(snapshot, camTarget, tutorialActive)
      : [];

    // Update Retina projected DOM tactical pins (flags, context-aware base buildings, living squad pills)
    tacticalPins.update(snapshot, {
      visible: hudVisible,
      lang,
      cameraZoom: renderer.getCameraZoom(),
      altHeld: coverLensHeld,
      pointerX,
      pointerY,
      projectWorldToScreen: (x, y, z) => renderer.projectWorldToScreen(x, y, z),
      getHeightAt: (x, z) => sim.getWorldHeightAt(x, z),
    });

    // Update Tactical HUD & live telemetry drawer
    (
      hud as unknown as {
        setTelemetry?: (stats: RenderStats, yaw: number, terrainDirty?: boolean) => void;
      }
    ).setTelemetry?.(renderStats, cameraYaw, dirtyChunks.length > 0);
    hud.update(snapshot, {
      visible: hudVisible,
      lang,
      muted: audio.isMuted(),
      fps: renderStats.fps > 0 ? renderStats.fps : smoothedFps,
      coverLensActive: isCoverLensActive(),
      floorViewActive,
      paletteTab,
      trenchShape,
      trenchType,
      activeTool,
      trenchPointCount: trenchPoints.length,
      sandboxOpen,
      sandboxFaction,
      sandboxInstantBuild,
      cameraTarget: camTarget,
      cameraZoom: renderer.getCameraZoom(),
      toastText,
      tutorialActive,
      tutorialStep: tutorial && tutorial.isActive() && !tutorial.isCompleted() ? tutorial.getStep() : null,
      offscreenAlerts,
    });

    // Update Bootcamp Tutorial floating card / completion banner
    tutorial?.render(hudVisible, lang);

    // Update Main Menu / Modals / Victory Banner
    modals.render({
      activeModal,
      aarTab,
      lang,
      hasActiveMatch,
      mode: menuMode,
      difficulty: menuDifficulty,
      personality: menuPersonality,
      qualityPreset,
      playerFaction: snapshot.playerFaction,
      winner: snapshot.winner,
      saveSlots: activeModal === 'SAVE_LOAD' ? readSaveSlots() : [],
      storageAvailable,
      modalNotice,
      aar: activeModal === 'AAR' || snapshot.winner ? sim.getAAR() : null,
    });

    rafId = requestAnimationFrame(frame);
  };

  // Expose safe QA / Playwright inspection API
  const debugApi = {
    getState: () => {
      const snap = sim.getSnapshot();
      return {
        activeModal,
        lang,
        tick: snap.tick,
        timeSec: snap.timeSec,
        paused: snap.paused,
        fps: Math.round(smoothedFps),
        mode: snap.mode,
        difficulty: snap.difficulty,
        winner: snap.winner,
        activeFpvDroneId: snap.activeFpvDroneId,
        coverLensActive: isCoverLensActive(),
        floorViewActive,
        trenchCount: snap.trenches.length,
        soldierCount: snap.soldiers.filter((s) => s.alive).length,
        selectedSquadIds: Array.from(selectedSquadIds),
        hasLiveMinimap: snap.economy[snap.playerFaction].hasLiveMinimap,
        cameraTarget: renderer.getCameraTarget(),
        cameraZoom: renderer.getCameraZoom(),
        activeTool: activeTool.kind,
        sandboxOpen,
      };
    },
    setQuality: (q: QualityPreset) => {
      setQualityPreset(q);
    },
    getQuality: (): QualityPreset => renderer.getQualityPreset(),
    getCameraMode: (): 'PERSPECTIVE' => renderer.getCameraMode(),
    getLoadedBaseModelsCount: (): number => renderer.getLoadedBaseModelsCount(),
    getLoadedSoldierModelsCount: (): number => renderer.getLoadedSoldierModelsCount(),
    getTacticalPinCount: (): number => tacticalPins.getVisiblePinCount(),
    getLoadedModelsCount: () => {
      const r = renderer as unknown as { getLoadedModelsCount?: () => number };
      return typeof r.getLoadedModelsCount === 'function' ? r.getLoadedModelsCount() : 0;
    },
    getTexturedModelsCount: () => {
      const r = renderer as unknown as { getTexturedModelsCount?: () => number };
      return typeof r.getTexturedModelsCount === 'function' ? r.getTexturedModelsCount() : 0;
    },
    getLoadedPropModelsCount: () => {
      const r = renderer as unknown as { getLoadedPropModelsCount?: () => number };
      return typeof r.getLoadedPropModelsCount === 'function' ? r.getLoadedPropModelsCount() : 0;
    },
    getTexturedPropModelsCount: () => {
      const r = renderer as unknown as { getTexturedPropModelsCount?: () => number };
      return typeof r.getTexturedPropModelsCount === 'function' ? r.getTexturedPropModelsCount() : 0;
    },
    getRenderStats: () => renderer.getDebugStats(),
    getAudioLoadedCount: () => {
      const a = audio as unknown as { getLoadedBufferCount?: () => number };
      return typeof a.getLoadedBufferCount === 'function' ? a.getLoadedBufferCount() : 0;
    },
    getArtilleryCooldown: () => sim.getSnapshot().artilleryCooldown,
    getArtilleryStrikeCount: () => sim.getSnapshot().artilleryStrikes.length,
    getCombatFeedLength: () => sim.getSnapshot().combatFeed.length,
    getTutorialState: () => (tutorial ? tutorial.getState() : null),
    getDifficulty: () => sim.getSnapshot().difficulty,
    startBootcamp,
    startSkirmish: () => {
      if (menuMode === 'TUTORIAL') menuMode = 'SKIRMISH';
      startNewMatch();
    },
    selectFirstSquad: () => {
      const snap = sim.getSnapshot();
      const sq = snap.squads.find((s) => s.faction === snap.playerFaction && s.aliveCount > 0);
      if (sq) {
        selectedSquadIds = new Set([sq.id]);
        selectedVehicleIds = new Set();
        renderer.focusCamera(sq.center.x, sq.center.z);
        return sq.id;
      }
      return null;
    },
    selectReconSquad: () => {
      const snap = sim.getSnapshot();
      const sq = snap.squads.find(
        (s) => s.faction === snap.playerFaction && s.kind === 'RECON_TEAM' && s.aliveCount > 0
      );
      if (sq) {
        selectedSquadIds = new Set([sq.id]);
        selectedVehicleIds = new Set();
        return sq.id;
      }
      return null;
    },
    focusFlag: (flagId: string) => {
      const f = sim.getSnapshot().flags.find((fl) => fl.id === flagId);
      if (f) renderer.focusCamera(f.x, f.z);
    },
    setCoverLens: (on: boolean) => {
      coverLensPinned = on;
      refreshCoverOverlay(true);
    },
    setFloorView: (on: boolean) => {
      floorViewActive = on;
      renderer.setFloorViewCutaway(on);
    },
    launchFpvManual: () => {
      const snap = sim.getSnapshot();
      const sq = snap.squads.find(
        (s) => s.faction === snap.playerFaction && s.kind === 'RECON_TEAM' && s.aliveCount > 0
      );
      if (sq) selectedSquadIds = new Set([sq.id]);
      launchFpv(true);
    },
    exitFpv: () => {
      sim.enqueueCommand({ type: 'EXIT_FPV' });
      renderer.setFpvMode(null);
    },
    drawSampleTrench: () => {
      sim.enqueueCommand({
        type: 'DIG_TRENCH',
        faction: 'WEST',
        points: [
          { x: 158, z: 175 },
          { x: 162, z: 192 },
          { x: 158, z: 208 },
        ],
        shape: 'ZIGZAG',
        trenchType: 'FIRE',
        facingX: 1,
        facingZ: 0,
        instant: true,
      });
    },
    openAar: (tab: AarTab = 'battle') => {
      activeModal = 'AAR';
      aarTab = tab;
    },
    openSaveLoad: () => {
      activeModal = 'SAVE_LOAD';
    },
    openSandbox: (open: boolean) => {
      sandboxOpen = open;
    },
    closeModal: () => {
      activeModal = hasActiveMatch ? 'NONE' : 'MAIN_MENU';
    },
    setLang,
  };
  (window as unknown as { __SCARPLINE_DEBUG__: typeof debugApi }).__SCARPLINE_DEBUG__ = debugApi;

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    tacticalPins.dispose();
    modals.dispose();
    audio.dispose();
    renderer.dispose();
  });

  rafId = requestAnimationFrame(frame);
}

void bootstrap().catch((err) => {
  console.error('[bootstrap] Unhandled startup error:', err);
  const canvas = document.getElementById('game-canvas');
  if (canvas instanceof HTMLCanvasElement) {
    showFatalInitBanner(canvas, err);
  }
});
