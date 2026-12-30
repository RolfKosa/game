import { drainWorldImpactDecals, flushWorldDynamicStructures, createWorldEngine } from './world/index';
import type { IWorldEngine } from './world/api';
import { SeededPRNG } from './prng';
import type { SimCommand } from './commands';
import type { ISimulation } from './simulationApi';
import {
  ARTILLERY_COOLDOWN_SEC,
  ARTILLERY_COST,
  ARTILLERY_DAMAGE,
  ARTILLERY_RADIUS,
  ARTILLERY_SHELLS,
  BUILDING_SPECS,
  DEFAULT_ARMY_CAP,
  FACTION_MANPOWER,
  FORTIFICATION_SPECS,
  FORTIFY_BUILDING_COST,
  MAX_STEPS_PER_FRAME,
  STARTING_SUPPLY,
  STARTING_TICKETS,
  TICK_DT,
  UNIT_SPECS,
} from './constants';
import type {
  AfterActionReport,
  ArtilleryStrikeState,
  AudioEvent,
  AudioEventKind,
  BuildingKind,
  BuildingState,
  CombatFeedItem,
  CoverLensData,
  ExplosionEvent,
  Faction,
  FactionEconomyState,
  FallenEntry,
  FlagPoint,
  ImpactDecalEvent,
  ImpactEvent,
  MatchConfig,
  ProjectileVisual,
  RadioCueKind,
  RadioEvent,
  RenderSnapshot,
  SaveGamePayload,
  SoldierRole,
  SoldierState,
  SquadState,
  UnitKind,
  Vec2,
  VehicleState,
} from './types';
import { clamp, dist2D, oppositeFaction, type SimContext } from './combat/context';
import { applyExplosion, stepBallistics, throwSmokeGrenade } from './combat/ballistics';
import { launchFpvDrone, setFpvPilotInput, stepDrones } from './combat/drones';
import { pickSoldierName, stepAllSoldierAI } from './ai/soldierAI';
import { stepMedicRescue } from './ai/medicRescue';
import { refreshResearchAndConnectivity, stepEconomy } from './economy/economy';
import { stepCommanderAI } from './ai/commanderAI';

const SAVE_VERSION = 1;

const radioThrottleMap = new WeakMap<SimContext, Map<string, number>>();
const feedThrottleMap = new WeakMap<SimContext, Map<string, number>>();

const RADIO_COOLDOWNS: Record<RadioCueKind, number> = {
  ARTILLERY: 0,
  FLAG: 0,
  MOVE: 1.8,
  ATTACK: 1.8,
  GARRISON: 2.0,
  TRENCH: 2.0,
  FPV: 2.5,
  MEDIC: 8.0,
  CONTACT: 18.0,
  SUPPRESSED: 14.0,
};

function emitRadioEvent(ctx: SimContext, cue: RadioCueKind, faction: Faction): void {
  let map = radioThrottleMap.get(ctx);
  if (!map) {
    map = new Map();
    radioThrottleMap.set(ctx, map);
  }
  const key = `${faction}:${cue}`;
  const last = map.get(key) ?? -999;
  const cd = RADIO_COOLDOWNS[cue] ?? 2.0;
  if (cd > 0 && ctx.timeSec - last < cd) return;
  map.set(key, ctx.timeSec);
  if (ctx.radioEvents.length >= 24) ctx.radioEvents.shift();
  ctx.radioEvents.push({ cue, faction });
}

function pushCombatFeed(
  ctx: SimContext,
  textDe: string,
  textEn: string,
  kind: CombatFeedItem['kind'],
  x?: number,
  z?: number
): void {
  if (kind === 'SUPPLY') {
    let map = feedThrottleMap.get(ctx);
    if (!map) {
      map = new Map();
      feedThrottleMap.set(ctx, map);
    }
    const last = map.get('SUPPLY') ?? -999;
    if (ctx.timeSec - last < 12.0) return;
    map.set('SUPPLY', ctx.timeSec);
  }
  const item: CombatFeedItem = {
    id: ctx.nextId(),
    timeSec: Math.round(ctx.timeSec),
    textDe,
    textEn,
    kind,
    ...(x !== undefined ? { x } : {}),
    ...(z !== undefined ? { z } : {}),
  };
  ctx.combatFeed.push(item);
  while (ctx.combatFeed.length > 12) ctx.combatFeed.shift();
}

function addImpactEvent(
  ctx: SimContext,
  x: number,
  y: number,
  z: number,
  kind: ImpactEvent['kind'],
  ttl?: number
): ImpactEvent {
  const dur = ttl ?? (kind === 'SPARK' ? 0.35 : kind === 'BLOOD' ? 0.45 : 0.65);
  while (ctx.impacts.length >= 60) ctx.impacts.shift();
  const imp: ImpactEvent = { id: ctx.nextId(), x, y, z, kind, ttl: dur, maxTtl: dur };
  ctx.impacts.push(imp);
  return imp;
}

function makeDefaultEconomy(faction: Faction, maxTickets: number): FactionEconomyState {
  const mp = FACTION_MANPOWER[faction];
  return {
    faction,
    supply: STARTING_SUPPLY,
    manpower: mp.start,
    manpowerCap: mp.cap,
    armyCap: DEFAULT_ARMY_CAP,
    armyUsed: 0,
    ammoCratesTotal: 0,
    hasResearch: true,
    hasLiveMinimap: true,
    tickets: maxTickets,
    maxTickets,
    kills: 0,
    losses: 0,
    rescues: 0,
    vehiclesLost: 0,
    flagsHeld: 0,
    supplyDelivered: 0,
  };
}

function roleForSquadIndex(kind: UnitKind, idx: number): SoldierRole {
  if (kind === 'RIFLE_SQUAD') {
    if (idx === 0) return 'MG';
    if (idx === 1) return 'AT';
    if (idx === 2) return 'MARKSMAN';
    return 'RIFLE';
  }
  if (kind === 'MG_TEAM') return idx < 2 ? 'MG' : 'RIFLE';
  if (kind === 'AT_TEAM') return idx === 0 ? 'AT' : 'RIFLE';
  if (kind === 'RECON_TEAM') return idx === 0 ? 'FPV_OP' : idx === 1 ? 'MARKSMAN' : 'RIFLE';
  if (kind === 'ENGINEER_TEAM') return 'ENGINEER';
  if (kind === 'MEDEVAC_TEAM') return idx === 0 ? 'MEDIC' : 'STRETCHER';
  return 'RIFLE';
}

export class Simulation implements ISimulation {
  private ctx!: SimContext;
  private accumulator = 0;
  private lastTickMs = 0;
  private avgTickMs = 0;
  private raycastsLastTick = 0;
  private pendingCommands: { cmd: SimCommand; faction: Faction }[] = [];
  private soldierById = new Map<number, SoldierState>();
  private squadById = new Map<number, SquadState>();
  private vehicleById = new Map<number, VehicleState>();
  private buildingById = new Map<number, BuildingState>();

  constructor(config: MatchConfig) {
    this.reset(config);
  }

  private getBuildingByIdIndexed(id: number): BuildingState | undefined {
    const hit = this.buildingById.get(id);
    if (hit) return hit;
    // Sync fallback if external AI modules push directly to ctx.buildings.
    if (this.buildingById.size !== this.ctx.buildings.length) {
      for (let i = 0; i < this.ctx.buildings.length; i++) {
        const b = this.ctx.buildings[i];
        this.buildingById.set(b.id, b);
      }
      return this.buildingById.get(id);
    }
    return undefined;
  }

  private rebuildEntityIndices(): void {
    this.soldierById.clear();
    this.squadById.clear();
    this.vehicleById.clear();
    this.buildingById.clear();
    for (let i = 0; i < this.ctx.soldiers.length; i++) {
      const s = this.ctx.soldiers[i];
      this.soldierById.set(s.id, s);
    }
    for (let i = 0; i < this.ctx.squads.length; i++) {
      const sq = this.ctx.squads[i];
      this.squadById.set(sq.id, sq);
    }
    for (let i = 0; i < this.ctx.vehicles.length; i++) {
      const v = this.ctx.vehicles[i];
      this.vehicleById.set(v.id, v);
    }
    for (let i = 0; i < this.ctx.buildings.length; i++) {
      const b = this.ctx.buildings[i];
      this.buildingById.set(b.id, b);
    }
  }

  public getWorldEngine(): IWorldEngine {
    return this.ctx.world;
  }

