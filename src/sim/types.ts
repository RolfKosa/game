export type Faction = 'WEST' | 'EAST';
export type GameMode = 'TUTORIAL' | 'SKIRMISH' | 'SANDBOX';
export type Difficulty = 'BEGINNER' | 'EASY' | 'NORMAL' | 'HARD' | 'BRUTAL';
export type CommanderPersonality = 'ECHELON' | 'SPEARHEAD';
export type Language = 'de' | 'en';

export type Vec2 = { x: number; z: number };
export type Vec3 = { x: number; y: number; z: number };

export type InfantryUnitKind =
  | 'RIFLE_SQUAD'
  | 'MG_TEAM'
  | 'AT_TEAM'
  | 'RECON_TEAM'
  | 'ENGINEER_TEAM'
  | 'MEDEVAC_TEAM';

export type VehicleUnitKind =
  | 'BRADLEY'
  | 'LEOPARD_2A7V'
  | 'BMP3'
  | 'T90'
  | 'SUPPLY_LORRY'
  | 'AMMO_TRUCK'
  | 'DIGGER';

export type UnitKind = InfantryUnitKind | VehicleUnitKind;

export type SoldierRole =
  | 'RIFLE'
  | 'MEDIC'
  | 'MG'
  | 'AT'
  | 'MARKSMAN'
  | 'FPV_OP'
  | 'ENGINEER'
  | 'STRETCHER';

export type Stance = 'AUTO' | 'STAND' | 'CROUCH' | 'PRONE';
export type ResolvedPosture = 'STAND' | 'CROUCH' | 'PRONE' | 'DOWNED' | 'CARRIED' | 'DRAGGED';

export type DrillKind =
  | 'AUTO'
  | 'DEFAULT'
  | 'SQUAD_ASSAULT'
  | 'SMOKE_ASSAULT'
  | 'TRENCH_ASSAULT'
  | 'HOUSE_ASSAULT'
  | 'SUPPORT_BY_FIRE'
  | 'TACTICAL_RETREAT';

export type DrillStage =
  | 'IDLE'
  | 'HOLDING'
  | 'MOVING'
  | 'WIN_FIREFIGHT'
  | 'SMOKE_OUT'
  | 'FLANKING'
  | 'BOUNDING'
  | 'GRENADES'
  | 'ASSAULT_THROUGH'
  | 'BREACHING'
  | 'FALLING_BACK'
  | 'ALL_ROUND_WATCH';

export type BuildingKind =
  | 'HQ'
  | 'FOB'
  | 'BARRACKS'
  | 'FACTORY'
  | 'RESEARCH'
  | 'MEDIC_TENT';

export type TrenchShape = 'ZIGZAG' | 'STRAIGHT' | 'BAYS' | 'RING';
export type TrenchType = 'FIRE' | 'COMMS';

export type FortificationKind =
  | 'MG_NEST'
  | 'BUNKER'
  | 'BARBED_WIRE'
  | 'ANTI_FPV_NET';

export type MedicRescueState =
  | 'NONE'
  | 'MOVING_TO_CASUALTY'
  | 'STABILIZING'
  | 'STRETCHER_2MAN'
  | 'SOLO_DRAG'
  | 'ROPE_PULL';

export type CoverLevel = 'NONE' | 'LOW' | 'HIGH' | 'FULL';
export type CoverResult = 'EXPOSED' | 'HULL_DOWN' | 'FULL_COVER';

export type TerrainSurface =
  | 'GRASS'
  | 'RIDGE'
  | 'ROAD'
  | 'TRENCH'
  | 'CRATER'
  | 'MUD'
  | 'WATER';

export interface SoldierTraits {
  aggression: number; // 0.2..1.0
  discipline: number; // 0.2..1.0
  patience: number; // 0.2..1.0
  reactionMs: number; // 180..520
}

