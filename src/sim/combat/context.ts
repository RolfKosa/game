import type { IWorldEngine } from '../world/api';
import type { SeededPRNG } from '../prng';
import type {
  ArtilleryStrikeState,
  AudioEvent,
  AudioEventKind,
  BuildingKind,
  BuildingState,
  CombatFeedItem,
  CommanderLogEntry,
  DroneState,
  ExplosionEvent,
  Faction,
  FactionEconomyState,
  FallenEntry,
  FlagPoint,
  ImpactEvent,
  MatchConfig,
  ProjectileVisual,
  RadioCueKind,
  RadioEvent,
  SmokeCloud,
  SoldierRole,
  SoldierState,
  SquadState,
  TimelineSample,
  UnitKind,
  VehicleState,
  Vec2,
} from '../types';

export interface FpvPilotControl {
  throttle: number;
  yawInput: number;
  pitchInput: number;
  dive: boolean;
}

export interface PendingLorryRespawn {
  faction: Faction;
  timer: number;
}

export interface SpottedEnemyRecord {
  x: number;
  y: number;
  z: number;
  kind: 'SOLDIER' | 'VEHICLE' | 'BUILDING';
  entityId: number;
  lastSeenSec: number;
}

export interface SimContext {
  world: IWorldEngine;
  rng: SeededPRNG;
  config: MatchConfig;
  tick: number;
  timeSec: number;
  paused: boolean;
  gameSpeed: number;
  winner: Faction | null;
  winReasonDe: string;
  winReasonEn: string;
  activeFpvDroneId: number | null;
  squads: SquadState[];
  soldiers: SoldierState[];
  vehicles: VehicleState[];
  drones: DroneState[];
  buildings: BuildingState[];
  flags: FlagPoint[];
  projectiles: ProjectileVisual[];
  smokes: SmokeCloud[];
  explosions: ExplosionEvent[];
  impacts: ImpactEvent[];
  audioQueue: AudioEvent[];
  radioEvents: RadioEvent[];
  combatFeed: CombatFeedItem[];
  artilleryCooldown: { WEST: number; EAST: number };
  artilleryStrikes: ArtilleryStrikeState[];
  economy: Record<Faction, FactionEconomyState>;
  commanderLog: CommanderLogEntry[];
  timeline: TimelineSample[];
  roster: Map<number, FallenEntry>;
  pendingLorryRespawns: PendingLorryRespawn[];
  fpvInputs: Map<number, FpvPilotControl>;
  aiMemory: Record<Faction, Map<string, SpottedEnemyRecord>>;
  aiNextThinkSec: number;
  aiLastLogMinute: number;
  supplyConnectivityTimer: number;
  timelineSampleTimer: number;
  ticketBleedTimer: number;
  nextIdCounter: number;

  nextId(): number;
  emitAudio(kind: AudioEventKind, x: number, y: number, z: number, intensity?: number): void;
  emitRadio(cue: RadioCueKind, faction: Faction): void;
  pushFeed(textDe: string, textEn: string, kind: CombatFeedItem['kind'], x?: number, z?: number): void;
  addProjectile(
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    kind: ProjectileVisual['kind'],
    faction: Faction,
    ttl?: number
  ): void;
  addSmoke(x: number, y: number, z: number, radius: number, ttl?: number): SmokeCloud;
  addExplosion(x: number, y: number, z: number, radius: number, kind: ExplosionEvent['kind'], ttl?: number): ExplosionEvent;
  addImpact(x: number, y: number, z: number, kind: ImpactEvent['kind'], ttl?: number): ImpactEvent;
  getSoldierById(id: number): SoldierState | undefined;
  getSquadById(id: number): SquadState | undefined;
  getVehicleById(id: number): VehicleState | undefined;
  getBuildingById(id: number): BuildingState | undefined;
  getFactionBuildings(faction: Faction, kind?: BuildingKind, completeOnly?: boolean): BuildingState[];
  createUnitAt(faction: Faction, unitKind: UnitKind, x: number, z: number): { squad?: SquadState; vehicle?: VehicleState };
  createSoldierForSquad(
    squad: SquadState,
    role: SoldierRole,
    x: number,
    z: number,
    indexInSquad: number
  ): SoldierState;
  releaseSoldierResources(soldier: SoldierState): void;
  updateRosterEntry(soldier: SoldierState, status: FallenEntry['status']): void;
  logCommander(faction: Faction, messageDe: string, messageEn: string): void;
  clampToMap(x: number, z: number, margin?: number): Vec2;
  findSafeSpawnPos(x: number, z: number, isVehicle?: boolean): Vec2;
}

export function oppositeFaction(faction: Faction): Faction {
  return faction === 'WEST' ? 'EAST' : 'WEST';
}

export function dist2D(x1: number, z1: number, x2: number, z2: number): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  return Math.hypot(dx, dz);
}

export function dist3D(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): number {
  return Math.hypot(x2 - x1, y2 - y1, z2 - z1);
}

export function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function stepAngleToward(current: number, target: number, maxStep: number): number {
  const diff = normalizeAngle(target - current);
  if (Math.abs(diff) <= maxStep) return target;
  return normalizeAngle(current + Math.sign(diff) * maxStep);
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function awardSoldierXp(soldier: SoldierState, amount: number): void {
  soldier.xp += amount;
  const thresholds = [0, 2, 5, 9, 15];
  let newRank = 0;
  for (let r = thresholds.length - 1; r >= 0; r--) {
    if (soldier.xp >= thresholds[r]) {
      newRank = r;
      break;
    }
  }
  if (newRank > soldier.rank) {
    soldier.rank = newRank;
  }
}

export function isPointNearEnemy(ctx: SimContext, faction: Faction, x: number, z: number, radius: number): boolean {
  const enemy = oppositeFaction(faction);
  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed || s.faction !== enemy) continue;
    if (dist2D(s.x, s.z, x, z) <= radius) return true;
  }
  for (const v of ctx.vehicles) {
    if (!v.alive || v.faction !== enemy) continue;
    if (dist2D(v.x, v.z, x, z) <= radius) return true;
  }
  return false;
}

export function getSoldierEyeHeight(soldier: SoldierState): number {
  const floorOffset = soldier.inBuildingId !== null ? soldier.floorIndex * 2.8 : 0;
  const postureH =
    soldier.posture === 'STAND'
      ? 1.55
      : soldier.posture === 'CROUCH'
        ? 1.0
        : soldier.posture === 'PRONE'
          ? 0.38
          : 0.25;
  return soldier.y + floorOffset + postureH;
}

export function isVehicleCombat(kind: VehicleState['kind']): boolean {
  return kind === 'BRADLEY' || kind === 'LEOPARD_2A7V' || kind === 'BMP3' || kind === 'T90';
}