  public reset(config: MatchConfig): void {
    const isTutorial = config.mode === 'TUTORIAL';
    const isBeginnerSkirmish = config.mode === 'SKIRMISH' && config.difficulty === 'BEGINNER';
    const safeConfig: MatchConfig = {
      ...config,
      maxTickets: isTutorial ? 600 : config.maxTickets || STARTING_TICKETS,
    };
    const world = createWorldEngine(safeConfig.seed);
    const rng = new SeededPRNG(safeConfig.seed ^ 0x9e3779b9);

    this.soldierById.clear();
    this.squadById.clear();
    this.vehicleById.clear();
    this.buildingById.clear();

    const ctx: SimContext = {
      world,
      rng,
      config: safeConfig,
      tick: 0,
      timeSec: 0,
      paused: false,
      gameSpeed: 1,
      winner: null,
      winReasonDe: '',
      winReasonEn: '',
      activeFpvDroneId: null,
      squads: [],
      soldiers: [],
      vehicles: [],
      drones: [],
      buildings: [],
      flags: [],
      projectiles: [],
      smokes: [],
      explosions: [],
      impacts: [],
      audioQueue: [],
      radioEvents: [],
      combatFeed: [],
      artilleryCooldown: { WEST: 0, EAST: 0 },
      artilleryStrikes: [],
      economy: {
        WEST: makeDefaultEconomy('WEST', safeConfig.maxTickets),
        EAST: makeDefaultEconomy('EAST', safeConfig.maxTickets),
      },
      commanderLog: [],
      timeline: [],
      roster: new Map<number, FallenEntry>(),
      pendingLorryRespawns: [],
      fpvInputs: new Map(),
      aiMemory: {
        WEST: new Map(),
        EAST: new Map(),
      },
      aiNextThinkSec: 2.5,
      aiLastLogMinute: 0,
      supplyConnectivityTimer: 0.5,
      timelineSampleTimer: 10,
      ticketBleedTimer: 1.0,
      nextIdCounter: 1,

      nextId: () => ctx.nextIdCounter++,
      emitAudio: (kind: AudioEventKind, x: number, y: number, z: number, intensity = 1) => {
        if (ctx.audioQueue.length > 64) ctx.audioQueue.shift();
        ctx.audioQueue.push({ kind, x, y, z, intensity });
      },
      emitRadio: (cue: RadioCueKind, faction: Faction) => emitRadioEvent(ctx, cue, faction),
      pushFeed: (textDe, textEn, kind, x, z) => pushCombatFeed(ctx, textDe, textEn, kind, x, z),
      addProjectile: (x1, y1, z1, x2, y2, z2, kind, faction, ttl = 0.26) => {
        if (ctx.projectiles.length > 160) ctx.projectiles.shift();
        const p: ProjectileVisual = {
          id: ctx.nextId(),
          x1, y1, z1, x2, y2, z2,
          kind, ttl, maxTtl: ttl, faction,
        };
        ctx.projectiles.push(p);
      },
      addSmoke: (x, y, z, radius, ttl = 18) => {
        if (ctx.smokes.length > 24) ctx.smokes.shift();
        const sm = { id: ctx.nextId(), x, y, z, radius, ttl, maxTtl: ttl };
        ctx.smokes.push(sm);
        return sm;
      },
      addExplosion: (x, y, z, radius, kind, ttl = 0.7) => {
        if (ctx.explosions.length > 40) ctx.explosions.shift();
        const ex: ExplosionEvent = { id: ctx.nextId(), x, y, z, radius, kind, ttl, maxTtl: ttl };
        ctx.explosions.push(ex);
        return ex;
      },
      addImpact: (x, y, z, kind, ttl) => addImpactEvent(ctx, x, y, z, kind, ttl),
      getSoldierById: (id) => this.soldierById.get(id),
      getSquadById: (id) => this.squadById.get(id),
      getVehicleById: (id) => this.vehicleById.get(id),
      getBuildingById: (id) => this.getBuildingByIdIndexed(id),
      getFactionBuildings: (faction, kind, completeOnly = false) =>
        ctx.buildings.filter(
          (b) =>
            b.alive &&
            b.faction === faction &&
            (kind === undefined || b.kind === kind) &&
            (!completeOnly || b.complete)
        ),
      createUnitAt: (faction, unitKind, x, z) => this.spawnUnitInternal(faction, unitKind, x, z),
      createSoldierForSquad: (squad, role, x, z, idx) => this.createSoldierInternal(squad, role, x, z, idx),
      releaseSoldierResources: (soldier) => {
        if (soldier.coverSlotId !== null) {
          ctx.world.releaseCoverSlot(soldier.coverSlotId, soldier.id);
          soldier.coverSlotId = null;
        }
        if (soldier.inBuildingId !== null) {
          ctx.world.releaseBuildingSlot(soldier.inBuildingId, soldier.id);
          soldier.inBuildingId = null;
          soldier.buildingSlotId = null;
          soldier.floorIndex = 0;
          soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);
        }
      },
      updateRosterEntry: (soldier, status) => {
        ctx.roster.set(soldier.id, {
          name: soldier.name,
          faction: soldier.faction,
          role: soldier.role,
          rank: soldier.rank,
          kills: soldier.kills,
          rescues: soldier.rescues,
          status,
        });
      },
      logCommander: (faction, messageDe, messageEn) => {
        if (ctx.commanderLog.length > 120) ctx.commanderLog.shift();
        ctx.commanderLog.push({
          timeSec: Math.round(ctx.timeSec),
          faction,
          messageDe,
          messageEn,
        });
      },
      clampToMap: (x, z, margin = 6) => ({
        x: clamp(x, margin, ctx.world.mapSize - margin),
        z: clamp(z, margin, ctx.world.mapSize - margin),
      }),
      findSafeSpawnPos: (x, z, isVehicle = false) => this.findSafePos(x, z, isVehicle),
    };

    this.ctx = ctx;
    this.accumulator = 0;
    this.pendingCommands = [];
    this.lastTickMs = 0;
    this.avgTickMs = 0;
    this.raycastsLastTick = 0;