export interface SoldierState {
  id: number;
  squadId: number;
  faction: Faction;
  role: SoldierRole;
  name: string;
  rank: number; // 0..4
  xp: number;
  x: number;
  y: number;
  z: number;
  facing: number; // radians
  vx: number;
  vz: number;
  speed: number;
  turnVel: number;
  deathTimer: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  downed: boolean;
  bleedTimer: number; // seconds left when downed (starts 104)
  downCount: number;
  suppression: number; // 0..100
  morale: number; // 0..100
  ammo: number;
  maxAmmo: number;
  jammed: boolean;
  jamClearTimer: number;
  fireCooldown: number;
  grenades: number;
  smokeGrenades: number;
  fpvCharges: number; // >0 for FPV_OP
  posture: ResolvedPosture;
  traits: SoldierTraits;
  inTrenchId: number | null;
  inBuildingId: number | null;
  floorIndex: number; // 0 = ground, 1 = 2nd, 2 = roof
  buildingSlotId: number | null;
  coverSlotId: number | null;
  coverHoldUntil: number; // hysteresis timestamp
  rescueState: MedicRescueState;
  rescueTargetId: number | null;
  rescuePartnerId: number | null;
  beingRescuedById: number | null;
  ropeAnchor: Vec3 | null;
  targetPos: Vec2 | null;
  path: Vec2[];
  kills: number;
  rescues: number;
  inContact: boolean;
  lastHitTime: number;
}

export interface SquadState {
  id: number;
  faction: Faction;
  kind: InfantryUnitKind;
  label: string;
  soldierIds: number[];
  order: 'IDLE' | 'MOVE' | 'ATTACK_MOVE' | 'GARRISON' | 'DIG' | 'RESCUE' | 'RETREAT';
  orderTarget: Vec2 | null;
  garrisonBuildingId: number | null;
  garrisonFloor: number;
  trenchTargetId: number | null;
  drill: DrillKind;
  activeDrill: DrillKind;
  drillStage: DrillStage;
  stance: Stance;
  selected: boolean;
  fireTeamA: number[];
  fireTeamB: number[];
  boundPhase: number;
  boundTimer: number;
  smokeCooldown: number;
  grenadeCooldown: number;
  avgSuppression: number;
  morale: number;
  inContact: boolean;
  topUpTimer: number;
  center: Vec2;
  aliveCount: number;
  downedCount: number;
}

export interface VehicleState {
  id: number;
  faction: Faction;
  kind: VehicleUnitKind;
  label: string;
  x: number;
  y: number;
  z: number;
  facing: number;
  turretFacing: number;
  speed: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  tracked: boolean; // side hit mobility kill
  trackRepairTimer: number;
  ammo: number;
  maxAmmo: number;
  cargoCrates: number; // Supply Lorry / Ammo Truck
  maxCargoCrates: number;
  autoRearm: boolean;
  smokeCharges: number;
  smokeCooldown: number;
  fireCooldown: number;
  mgCooldown: number;
  suppression: number;
  selected: boolean;
  order: 'IDLE' | 'MOVE' | 'ATTACK_MOVE' | 'SUPPLY_ROUTE' | 'REARM_UNIT' | 'DIG' | 'RETURN_BASE';
  targetPos: Vec2 | null;
  path: Vec2[];
  assignedBaseId: number | null;
  supplyPhase: 'TO_BASE' | 'TO_DEPOT';
  digTargetId: number | null;
  respawnTimer: number;
  kills: number;
  inTrenchId: number | null;
}

export interface DroneState {
  id: number;
  faction: Faction;
  operatorSoldierId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  battery: number; // seconds left (82 max)
  maxBattery: number;
  signal: number; // 0..100, reduced within 150m of enemy Supply Lorry
  jammed: boolean;
  playerControlled: boolean;
  targetVehicleId: number | null;
  targetSoldierId: number | null;
  targetPos: Vec3 | null;
  alive: boolean;
  detonated: boolean;
}

export interface BuildingState {
  id: number;
  faction: Faction;
  kind: BuildingKind;
  x: number;
  y: number;
  z: number;
  radius: number;
  hp: number;
  maxHp: number;
  progress: number; // 0..1
  complete: boolean;
  alive: boolean;
  connectedToDepot: boolean; // false if cut off from road supply
  ammoCrates: number;
  maxAmmoCrates: number;
  productionQueue: ProductionItem[];
  cramCooldown: number;
  healTimer: number;
}

export interface ProductionItem {
  id: number;
  unitKind: UnitKind;
  progress: number;
  duration: number;
  cost: number;
}

export interface BuildingWindowSlot {
  id: number;
  floor: number;
  localX: number;
  localZ: number;
  worldX: number;
  worldY: number;
  worldZ: number;
  normalX: number;
  normalZ: number;
  occupantId: number | null;
  isRoof: boolean;
}

export type BuildingRoofType = 'pitched_dormer' | 'flat_parapet';
export type BuildingLandmarkKind =
  | 'CHURCH'
  | 'TOWNHALL'
  | 'INN'
  | 'BAKERY'
  | 'FARMHOUSE'
  | 'BARN'
  | 'FORESTER'
  | 'WATCHTOWER'
  | 'MILL'
  | 'GRANARY';