    this.setupBattlefield();
    flushWorldDynamicStructures(this.ctx.world);
    if (isTutorial) {
      this.ctx.economy.WEST.supply = 1200;
      this.ctx.paused = false;
    } else if (isBeginnerSkirmish) {
      this.ctx.economy[safeConfig.playerFaction].supply = 1100;
      this.ctx.paused = true;
    }
    refreshResearchAndConnectivity(this.ctx);
    this.sampleTimeline();
  }

  private findSafePos(x: number, z: number, _isVehicle = false): Vec2 {
    const base = this.ctx.clampToMap(x, z, 10);
    if (!this.ctx.world.getBuildingAt(base.x, base.z, 5)) return base;
    for (let r = 8; r <= 32; r += 6) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const p = this.ctx.clampToMap(base.x + Math.cos(a) * r, base.z + Math.sin(a) * r, 10);
        if (!this.ctx.world.getBuildingAt(p.x, p.z, 5)) return p;
      }
    }
    return base;
  }

  private createSoldierInternal(
    squad: SquadState,
    role: SoldierRole,
    x: number,
    z: number,
    _idx: number
  ): SoldierState {
    const spec = UNIT_SPECS[squad.kind];
    const p = this.ctx.clampToMap(x, z, 4);
    const id = this.ctx.nextId();
    const maxAmmo = role === 'MG' ? 120 : role === 'AT' ? 8 : role === 'MARKSMAN' ? 30 : Math.max(30, spec.ammo);
    const soldier: SoldierState = {
      id,
      squadId: squad.id,
      faction: squad.faction,
      role,
      name: pickSoldierName(this.ctx, squad.faction),
      rank: 0,
      xp: 0,
      x: p.x,
      y: this.ctx.world.getHeightAt(p.x, p.z),
      z: p.z,
      facing: squad.faction === 'WEST' ? Math.PI * 0.5 : -Math.PI * 0.5,
      vx: 0,
      vz: 0,
      speed: 0,
      turnVel: 0,
      deathTimer: 0,
      hp: spec.hp,
      maxHp: spec.hp,
      alive: true,
      downed: false,
      bleedTimer: 0,
      downCount: 0,
      suppression: 0,
      morale: 92,
      ammo: maxAmmo,
      maxAmmo,
      jammed: false,
      jamClearTimer: 0,
      fireCooldown: this.ctx.rng.range(0, 0.4),
      grenades: role === 'MEDIC' || role === 'STRETCHER' ? 0 : 2,
      smokeGrenades: role === 'MEDIC' || role === 'STRETCHER' ? 2 : 1,
      fpvCharges: role === 'FPV_OP' ? 4 : 0,
      posture: 'STAND',
      traits: {
        aggression: this.ctx.rng.range(0.3, 0.95),
        discipline: this.ctx.rng.range(0.35, 0.95),
        patience: this.ctx.rng.range(0.3, 0.95),
        reactionMs: Math.round(this.ctx.rng.range(190, 480)),
      },
      inTrenchId: this.ctx.world.getTrenchAt(p.x, p.z)?.id ?? null,
      inBuildingId: null,
      floorIndex: 0,
      buildingSlotId: null,
      coverSlotId: null,
      coverHoldUntil: 0,
      rescueState: 'NONE',
      rescueTargetId: null,
      rescuePartnerId: null,
      beingRescuedById: null,
      ropeAnchor: null,
      targetPos: null,
      path: [],
      kills: 0,
      rescues: 0,
      inContact: false,
      lastHitTime: -10,
    };
    this.ctx.soldiers.push(soldier);
    this.soldierById.set(soldier.id, soldier);
    this.ctx.updateRosterEntry(soldier, 'ACTIVE');
    return soldier;
  }

  private spawnUnitInternal(
    faction: Faction,
    unitKind: UnitKind,
    x: number,
    z: number
  ): { squad?: SquadState; vehicle?: VehicleState } {
    const spec = UNIT_SPECS[unitKind];
    const safe = this.findSafePos(x, z, spec.isVehicle);

    if (spec.isVehicle) {
      const id = this.ctx.nextId();
      const vehKind = unitKind as VehicleState['kind'];
      const facing = faction === 'WEST' ? Math.PI * 0.5 : -Math.PI * 0.5;
      const v: VehicleState = {
        id,
        faction,
        kind: vehKind,
        label: vehKind.replace('_', ' '),
        x: safe.x,
        y: this.ctx.world.getHeightAt(safe.x, safe.z),
        z: safe.z,
        facing,
        turretFacing: facing,
        speed: 0,
        hp: spec.hp,
        maxHp: spec.hp,
        alive: true,
        tracked: false,
        trackRepairTimer: 0,
        ammo: spec.ammo,
        maxAmmo: spec.ammo,
        cargoCrates: vehKind === 'SUPPLY_LORRY' || vehKind === 'AMMO_TRUCK' ? 6 : 0,
        maxCargoCrates: vehKind === 'SUPPLY_LORRY' || vehKind === 'AMMO_TRUCK' ? 6 : 0,
        autoRearm: true,
        smokeCharges: 2,
        smokeCooldown: 0,
        fireCooldown: 0,
        mgCooldown: 0,
        suppression: 0,
        selected: false,
        order: vehKind === 'SUPPLY_LORRY' ? 'SUPPLY_ROUTE' : 'IDLE',
        targetPos: null,
        path: [],
        assignedBaseId: null,
        supplyPhase: 'TO_BASE',
        digTargetId: null,
        respawnTimer: 0,
        kills: 0,
        inTrenchId: null,
      };
      this.ctx.vehicles.push(v);
      this.vehicleById.set(v.id, v);
      return { vehicle: v };
    }

    const infKind = unitKind as SquadState['kind'];
    const sqId = this.ctx.nextId();
    const squad: SquadState = {
      id: sqId,
      faction,
      kind: infKind,
      label: `${infKind.replace('_TEAM', '').replace('_SQUAD', '').replace('_', ' ')} ${sqId}`,
      soldierIds: [],
      order: 'IDLE',
      orderTarget: null,
      garrisonBuildingId: null,
      garrisonFloor: 0,
      trenchTargetId: null,
      drill: 'AUTO',
      activeDrill: 'DEFAULT',
      drillStage: 'HOLDING',
      stance: 'AUTO',
      selected: false,
      fireTeamA: [],
      fireTeamB: [],
      boundPhase: 0,
      boundTimer: 0,
      smokeCooldown: 0,
      grenadeCooldown: 0,
      avgSuppression: 0,
      morale: 92,
      inContact: false,
      topUpTimer: 10,
      center: { x: safe.x, z: safe.z },
      aliveCount: spec.squadSize,
      downedCount: 0,
    };
    this.ctx.squads.push(squad);
    this.squadById.set(squad.id, squad);

    for (let i = 0; i < spec.squadSize; i++) {
      const a = (i / Math.max(1, spec.squadSize)) * Math.PI * 2;
      const r = i === 0 ? 0 : 1.8 + (i % 2) * 1.4;
      const role = roleForSquadIndex(unitKind, i);
      const s = this.createSoldierInternal(squad, role, safe.x + Math.cos(a) * r, safe.z + Math.sin(a) * r, i);
      squad.soldierIds.push(s.id);
    }
    return { squad };
  }

  private createBaseBuilding(faction: Faction, kind: BuildingKind, x: number, z: number, complete = true): BuildingState {
    const spec = BUILDING_SPECS[kind];
    const safe = this.findSafePos(x, z, true);
    const b: BuildingState = {
      id: this.ctx.nextId(),
      faction,
      kind,
      x: safe.x,
      y: this.ctx.world.getHeightAt(safe.x, safe.z),
      z: safe.z,
      radius: spec.radius,
      hp: spec.hp,
      maxHp: spec.hp,
      progress: complete ? 1 : 0.1,
      complete,
      alive: true,
      connectedToDepot: true,
      ammoCrates: kind === 'HQ' ? 12 : kind === 'FOB' ? 6 : 0,
      maxAmmoCrates: kind === 'HQ' ? 24 : kind === 'FOB' ? 12 : 0,
      productionQueue: [],
      cramCooldown: 0,
      healTimer: 0,
    };
    this.ctx.buildings.push(b);
    this.buildingById.set(b.id, b);
    return b;
  }

  private trimTrainingSquad(squad: SquadState, keepCount: number): void {
    // Keep trailing pure RIFLE soldiers so training targets stay gentle (no AT/MG spikes).
    const keepIds = squad.soldierIds.slice(-keepCount);
    const keepSet = new Set(keepIds);
    const removedIds = new Set(squad.soldierIds.filter((id) => !keepSet.has(id)));
    for (const s of this.ctx.soldiers) {
      if (removedIds.has(s.id)) {
        this.ctx.releaseSoldierResources(s);
        this.ctx.roster.delete(s.id);
        this.soldierById.delete(s.id);
      } else if (keepSet.has(s.id)) {
        s.hp = 65;
        s.maxHp = 65;
        s.grenades = 0;
      }
    }
    this.ctx.soldiers = this.ctx.soldiers.filter((s) => !removedIds.has(s.id));
    squad.soldierIds = keepIds;
    squad.aliveCount = keepIds.length;
    squad.downedCount = 0;
    squad.order = 'IDLE';
    squad.orderTarget = null;
    squad.drill = 'DEFAULT';
    squad.activeDrill = 'DEFAULT';
    squad.drillStage = 'HOLDING';
  }

  private setupBattlefield(): void {
    const mapSize = this.ctx.world.mapSize;
    const mid = mapSize * 0.5;
    const depots = this.ctx.world.getDepots();

    // 3 Conquest Flags along Ostkamm Ridge
    const flagSpecs: { id: string; name: string; x: number; z: number }[] = [
      { id: 'A', name: 'Nordhang', x: mid - 44, z: mid - 66 },
      { id: 'B', name: 'Ostkamm', x: mid, z: mid },
      { id: 'C', name: 'Südweg', x: mid + 44, z: mid + 66 },
    ];
    for (const fs of flagSpecs) {
      const safe = this.findSafePos(fs.x, fs.z, false);
      this.ctx.flags.push({
        id: fs.id,
        name: fs.name,
        x: safe.x,
        y: this.ctx.world.getHeightAt(safe.x, safe.z),
        z: safe.z,
        radius: 16,
        owner: null,
        captureProgress: 0,
        capturingFaction: null,
      });
    }

    // Bases anchored relative to West / East depots (~50m convoy haul along road)
    const westAnchorX = clamp(depots.WEST.x + 50, 56, 98);
    const westAnchorZ = clamp(depots.WEST.z, 96, mapSize - 96);
    const eastAnchorX = clamp(depots.EAST.x - 50, mapSize - 98, mapSize - 56);
    const eastAnchorZ = clamp(depots.EAST.z, 96, mapSize - 96);

    const buildStarterDefenses = (faction: Faction, dir: number): number => {
      const tx = mid - dir * 48;
      this.ctx.world.planAndCarveTrench(
        faction,
        [
          { x: tx, z: mid - 26 },
          { x: tx + dir * 4, z: mid - 6 },
          { x: tx, z: mid + 20 },
        ],
        'ZIGZAG',
        'FIRE',
        dir,
        0,
        true
      );
      this.ctx.world.planAndCarveTrench(
        faction,
        [
          { x: tx - dir * 24, z: mid },
          { x: tx, z: mid },
        ],
        'STRAIGHT',
        'COMMS',
        dir,
        0,
        true
      );
      this.ctx.world.placeFortification(faction, 'MG_NEST', tx + dir * 3, mid - 12, dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5, true);
      this.ctx.world.placeFortification(faction, 'ANTI_FPV_NET', tx + dir * 1, mid + 2, 0, true);
      this.ctx.world.placeFortification(faction, 'BARBED_WIRE', tx + dir * 10, mid - 16, Math.PI * 0.5, true);
      this.ctx.world.placeFortification(faction, 'BARBED_WIRE', tx + dir * 10, mid + 14, Math.PI * 0.5, true);
      return tx;
    };

    if (this.ctx.config.mode === 'TUTORIAL') {
      // Full player base + logistics + starter ridge defenses on WEST
      this.createBaseBuilding('WEST', 'HQ', westAnchorX, westAnchorZ, true);
      this.createBaseBuilding('WEST', 'BARRACKS', westAnchorX + 16, westAnchorZ - 18, true);
      this.createBaseBuilding('WEST', 'FACTORY', westAnchorX - 2, westAnchorZ + 24, true);
      this.createBaseBuilding('WEST', 'RESEARCH', westAnchorX + 18, westAnchorZ + 18, true);
      this.createBaseBuilding('WEST', 'MEDIC_TENT', westAnchorX + 14, westAnchorZ - 4, true);

      this.spawnUnitInternal('WEST', 'SUPPLY_LORRY', depots.WEST.x + 8, depots.WEST.z + 2);
      this.spawnUnitInternal('WEST', 'AMMO_TRUCK', westAnchorX + 18, westAnchorZ + 4);
      this.spawnUnitInternal('WEST', 'DIGGER', westAnchorX + 26, westAnchorZ - 10);
      buildStarterDefenses('WEST', 1);

      const tutRifle = this.spawnUnitInternal('WEST', 'RIFLE_SQUAD', 148, 184).squad;
      if (tutRifle) {
        tutRifle.drill = 'AUTO';
        tutRifle.drillStage = 'HOLDING';
      }
      this.spawnUnitInternal('WEST', 'RECON_TEAM', 142, 160);
      this.spawnUnitInternal('WEST', 'ENGINEER_TEAM', 138, 198);
      this.spawnUnitInternal('WEST', 'MEDEVAC_TEAM', westAnchorX + 24, westAnchorZ - 4);
      const tutBradley = this.spawnUnitInternal('WEST', 'BRADLEY', 132, 210).vehicle;
      if (tutBradley) {
        tutBradley.order = 'IDLE';
        tutBradley.targetPos = null;
        tutBradley.path = [];
      }

      // Gentle passive EAST training force ONLY (no Factory, Research, Supply Lorry, armor, or FPV drones)
      const eastHq = this.createBaseBuilding('EAST', 'HQ', eastAnchorX, eastAnchorZ, true);
      // Keep training-range HQ C-RAM offline so practice FPV strikes are not shot down mid-lesson.
      eastHq.cramCooldown = 99999;
      this.createBaseBuilding('EAST', 'BARRACKS', eastAnchorX - 16, eastAnchorZ - 18, true);

      const eastGuard = this.spawnUnitInternal('EAST', 'RIFLE_SQUAD', 236, 196).squad;
      if (eastGuard) this.trimTrainingSquad(eastGuard, 4);
      const eastRidge = this.spawnUnitInternal('EAST', 'RIFLE_SQUAD', 254, 182).squad;
      if (eastRidge) this.trimTrainingSquad(eastRidge, 2);

      this.ctx.logCommander(
        'WEST',
        'Bootcamp aktiv. Folge den geführten Schritten oben links.',
        'Bootcamp active. Follow the guided steps at top-left.'
      );
      this.ctx.logCommander(
        'EAST',
        'Übungsgelände: Passive Zieltruppen auf dem Ostkamm.',
        'Training range: Passive target squads on the Ostkamm ridge.'
      );
      return;
    }

    const setupSide = (faction: Faction, ax: number, az: number, dir: number) => {
      const isBeginnerSkirmish = this.ctx.config.mode === 'SKIRMISH' && this.ctx.config.difficulty === 'BEGINNER';
      const isBeginnerPlayer = isBeginnerSkirmish && faction === this.ctx.config.playerFaction;
      const isBeginnerAI = isBeginnerSkirmish && faction !== this.ctx.config.playerFaction;

      this.createBaseBuilding(faction, 'HQ', ax, az, true);
      this.createBaseBuilding(faction, 'BARRACKS', ax + dir * 16, az - 18, true);
      this.createBaseBuilding(faction, 'FACTORY', ax - dir * 2, az + 24, true);
      this.createBaseBuilding(faction, 'RESEARCH', ax + dir * 18, az + 18, true);
      this.createBaseBuilding(faction, 'MEDIC_TENT', ax + dir * 14, az - 4, true);

      // Logistics vehicles
      const depot = depots[faction];
      this.spawnUnitInternal(faction, 'SUPPLY_LORRY', depot.x + dir * 8, depot.z + 2);
      this.spawnUnitInternal(faction, 'AMMO_TRUCK', ax + dir * 18, az + 4);
      this.spawnUnitInternal(faction, 'DIGGER', ax + dir * 26, az - 10);

      // Forward pre-carved starter trenches near the ridge so frame 1 looks alive!
      const tx = buildStarterDefenses(faction, dir);

      // Starting combat force
      const rSq = this.spawnUnitInternal(faction, 'RIFLE_SQUAD', tx - dir * 1.5, mid - 8).squad;
      if (rSq) {
        rSq.drill = 'AUTO';
        rSq.drillStage = 'HOLDING';
      }
      const mgSq = this.spawnUnitInternal(faction, 'MG_TEAM', tx + dir * 0.5, mid - 14).squad;
      if (mgSq) {
        mgSq.drill = 'AUTO';
        mgSq.drillStage = 'HOLDING';
      }
      const atSq = this.spawnUnitInternal(
        faction,
        'AT_TEAM',
        isBeginnerPlayer ? tx - dir * 1.5 : tx - dir * 4,
        isBeginnerPlayer ? mid + 12 : mid + 14
      ).squad;
      if (atSq) {
        atSq.drill = 'AUTO';
        atSq.drillStage = 'HOLDING';
      }
      this.spawnUnitInternal(faction, 'RECON_TEAM', tx - dir * 8, mid - 34);
      this.spawnUnitInternal(faction, 'ENGINEER_TEAM', tx - dir * 12, mid + 4);
      this.spawnUnitInternal(faction, 'MEDEVAC_TEAM', ax + dir * 24, az - 4);
      const ifv = this.spawnUnitInternal(faction, faction === 'WEST' ? 'BRADLEY' : 'BMP3', tx - dir * 16, mid + 22).vehicle;
      if (ifv) {
        if (isBeginnerAI) {
          // Hold defensive position during the 75s BEGINNER opening grace period.
          ifv.order = 'IDLE';
          ifv.targetPos = null;
          ifv.path = [];
        } else {
          ifv.order = 'ATTACK_MOVE';
          ifv.targetPos = { x: mid - dir * 24, z: mid + 10 };
          ifv.path = this.ctx.world.findPath(ifv.x, ifv.z, ifv.targetPos.x, ifv.targetPos.z, true, false);
        }
      }
    };

    setupSide('WEST', westAnchorX, westAnchorZ, 1);
    setupSide('EAST', eastAnchorX, eastAnchorZ, -1);

    this.ctx.logCommander(
      'WEST',
      'Gefechtsstand einsatzbereit. Sichern Sie den Ostkamm.',
      'Command Post operational. Secure the Ostkamm ridge.'
    );
    this.ctx.logCommander(
      'EAST',
      `${this.ctx.config.personality}-Kommandant aktiv. Aufklärung eingeleitet.`,
      `${this.ctx.config.personality} commander active. Reconnaissance initiated.`
    );
  }

  public enqueueCommand(cmd: SimCommand, _playerId = 0, faction?: Faction): void {
    this.pendingCommands.push({ cmd, faction: faction ?? this.ctx.config.playerFaction });
  }

  private processCommand(cmd: SimCommand, faction: Faction): void {
    switch (cmd.type) {
      case 'TOGGLE_PAUSE':
        this.ctx.paused = cmd.paused !== undefined ? cmd.paused : !this.ctx.paused;
        break;
      case 'SET_GAME_SPEED':
        this.ctx.gameSpeed = clamp(cmd.speed, 0.25, 3.0);
        break;
      case 'MOVE':
      case 'ATTACK_MOVE': {
        const orderType = cmd.type === 'MOVE' ? 'MOVE' : 'ATTACK_MOVE';
        const goal = this.ctx.clampToMap(cmd.x, cmd.z, 6);
        for (const sid of cmd.squadIds) {
          const sq = this.ctx.getSquadById(sid);
          if (!sq || sq.faction !== faction) continue;
          if (sq.garrisonBuildingId !== null) {
            for (const solId of sq.soldierIds) {
              const s = this.ctx.getSoldierById(solId);
              if (s && s.inBuildingId !== null) {
                this.ctx.world.releaseBuildingSlot(s.inBuildingId, s.id);
                s.inBuildingId = null;
                s.buildingSlotId = null;
                s.floorIndex = 0;
                s.y = this.ctx.world.getHeightAt(s.x, s.z);
              }
            }
            sq.garrisonBuildingId = null;
          }
          sq.order = orderType;
          sq.orderTarget = goal;
          sq.drillStage = 'MOVING';
          for (const solId of sq.soldierIds) {
            const s = this.ctx.getSoldierById(solId);
            if (!s || !s.alive || s.downed || s.rescueState !== 'NONE') continue;
            s.path = this.ctx.world.findPath(s.x, s.z, goal.x, goal.z, false, false);
            if (s.path.length === 0) s.path = [goal];
            s.targetPos = goal;
          }
        }
        for (const vid of cmd.vehicleIds) {
          const v = this.ctx.getVehicleById(vid);
          if (!v || !v.alive || v.faction !== faction) continue;
          v.order = orderType;
          v.targetPos = goal;
          v.path = this.ctx.world.findPath(v.x, v.z, goal.x, goal.z, true, false);
        }
        this.ctx.emitAudio('ORDER_ACK', goal.x, this.ctx.world.getHeightAt(goal.x, goal.z), goal.z, 0.7);
        if (cmd.squadIds.length > 0 || cmd.vehicleIds.length > 0) {
          this.ctx.emitRadio(cmd.type === 'ATTACK_MOVE' ? 'ATTACK' : 'MOVE', faction);
        }
        break;
      }
      case 'SET_DRILL':
        for (const sid of cmd.squadIds) {
          const sq = this.ctx.getSquadById(sid);
          if (sq && sq.faction === faction) {
            sq.drill = cmd.drill;
            if (cmd.drill !== 'AUTO') sq.activeDrill = cmd.drill;
          }
        }
        break;
      case 'SET_STANCE':
        for (const sid of cmd.squadIds) {
          const sq = this.ctx.getSquadById(sid);
          if (sq && sq.faction === faction) sq.stance = cmd.stance;
        }
        break;
      case 'GARRISON': {
        const wb = this.ctx.world.getBuildingById(cmd.buildingId);
        if (!wb || wb.collapsed) break;
        let garrisonedAny = false;
        for (const sid of cmd.squadIds) {
          const sq = this.ctx.getSquadById(sid);
          if (!sq || sq.faction !== faction) continue;
          sq.order = 'GARRISON';
          sq.garrisonBuildingId = wb.id;
          sq.garrisonFloor = cmd.floor ?? 0;
          sq.orderTarget = { x: wb.x, z: wb.z };
          garrisonedAny = true;
        }
        if (garrisonedAny) {
          this.ctx.emitRadio('GARRISON', faction);
        }
        break;
      }
      case 'EXIT_GARRISON':
        for (const sid of cmd.squadIds) {
          const sq = this.ctx.getSquadById(sid);
          if (!sq || sq.faction !== faction || sq.garrisonBuildingId === null) continue;
          for (const solId of sq.soldierIds) {
            const s = this.ctx.getSoldierById(solId);
            if (s && s.inBuildingId !== null) {
              this.ctx.world.releaseBuildingSlot(s.inBuildingId, s.id);
              s.inBuildingId = null;
              s.buildingSlotId = null;
              s.floorIndex = 0;
              s.y = this.ctx.world.getHeightAt(s.x, s.z);
            }
          }
          sq.garrisonBuildingId = null;
          sq.order = 'IDLE';
        }
        break;
      case 'FORTIFY_BUILDING': {
        const eco = this.ctx.economy[cmd.faction];
        if (eco.supply >= FORTIFY_BUILDING_COST && this.ctx.world.fortifyBuilding(cmd.buildingId, cmd.faction)) {
          eco.supply -= FORTIFY_BUILDING_COST;
        }
        break;
      }
      case 'CALL_SMOKE':
        for (const sid of cmd.squadIds) {
          const sq = this.ctx.getSquadById(sid);
          if (!sq || sq.faction !== faction) continue;
          for (const solId of sq.soldierIds) {
            const s = this.ctx.getSoldierById(solId);
            if (s && s.alive && !s.downed && s.smokeGrenades > 0) {
              if (throwSmokeGrenade(this.ctx, s, cmd.x, cmd.z)) break;
            }
          }
        }
        break;
      case 'DIG_TRENCH': {
        if (cmd.points.length < 2) break;
        const cost = 18;
        const eco = this.ctx.economy[cmd.faction];
        if (eco.supply >= cost || cmd.instant) {
          this.ctx.world.planAndCarveTrench(
            cmd.faction,
            cmd.points,
            cmd.shape,
            cmd.trenchType,
            cmd.facingX,
            cmd.facingZ,
            cmd.instant
          );
          if (!cmd.instant) eco.supply -= cost;
          this.ctx.emitRadio('TRENCH', cmd.faction);
        }
        break;
      }
      case 'PLACE_FORTIFICATION': {
        const spec = FORTIFICATION_SPECS[cmd.kind];
        const eco = this.ctx.economy[cmd.faction];
        if (eco.supply >= spec.cost || cmd.instant) {
          this.ctx.world.placeFortification(cmd.faction, cmd.kind, cmd.x, cmd.z, cmd.rotation, cmd.instant);
          if (!cmd.instant) eco.supply -= spec.cost;
        }
        break;
      }
      case 'BUILD_STRUCTURE': {
        const spec = BUILDING_SPECS[cmd.kind];
        const eco = this.ctx.economy[cmd.faction];
        if (eco.supply >= spec.cost || cmd.instant) {
          this.createBaseBuilding(cmd.faction, cmd.kind, cmd.x, cmd.z, !!cmd.instant);
          if (!cmd.instant) eco.supply -= spec.cost;
          refreshResearchAndConnectivity(this.ctx);
        }
        break;
      }
      case 'PRODUCE_UNIT': {
        const spec = UNIT_SPECS[cmd.unitKind];
        const eco = this.ctx.economy[cmd.faction];
        const b = this.ctx.getBuildingById(cmd.buildingId);
        if (!b || !b.alive || !b.complete || b.faction !== cmd.faction) break;
        if (spec.requiresResearch && !eco.hasResearch) break;
        if (spec.factionOnly && spec.factionOnly !== cmd.faction) break;
        if (eco.supply < spec.supplyCost || eco.manpower < spec.manpowerCost || eco.armyUsed + spec.armyCost > eco.armyCap) {
          break;
        }
        eco.supply -= spec.supplyCost;
        eco.manpower -= spec.manpowerCost;
        b.productionQueue.push({
          id: this.ctx.nextId(),
          unitKind: cmd.unitKind,
          progress: 0,
          duration: spec.trainTimeSec,
          cost: spec.supplyCost,
        });
        break;
      }
      case 'LAUNCH_FPV':
        launchFpvDrone(this.ctx, cmd.faction, cmd.squadId, cmd.manual, cmd.targetX, cmd.targetZ);
        break;
      case 'PILOT_FPV_INPUT':
        setFpvPilotInput(this.ctx, cmd.droneId, cmd.throttle, cmd.yawInput, cmd.pitchInput, cmd.dive);
        break;
      case 'EXIT_FPV': {
        if (this.ctx.activeFpvDroneId !== null) {
          const d = this.ctx.drones.find((dr) => dr.id === this.ctx.activeFpvDroneId);
          if (d) d.playerControlled = false;
          this.ctx.activeFpvDroneId = null;
        }
        break;
      }
      case 'SANDBOX_SPAWN':
        this.spawnUnitInternal(cmd.faction, cmd.unitKind, cmd.x, cmd.z);
        break;
      case 'SANDBOX_GIVE_SUPPLY':
        this.ctx.economy[cmd.faction].supply += cmd.amount;
        break;
      case 'SANDBOX_HEAL_ALL':
        for (const s of this.ctx.soldiers) {
          if (!s.alive) continue;
          s.downed = false;
          s.hp = s.maxHp;
          s.bleedTimer = 0;
          s.suppression = 0;
          s.morale = 100;
          s.jammed = false;
          s.beingRescuedById = null;
          s.rescueState = 'NONE';
          s.rescueTargetId = null;
          s.rescuePartnerId = null;
          s.ropeAnchor = null;
          if (s.posture === 'DOWNED' || s.posture === 'CARRIED' || s.posture === 'DRAGGED') s.posture = 'STAND';
        }
        for (const v of this.ctx.vehicles) {
          if (!v.alive) continue;
          v.hp = v.maxHp;
          v.tracked = false;
          v.ammo = v.maxAmmo;
          v.smokeCharges = 2;
        }
        break;
      case 'CALL_ARTILLERY': {
        const isFreeMode = this.ctx.config.mode === 'SANDBOX' || this.ctx.config.mode === 'TUTORIAL';
        if (this.ctx.artilleryCooldown[cmd.faction] > 0) break;
        if (!isFreeMode && this.ctx.economy[cmd.faction].supply < ARTILLERY_COST) break;
        if (!isFreeMode) this.ctx.economy[cmd.faction].supply -= ARTILLERY_COST;
        this.ctx.artilleryCooldown[cmd.faction] = isFreeMode ? 10 : ARTILLERY_COOLDOWN_SEC;

        const goal = this.ctx.clampToMap(cmd.x, cmd.z, 6);
        const gy = this.ctx.world.getHeightAt(goal.x, goal.z);
        this.ctx.addSmoke(goal.x, gy, goal.z, 7, 6);
        this.ctx.emitAudio('SMOKE_POP', goal.x, gy, goal.z, 0.85);
        this.ctx.artilleryStrikes.push({
          id: this.ctx.nextId(),
          faction: cmd.faction,
          x: goal.x,
          z: goal.z,
          etaSec: 3.0,
          shellsRemaining: ARTILLERY_SHELLS,
          nextShellIn: 3.0,
          radius: ARTILLERY_RADIUS,
        });
        this.ctx.emitRadio('ARTILLERY', cmd.faction);
        this.ctx.pushFeed(
          'Artillerieschlag angefordert — Einschlag in 3 Sek.!',
          'Artillery strike inbound — impact in 3s!',
          'ARTILLERY',
          goal.x,
          goal.z
        );
        this.ctx.logCommander(
          cmd.faction,
          'Artillerieschlag angefordert.',
          'Artillery strike called.'
        );
        break;
      }
      case 'SANDBOX_ARTILLERY':
        applyExplosion(this.ctx, cmd.x, cmd.z, 13.5, 210, 'SHELL', null, null, null, true, 1.05);
        break;
    }
  }

  public step(frameDtSec: number): void {
    const safeDt = clamp(frameDtSec, 0, 0.25);
    const allowedWhilePaused = new Set([
      'TOGGLE_PAUSE',
      'SET_GAME_SPEED',
      'EXIT_FPV',
      'SET_DRILL',
      'SET_STANCE',
      'DIG_TRENCH',
      'PLACE_FORTIFICATION',
      'BUILD_STRUCTURE',
      'PRODUCE_UNIT',
      'SANDBOX_SPAWN',
      'SANDBOX_GIVE_SUPPLY',
      'SANDBOX_HEAL_ALL',
      'SANDBOX_ARTILLERY',
    ]);
    let processedPaused = false;
    for (let i = 0; i < this.pendingCommands.length; i++) {
      if (!this.ctx.paused) break;
      const entry = this.pendingCommands[i];
      if (!allowedWhilePaused.has(entry.cmd.type)) continue;
      this.pendingCommands.splice(i, 1);
      i--;
      this.processCommand(entry.cmd, entry.faction);
      processedPaused = true;
    }
    if (processedPaused) {
      flushWorldDynamicStructures(this.ctx.world);
    }

    if (this.ctx.paused) return;

    this.accumulator += safeDt * this.ctx.gameSpeed;
    let steps = 0;
    while (this.accumulator >= TICK_DT && steps < MAX_STEPS_PER_FRAME) {
      this.stepFixedTick();
      this.accumulator -= TICK_DT;
      steps++;
    }
    if (this.accumulator > TICK_DT * MAX_STEPS_PER_FRAME) {
      this.accumulator = 0;
    }
  }

  public stepFixedTick(): void {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.ctx.world.resetRaycastCount();

    while (this.pendingCommands.length > 0) {
      const entry = this.pendingCommands.shift()!;
      this.processCommand(entry.cmd, entry.faction);
    }

    this.ctx.tick += 1;
    this.ctx.timeSec += TICK_DT;

    // Step simulation subsystems
    this.ctx.world.decayDangerHeat(TICK_DT);
    stepAllSoldierAI(this.ctx, TICK_DT);
    stepMedicRescue(this.ctx, TICK_DT);
    stepDrones(this.ctx, TICK_DT);
    stepBallistics(this.ctx, TICK_DT);
    this.stepArtilleryStrikes(TICK_DT);
    this.stepDeadCorpses(TICK_DT);
    stepEconomy(this.ctx, TICK_DT);
    stepCommanderAI(this.ctx);

    // Flush coalesced dynamic cover/navgrid rebuilds at most once per simulation tick
    flushWorldDynamicStructures(this.ctx.world);

    // Periodic AAR timeline sample (every 10s)
    this.ctx.timelineSampleTimer -= TICK_DT;
    if (this.ctx.timelineSampleTimer <= 0) {
      this.ctx.timelineSampleTimer = 10;
      this.sampleTimeline();
    }

    // Update roster stats for surviving soldiers occasionally
    if (this.ctx.tick % 40 === 0) {
      for (const s of this.ctx.soldiers) {
        if (!s.alive) continue;
        const prev = this.ctx.roster.get(s.id);
        this.ctx.roster.set(s.id, {
          name: s.name,
          faction: s.faction,
          role: s.role,
          rank: s.rank,
          kills: s.kills,
          rescues: s.rescues,
          status: prev?.status === 'RESCUED' ? 'RESCUED' : 'ACTIVE',
        });
      }
    }

    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastTickMs = Math.max(0, t1 - t0);
    this.avgTickMs = this.avgTickMs === 0 ? this.lastTickMs : this.avgTickMs * 0.9 + this.lastTickMs * 0.1;
    this.raycastsLastTick = this.ctx.world.getRaycastCount();
  }

  private stepDeadCorpses(dt: number): void {
    for (let i = this.ctx.soldiers.length - 1; i >= 0; i--) {
      const s = this.ctx.soldiers[i];
      if (s.alive) continue;
      if (s.deathTimer > 0) {
        s.deathTimer = Math.max(0, s.deathTimer - dt);
        s.vx = 0;
        s.vz = 0;
        s.speed = 0;
        s.turnVel = 0;
        s.y = this.ctx.world.getHeightAt(s.x, s.z);
      }
      if (s.deathTimer <= 0) {
        const sq = this.ctx.getSquadById(s.squadId);
        if (sq) {
          const idx = sq.soldierIds.indexOf(s.id);
          if (idx !== -1) sq.soldierIds.splice(idx, 1);
        }
        this.soldierById.delete(s.id);
        this.ctx.soldiers.splice(i, 1);
      }
    }
  }

  private stepArtilleryStrikes(dt: number): void {
    this.ctx.artilleryCooldown.WEST = Math.max(0, this.ctx.artilleryCooldown.WEST - dt);
    this.ctx.artilleryCooldown.EAST = Math.max(0, this.ctx.artilleryCooldown.EAST - dt);

    for (let i = this.ctx.artilleryStrikes.length - 1; i >= 0; i--) {
      const strike = this.ctx.artilleryStrikes[i];
      const prevEta = strike.etaSec;
      strike.etaSec = Math.max(0, strike.etaSec - dt);
      if (prevEta > 1.5 && strike.etaSec <= 1.5) {
        const cy = this.ctx.world.getHeightAt(strike.x, strike.z);
        this.ctx.emitAudio('ARTILLERY_INCOMING', strike.x, cy, strike.z, 1.35);
      }

      strike.nextShellIn -= dt;
      if (strike.nextShellIn <= 0 && strike.shellsRemaining > 0) {
        const angle = this.ctx.rng.next() * Math.PI * 2;
        const isFirst = strike.shellsRemaining === ARTILLERY_SHELLS;
        const dist = (isFirst ? this.ctx.rng.range(0, 0.35) : Math.sqrt(this.ctx.rng.next())) * strike.radius;
        const sx = clamp(strike.x + Math.cos(angle) * dist, 6, this.ctx.world.mapSize - 6);
        const sz = clamp(strike.z + Math.sin(angle) * dist, 6, this.ctx.world.mapSize - 6);
        applyExplosion(
          this.ctx,
          sx,
          sz,
          10.5,
          ARTILLERY_DAMAGE,
          'SHELL',
          strike.faction,
          null,
          null,
          true,
          0.92
        );
        strike.shellsRemaining -= 1;
        strike.nextShellIn = 0.45;
      }

      if (strike.shellsRemaining <= 0) {
        this.ctx.artilleryStrikes.splice(i, 1);
      }
    }
  }

  private sampleTimeline(): void {
    let westAlive = 0;
    let eastAlive = 0;
    for (const s of this.ctx.soldiers) {
      if (!s.alive) continue;
      if (s.faction === 'WEST') westAlive++;
      else eastAlive++;
    }
    if (this.ctx.timeline.length > 240) this.ctx.timeline.shift();
    this.ctx.timeline.push({
      timeSec: Math.round(this.ctx.timeSec),
      westTickets: Math.round(this.ctx.economy.WEST.tickets),
      eastTickets: Math.round(this.ctx.economy.EAST.tickets),
      westAlive,
      eastAlive,
    });
  }

  public getSnapshot(): RenderSnapshot {
    let aliveSoldiers = 0;
    for (const s of this.ctx.soldiers) {
      if (s.alive) aliveSoldiers++;
    }

    return {
      tick: this.ctx.tick,
      timeSec: this.ctx.timeSec,
      paused: this.ctx.paused,
      gameSpeed: this.ctx.gameSpeed,
      mode: this.ctx.config.mode,
      difficulty: this.ctx.config.difficulty,
      personality: this.ctx.config.personality,
      playerFaction: this.ctx.config.playerFaction,
      winner: this.ctx.winner,
      activeFpvDroneId: this.ctx.activeFpvDroneId,
      artilleryCooldown: this.ctx.artilleryCooldown[this.ctx.config.playerFaction],
      artilleryStrikes: this.ctx.artilleryStrikes.map((a) => ({ ...a })),
      impacts: this.ctx.impacts.slice(),
      combatFeed: this.ctx.combatFeed.slice(),
      economy: {
        WEST: { ...this.ctx.economy.WEST },
        EAST: { ...this.ctx.economy.EAST },
      },
      flags: this.ctx.flags.map((f) => ({ ...f })),
      squads: this.ctx.squads.map((sq) => ({ ...sq, soldierIds: [...sq.soldierIds], fireTeamA: [...sq.fireTeamA], fireTeamB: [...sq.fireTeamB] })),
      soldiers: this.ctx.soldiers.filter((s) => s.alive || s.deathTimer > 0),
      vehicles: this.ctx.vehicles.filter((v) => v.alive),
      drones: this.ctx.drones.filter((d) => d.alive),
      buildings: this.ctx.buildings.filter((b) => b.alive),
      worldBuildings: this.ctx.world.getWorldBuildings(),
      trenches: this.ctx.world.getTrenches(),
      fortifications: this.ctx.world.getFortifications().filter((f) => f.alive),
      trees: this.ctx.world.getTrees(),
      craters: this.ctx.world.getCraters(),
      wrecks: this.ctx.world.getWrecks(),
      projectiles: this.ctx.projectiles,
      smokes: this.ctx.smokes,
      explosions: this.ctx.explosions,
      roadPolylines: this.ctx.world.getRoadPolylines(),
      depots: this.ctx.world.getDepots(),
      // Strictly read-only snapshot: call consumeDirtyChunks() explicitly to avoid dropping terrain updates.
      dirtyChunkIndices: [],
      stats: {
        lastTickMs: this.lastTickMs,
        avgTickMs: this.avgTickMs,
        aliveSoldiers,
        raycastsLastTick: this.raycastsLastTick,
      },
    };
  }

  public getActiveFpvDroneId(): number | null {
    return this.ctx.activeFpvDroneId;
  }

  public consumeDirtyChunks(): number[] {
    return this.ctx.world.consumeDirtyChunks();
  }

  public drainImpactDecals(): ImpactDecalEvent[] {
    return drainWorldImpactDecals(this.ctx.world);
  }

  public drainAudioEvents(): AudioEvent[] {
    if (this.ctx.audioQueue.length === 0) return [];
    const out = this.ctx.audioQueue;
    this.ctx.audioQueue = [];
    return out;
  }

  public drainRadioEvents(): RadioEvent[] {
    if (this.ctx.radioEvents.length === 0) return [];
    const out = this.ctx.radioEvents;
    this.ctx.radioEvents = [];
    return out;
  }

  public computeCoverOverlay(originX: number, originZ: number, size: number, resolution = 96): CoverLensData {
    const enemy = oppositeFaction(this.ctx.config.playerFaction);
    const observers: { x: number; y: number; z: number; range: number }[] = [];

    // Use visible/known enemy units (or all enemy observers in Sandbox mode)
    const playerUnits = [
      ...this.ctx.soldiers.filter((s) => s.alive && !s.downed && s.faction === this.ctx.config.playerFaction).map((s) => ({ x: s.x, z: s.z, r: 95 })),
      ...this.ctx.vehicles.filter((v) => v.alive && v.faction === this.ctx.config.playerFaction).map((v) => ({ x: v.x, z: v.z, r: 110 })),
      ...this.ctx.buildings.filter((b) => b.alive && b.faction === this.ctx.config.playerFaction).map((b) => ({ x: b.x, z: b.z, r: 110 })),
    ];

    const isKnown = (x: number, z: number): boolean => {
      if (this.ctx.config.mode === 'SANDBOX') return true;
      for (const u of playerUnits) {
        if (dist2D(u.x, u.z, x, z) <= u.r) return true;
      }
      return false;
    };

    for (const s of this.ctx.soldiers) {
      if (!s.alive || s.downed || s.faction !== enemy) continue;
      if (isKnown(s.x, s.z) && observers.length < 18) {
        observers.push({ x: s.x, y: s.y + 1.5, z: s.z, range: 92 });
      }
    }
    for (const v of this.ctx.vehicles) {
      if (!v.alive || v.faction !== enemy) continue;
      if (isKnown(v.x, v.z) && observers.length < 24) {
        observers.push({ x: v.x, y: v.y + 2.0, z: v.z, range: 110 });
      }
    }

    // Fallback when no enemies are inside sensor bubble yet so Cover Lens stays visually useful near start
    if (observers.length === 0) {
      for (const s of this.ctx.soldiers) {
        if (!s.alive || s.downed || s.faction !== enemy) continue;
        observers.push({ x: s.x, y: s.y + 1.5, z: s.z, range: 140 });
        if (observers.length >= 6) break;
      }
    }

    return this.ctx.world.computeCoverLens(originX, originZ, size, resolution, observers);
  }

  public serializeSave(label: string): SaveGamePayload {
    const heights = Array.from(this.ctx.world.getHeightsArray(), (v) => Math.round(v * 1000) / 1000);
    const baseHeights = Array.from(this.ctx.world.getBaseHeightsArray(), (v) => Math.round(v * 1000) / 1000);
    const surface = Array.from(this.ctx.world.getSurfaceArray());

    const simState = {
      entities: this.ctx.world.serializeEntities(),
      paused: this.ctx.paused,
      gameSpeed: this.ctx.gameSpeed,
      winner: this.ctx.winner,
      winReasonDe: this.ctx.winReasonDe,
      winReasonEn: this.ctx.winReasonEn,
      activeFpvDroneId: this.ctx.activeFpvDroneId,
      nextIdCounter: this.ctx.nextIdCounter,
      squads: this.ctx.squads,
      soldiers: this.ctx.soldiers,
      vehicles: this.ctx.vehicles,
      drones: this.ctx.drones,
      buildings: this.ctx.buildings,
      flags: this.ctx.flags,
      projectiles: this.ctx.projectiles,
      smokes: this.ctx.smokes,
      explosions: this.ctx.explosions,
      impacts: this.ctx.impacts,
      combatFeed: this.ctx.combatFeed,
      artilleryCooldown: this.ctx.artilleryCooldown,
      artilleryStrikes: this.ctx.artilleryStrikes,
      economy: this.ctx.economy,
      commanderLog: this.ctx.commanderLog,
      timeline: this.ctx.timeline,
      roster: Array.from(this.ctx.roster.entries()),
      pendingLorryRespawns: this.ctx.pendingLorryRespawns,
      aiNextThinkSec: this.ctx.aiNextThinkSec,
      aiLastLogMinute: this.ctx.aiLastLogMinute,
      supplyConnectivityTimer: this.ctx.supplyConnectivityTimer,
      timelineSampleTimer: this.ctx.timelineSampleTimer,
      ticketBleedTimer: this.ctx.ticketBleedTimer,
    };

    return {
      version: SAVE_VERSION,
      savedAtIso: new Date().toISOString(),
      label,
      config: { ...this.ctx.config },
      prngState: this.ctx.rng.getState(),
      tick: this.ctx.tick,
      timeSec: this.ctx.timeSec,
      heights,
      baseHeights,
      surface,
      simState,
    };
  }

  public loadSave(payload: SaveGamePayload): void {
    const world = createWorldEngine(payload.config.seed);
    world.loadRawArrays(payload.heights, payload.baseHeights, payload.surface);
    const st = payload.simState as Record<string, unknown>;
    if (st.entities !== undefined) {
      world.deserializeEntities(st.entities);
    }

    const rng = new SeededPRNG(payload.config.seed);
    rng.setState(payload.prngState);

    const ctx: SimContext = {
      world,
      rng,
      config: { ...payload.config },
      tick: payload.tick,
      timeSec: payload.timeSec,
      paused: Boolean(st.paused),
      gameSpeed: Number(st.gameSpeed) || 1,
      winner: (st.winner as Faction | null) ?? null,
      winReasonDe: String(st.winReasonDe ?? ''),
      winReasonEn: String(st.winReasonEn ?? ''),
      activeFpvDroneId: (st.activeFpvDroneId as number | null) ?? null,
      nextIdCounter: Number(st.nextIdCounter) || 1,
      squads: structuredClone(st.squads ?? []) as SquadState[],
      soldiers: (structuredClone(st.soldiers ?? []) as Partial<SoldierState>[]).map((s) => ({
        ...s,
        vx: Number.isFinite(s.vx) ? s.vx! : 0,
        vz: Number.isFinite(s.vz) ? s.vz! : 0,
        speed: Number.isFinite(s.speed) ? s.speed! : 0,
        turnVel: Number.isFinite(s.turnVel) ? s.turnVel! : 0,
        deathTimer: Number.isFinite(s.deathTimer) ? s.deathTimer! : 0,
      })) as SoldierState[],
      vehicles: structuredClone(st.vehicles ?? []) as VehicleState[],
      drones: structuredClone(st.drones ?? []) as SimContext['drones'],
      buildings: structuredClone(st.buildings ?? []) as BuildingState[],
      flags: structuredClone(st.flags ?? []) as FlagPoint[],
      projectiles: structuredClone(st.projectiles ?? []) as ProjectileVisual[],
      smokes: structuredClone(st.smokes ?? []) as SimContext['smokes'],
      explosions: structuredClone(st.explosions ?? []) as ExplosionEvent[],
      impacts: (structuredClone(st.impacts ?? []) as ImpactEvent[]).slice(-60),
      audioQueue: [],
      radioEvents: [],
      combatFeed: (structuredClone(st.combatFeed ?? []) as CombatFeedItem[]).slice(-12),
      artilleryCooldown: st.artilleryCooldown
        ? (structuredClone(st.artilleryCooldown) as { WEST: number; EAST: number })
        : { WEST: 0, EAST: 0 },
      artilleryStrikes: structuredClone(st.artilleryStrikes ?? []) as ArtilleryStrikeState[],
      economy: structuredClone(st.economy) as Record<Faction, FactionEconomyState>,
      commanderLog: structuredClone(st.commanderLog ?? []) as SimContext['commanderLog'],
      timeline: structuredClone(st.timeline ?? []) as SimContext['timeline'],
      roster: new Map<number, FallenEntry>((st.roster as [number, FallenEntry][]) ?? []),
      pendingLorryRespawns: structuredClone(st.pendingLorryRespawns ?? []) as SimContext['pendingLorryRespawns'],
      fpvInputs: new Map(),
      aiMemory: { WEST: new Map(), EAST: new Map() },
      aiNextThinkSec: Number(st.aiNextThinkSec) || 0,
      aiLastLogMinute: Number(st.aiLastLogMinute) || 0,
      supplyConnectivityTimer: Number(st.supplyConnectivityTimer) || 0,
      timelineSampleTimer: Number(st.timelineSampleTimer) || 10,
      ticketBleedTimer: Number(st.ticketBleedTimer) || 0,

      nextId: () => ctx.nextIdCounter++,
      emitAudio: (kind, x, y, z, intensity = 1) => {
        if (ctx.audioQueue.length > 64) ctx.audioQueue.shift();
        ctx.audioQueue.push({ kind, x, y, z, intensity });
      },
      emitRadio: (cue: RadioCueKind, faction: Faction) => emitRadioEvent(ctx, cue, faction),
      pushFeed: (textDe, textEn, kind, x, z) => pushCombatFeed(ctx, textDe, textEn, kind, x, z),
      addProjectile: (x1, y1, z1, x2, y2, z2, kind, faction, ttl = 0.26) => {
        if (ctx.projectiles.length > 160) ctx.projectiles.shift();
        ctx.projectiles.push({ id: ctx.nextId(), x1, y1, z1, x2, y2, z2, kind, ttl, maxTtl: ttl, faction });
      },
      addSmoke: (x, y, z, radius, ttl = 18) => {
        if (ctx.smokes.length > 24) ctx.smokes.shift();
        const sm = { id: ctx.nextId(), x, y, z, radius, ttl, maxTtl: ttl };
        ctx.smokes.push(sm);
        return sm;
      },
      addExplosion: (x, y, z, radius, kind, ttl = 0.7) => {
        if (ctx.explosions.length > 40) ctx.explosions.shift();
        const ex = { id: ctx.nextId(), x, y, z, radius, kind, ttl, maxTtl: ttl };
        ctx.explosions.push(ex);
        return ex;
      },
      addImpact: (x, y, z, kind, ttl) => addImpactEvent(ctx, x, y, z, kind, ttl),
      getSoldierById: (id) => this.soldierById.get(id),
      getSquadById: (id) => this.squadById.get(id),
      getVehicleById: (id) => this.vehicleById.get(id),
      getBuildingById: (id) => this.getBuildingByIdIndexed(id),
      getFactionBuildings: (faction, kind, completeOnly = false) =>
        ctx.buildings.filter(
          (b) =>
            b.alive &&
            b.faction === faction &&
            (kind === undefined || b.kind === kind) &&
            (!completeOnly || b.complete)
        ),
      createUnitAt: (faction, unitKind, x, z) => this.spawnUnitInternal(faction, unitKind, x, z),
      createSoldierForSquad: (squad, role, x, z, idx) => this.createSoldierInternal(squad, role, x, z, idx),
      releaseSoldierResources: (soldier) => {
        if (soldier.coverSlotId !== null) {
          ctx.world.releaseCoverSlot(soldier.coverSlotId, soldier.id);
          soldier.coverSlotId = null;
        }
        if (soldier.inBuildingId !== null) {
          ctx.world.releaseBuildingSlot(soldier.inBuildingId, soldier.id);
          soldier.inBuildingId = null;
          soldier.buildingSlotId = null;
          soldier.floorIndex = 0;
          soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);
        }
      },
      updateRosterEntry: (soldier, status) => {
        ctx.roster.set(soldier.id, {
          name: soldier.name,
          faction: soldier.faction,
          role: soldier.role,
          rank: soldier.rank,
          kills: soldier.kills,
          rescues: soldier.rescues,
          status,
        });
      },
      logCommander: (faction, messageDe, messageEn) => {
        if (ctx.commanderLog.length > 120) ctx.commanderLog.shift();
        ctx.commanderLog.push({ timeSec: Math.round(ctx.timeSec), faction, messageDe, messageEn });
      },
      clampToMap: (x, z, margin = 6) => ({
        x: clamp(x, margin, ctx.world.mapSize - margin),
        z: clamp(z, margin, ctx.world.mapSize - margin),
      }),
      findSafeSpawnPos: (x, z, isVehicle = false) => this.findSafePos(x, z, isVehicle),
    };

    this.ctx = ctx;
    this.rebuildEntityIndices();
    this.pendingCommands = [];
    this.accumulator = 0;
    world.markAllChunksDirty();
  }

  public getAAR(): AfterActionReport {
    return {
      winner: this.ctx.winner,
      reasonDe: this.ctx.winReasonDe || 'Gefecht läuft noch.',
      reasonEn: this.ctx.winReasonEn || 'Battle in progress.',
      durationSec: Math.round(this.ctx.timeSec),
      timeline: [...this.ctx.timeline],
      commanderLog: [...this.ctx.commanderLog],
      roster: Array.from(this.ctx.roster.values()),
      stats: {
        west: { ...this.ctx.economy.WEST },
        east: { ...this.ctx.economy.EAST },
      },
    };
  }

  public getWorldHeightAt(x: number, z: number): number {
    return this.ctx.world.getHeightAt(x, z);
  }

  public getTerrainArrays(): { heights: Float32Array; surface: Uint8Array } {
    return {
      heights: this.ctx.world.getHeightsArray(),
      surface: this.ctx.world.getSurfaceArray(),
    };
  }

  public getBuildingAt(
    x: number,
    z: number
  ): { id: number; name: string; floors: number; intactFloors: number; collapsed: boolean } | null {
    const b = this.ctx.world.getBuildingAt(x, z, 2);
    if (!b) return null;
    return {
      id: b.id,
      name: b.name,
      floors: b.floors,
      intactFloors: b.intactFloors,
      collapsed: b.collapsed,
    };
  }
}

export function createSimulation(config: MatchConfig): Simulation {
  return new Simulation(config);
}