export interface WorldBuildingState {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  width: number;
  depth: number;
  floors: number; // 2 or 3 (roof is floor index = floors - 1)
  rotation: number;
  roofType: BuildingRoofType;
  landmarkKind: BuildingLandmarkKind;
  hp: number;
  maxHp: number;
  intactFloors: number; // decreases floor-by-floor under blasts
  collapsed: boolean;
  fortified: boolean;
  fortifyFaction: Faction | null;
  windows: BuildingWindowSlot[];
  occupantIds: number[];
}

export interface TrenchSegment {
  id: number;
  faction: Faction;
  type: TrenchType;
  shape: TrenchShape;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  width: number;
  depth: number;
  facingX: number;
  facingZ: number;
  progress: number; // 0..1
  complete: boolean;
  collapsed: boolean;
  hp: number;
  maxHp: number;
  hasRoof: boolean;
  hasAntiFpvNet: boolean;
  antiFpvCharges: number;
  connectedSegmentIds: number[];
}

export interface FortificationState {
  id: number;
  faction: Faction;
  kind: FortificationKind;
  x: number;
  y: number;
  z: number;
  rotation: number;
  radius: number;
  hp: number;
  maxHp: number;
  progress: number;
  complete: boolean;
  alive: boolean;
  crewSoldierId: number | null;
  fireCooldown: number;
  charges: number; // used for ANTI_FPV_NET
  trenchSegmentId: number | null;
}

export interface CoverSlot {
  id: number;
  x: number;
  y: number;
  z: number;
  normalX: number;
  normalZ: number;
  level: CoverLevel;
  overheadCover: boolean;
  source: 'TREE' | 'STUMP' | 'CRATER' | 'TRENCH' | 'BUILDING' | 'WRECK' | 'VEHICLE' | 'RUBBLE' | 'WALL';
  sourceId: number;
  occupantId: number | null;
}

export interface TreeState {
  id: number;
  x: number;
  y: number;
  z: number;
  height: number;
  radius: number;
  standing: boolean;
  fallAngle: number;
  fallDir: number;
}

export interface CraterState {
  id: number;
  x: number;
  z: number;
  radius: number;
  depth: number;
}

export interface WreckState {
  id: number;
  kind: VehicleUnitKind;
  x: number;
  y: number;
  z: number;
  facing: number;
}

export interface FlagPoint {
  id: string; // 'A' | 'B' | 'C'
  name: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  owner: Faction | null;
  captureProgress: number; // -1 (EAST) .. 0 .. +1 (WEST)
  capturingFaction: Faction | null;
}

export interface ProjectileVisual {
  id: number;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  kind: 'BULLET' | 'MG' | 'AUTOCANNON' | 'SHELL' | 'RPG' | 'CRAM';
  ttl: number;
  maxTtl: number;
  faction: Faction;
}

export interface SmokeCloud {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  ttl: number;
  maxTtl: number;
}

export interface ExplosionEvent {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  kind: 'FRAG' | 'SHELL' | 'RPG' | 'FPV' | 'COLLAPSE' | 'NET_INTERCEPT' | 'VEHICLE';
  ttl: number;
  maxTtl: number;
}

export type AudioEventKind =
  | 'RIFLE'
  | 'MG'
  | 'AUTOCANNON'
  | 'TANK_SHELL'
  | 'RPG'
  | 'EXPLOSION'
  | 'ARTILLERY_INCOMING'
  | 'SMOKE_POP'
  | 'FPV_DETONATE'
  | 'NET_SNAP'
  | 'DIG'
  | 'MEDIC'
  | 'ORDER_ACK'
  | 'FLAG_CAPTURE'
  | 'CRAM';

export interface AudioEvent {
  kind: AudioEventKind;
  x: number;
  y: number;
  z: number;
  intensity: number; // 0.1..1.5
}

export type RadioCueKind =
  | 'MOVE'
  | 'ATTACK'
  | 'CONTACT'
  | 'SUPPRESSED'
  | 'GARRISON'
  | 'TRENCH'
  | 'MEDIC'
  | 'FPV'
  | 'ARTILLERY'
  | 'FLAG';

export interface RadioEvent {
  cue: RadioCueKind;
  faction: Faction;
}

export interface CombatFeedItem {
  id: number;
  timeSec: number;
  textDe: string;
  textEn: string;
  kind: 'INFO' | 'COMBAT' | 'SUPPLY' | 'OBJECTIVE' | 'ARTILLERY';
  x?: number;
  z?: number;
}

export interface ArtilleryStrikeState {
  id: number;
  faction: Faction;
  x: number;
  z: number;
  etaSec: number;
  shellsRemaining: number;
  nextShellIn: number;
  radius: number;
}

export interface ImpactEvent {
  id: number;
  x: number;
  y: number;
  z: number;
  kind: 'DIRT' | 'SPARK' | 'BLOOD';
  ttl: number;
  maxTtl: number;
}

export interface ImpactDecalEvent {
  x: number;
  z: number;
  kind: 'SCORCH' | 'CRATER';
  radius: number;
  rotation: number;
}

export interface FactionEconomyState {
  faction: Faction;
  supply: number;
  manpower: number;
  manpowerCap: number;
  armyCap: number;
  armyUsed: number;
  ammoCratesTotal: number;
  hasResearch: boolean;
  hasLiveMinimap: boolean;
  tickets: number;
  maxTickets: number;
  kills: number;
  losses: number;
  rescues: number;
  vehiclesLost: number;
  flagsHeld: number;
  supplyDelivered: number;
}

export interface CommanderLogEntry {
  timeSec: number;
  faction: Faction;
  messageDe: string;
  messageEn: string;
}

export interface TimelineSample {
  timeSec: number;
  westTickets: number;
  eastTickets: number;
  westAlive: number;
  eastAlive: number;
}

export interface FallenEntry {
  name: string;
  faction: Faction;
  role: SoldierRole;
  rank: number;
  kills: number;
  rescues: number;
  status: 'ACTIVE' | 'RESCUED' | 'KIA';
}

export interface AfterActionReport {
  winner: Faction | null;
  reasonDe: string;
  reasonEn: string;
  durationSec: number;
  timeline: TimelineSample[];
  commanderLog: CommanderLogEntry[];
  roster: FallenEntry[];
  stats: {
    west: FactionEconomyState;
    east: FactionEconomyState;
  };
}

export interface CoverLensData {
  originX: number;
  originZ: number;
  size: number; // meters covered
  resolution: number; // cells per side (e.g. 96)
  // 0 = ignored/out of range, 1 = FULL_COVER (blue), 2 = single LOS (orange), 3 = crossfire (red)
  cells: Uint8Array;
}

export interface MatchConfig {
  mode: GameMode;
  difficulty: Difficulty;
  personality: CommanderPersonality;
  playerFaction: Faction;
  seed: number;
  maxTickets: number;
}

export interface RenderSnapshot {
  tick: number;
  timeSec: number;
  paused: boolean;
  gameSpeed: number;
  mode: GameMode;
  difficulty: Difficulty;
  personality: CommanderPersonality;
  playerFaction: Faction;
  winner: Faction | null;
  activeFpvDroneId: number | null;
  artilleryCooldown: number;
  artilleryStrikes: ArtilleryStrikeState[];
  impacts: ImpactEvent[];
  combatFeed: CombatFeedItem[];
  economy: { WEST: FactionEconomyState; EAST: FactionEconomyState };
  flags: FlagPoint[];
  squads: SquadState[];
  soldiers: SoldierState[];
  vehicles: VehicleState[];
  drones: DroneState[];
  buildings: BuildingState[];
  worldBuildings: WorldBuildingState[];
  trenches: TrenchSegment[];
  fortifications: FortificationState[];
  trees: TreeState[];
  craters: CraterState[];
  wrecks: WreckState[];
  projectiles: ProjectileVisual[];
  smokes: SmokeCloud[];
  explosions: ExplosionEvent[];
  roadPolylines: Vec2[][];
  depots: { WEST: Vec2; EAST: Vec2 };
  dirtyChunkIndices: number[];
  stats: {
    lastTickMs: number;
    avgTickMs: number;
    aliveSoldiers: number;
    raycastsLastTick: number;
  };
}

export interface SaveGamePayload {
  version: number;
  savedAtIso: string;
  label: string;
  config: MatchConfig;
  prngState: number;
  tick: number;
  timeSec: number;
  heights: number[];
  baseHeights: number[];
  surface: number[];
  simState: unknown;
}

export interface SandboxSpawnOptions {
  faction: Faction;
  unitKind: UnitKind;
  x: number;
  z: number;
}
