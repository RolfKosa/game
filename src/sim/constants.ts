import type { BuildingKind, Faction, FortificationKind, UnitKind } from './types';

export const GRID_SIZE = 256;
export const CELL_SIZE = 1.5;
export const MAP_SIZE = GRID_SIZE * CELL_SIZE; // 384m x 384m
export const CHUNK_CELLS = 16;
export const CHUNKS_PER_SIDE = GRID_SIZE / CHUNK_CELLS; // 16 x 16 = 256 chunks

export const TICK_HZ = 20;
export const TICK_DT = 1 / TICK_HZ;
export const MAX_STEPS_PER_FRAME = 2; // caps catch-up ticks to prevent physics death-spiral

export const SPEED_OF_SOUND = 343; // m/s

// Posture eye/torso heights (meters)
export const EYE_HEIGHT = {
  STAND: 1.55,
  CROUCH: 1.0,
  PRONE: 0.38,
  DOWNED: 0.25,
} as const;

export const TORSO_HEIGHT = {
  STAND: 1.05,
  CROUCH: 0.65,
  PRONE: 0.22,
} as const;

// Trench geometry
export const TRENCH_DEPTH = 1.4;
export const TRENCH_PARAPET_HEIGHT = 0.35;
export const TRENCH_WIDTH_FIRE = 2.6;
export const TRENCH_WIDTH_COMMS = 2.0;

// Blast damage scaling by cover/posture
export const BLAST_MULT = {
  STANDING: 1.0,
  CROUCH: 0.72,
  PRONE: 0.3,
  TRENCH: 0.1,
  COLLAPSED_TRENCH: 0.46,
  BUNKER: 0.0,
  BUILDING_BASE: 0.42,
  BUILDING_FORTIFIED: 0.24,
} as const;

// Directional vehicle armor damage multipliers
export const ARMOR_MULT = {
  FRONT: 1.0,
  SIDE: 1.5,
  REAR: 3.0,
  TOP: 2.5,
} as const;

// Medic / rescue rules
export const BLEEDOUT_SEC = 104;
export const REVIVE_TIME_ALLY = 11.5;
export const REVIVE_TIME_MEDIC = 6.0;
export const MEDIC_REACH = 65;
export const ROPE_PULL_RANGE = 14.0;
export const ROPE_REEL_SPEED = 2.6; // m/s
export const MEDIC_TENT_HEAL_RADIUS = 14.0;

// FPV Drone rules
export const FPV_BATTERY_SEC = 82;
export const FPV_LORRY_JAM_RADIUS = 150;
export const FPV_MAX_SPEED = 24;
export const FPV_CRUISE_ALT = 14;
export const FPV_DAMAGE = 320;
export const FPV_BLAST_RADIUS = 6.5;

// Economy rules
export const STARTING_SUPPLY = 840;
export const STARTING_TICKETS = 400;
export const DEFAULT_ARMY_CAP = 120;
export const FACTION_MANPOWER: Record<Faction, { start: number; cap: number; basePerMin: number }> = {
  WEST: { start: 30, cap: 20, basePerMin: 2.2 },
  EAST: { start: 36, cap: 24, basePerMin: 2.8 },
};
export const FLAG_MANPOWER_PER_MIN = 3.0;
export const FLAG_CAPTURE_SEC = 28;
export const BASE_BUILD_RADIUS = 52;
export const BUILDING_CRAM_RANGE = 85;
export const BUILDING_CRAM_DRONE_RANGE = 115;

export interface UnitSpec {
  kind: UnitKind;
  isVehicle: boolean;
  supplyCost: number;
  manpowerCost: number;
  armyCost: number;
  trainTimeSec: number;
  requiresBuilding: BuildingKind;
  requiresResearch: boolean;
  factionOnly?: Faction;
  squadSize: number;
  hp: number;
  speed: number;
  sightRange: number;
  weaponRange: number;
  damage: number;
  fireInterval: number;
  suppressionPerShot: number;
  ammo: number;
}

export const UNIT_SPECS: Record<UnitKind, UnitSpec> = {
  RIFLE_SQUAD: {
    kind: 'RIFLE_SQUAD',
    isVehicle: false,
    supplyCost: 190,
    manpowerCost: 9,
    armyCost: 9,
    trainTimeSec: 12,
    requiresBuilding: 'BARRACKS',
    requiresResearch: false,
    squadSize: 9,
    hp: 100,
    speed: 4.1,
    sightRange: 72,
    weaponRange: 64,
    damage: 14,
    fireInterval: 0.72,
    suppressionPerShot: 7,
    ammo: 60,
  },
  MG_TEAM: {
    kind: 'MG_TEAM',
    isVehicle: false,
    supplyCost: 165,
    manpowerCost: 4,
    armyCost: 4,
    trainTimeSec: 10,
    requiresBuilding: 'BARRACKS',
    requiresResearch: false,
    squadSize: 4,
    hp: 100,
    speed: 3.4,
    sightRange: 76,
    weaponRange: 78,
    damage: 11,
    fireInterval: 0.24,
    suppressionPerShot: 14,
    ammo: 120,
  },
  AT_TEAM: {
    kind: 'AT_TEAM',
    isVehicle: false,
    supplyCost: 210,
    manpowerCost: 3,
    armyCost: 3,
    trainTimeSec: 11,
    requiresBuilding: 'BARRACKS',
    requiresResearch: false,
    squadSize: 3,
    hp: 100,
    speed: 3.7,
    sightRange: 74,
    weaponRange: 72,
    damage: 155,
    fireInterval: 4.2,
    suppressionPerShot: 24,
    ammo: 8,
  },
  RECON_TEAM: {
    kind: 'RECON_TEAM',
    isVehicle: false,
    supplyCost: 220,
    manpowerCost: 4,
    armyCost: 4,
    trainTimeSec: 13,
    requiresBuilding: 'BARRACKS',
    requiresResearch: false,
    squadSize: 4,
    hp: 100,
    speed: 4.5,
    sightRange: 98,
    weaponRange: 86,
    damage: 28,
    fireInterval: 1.5,
    suppressionPerShot: 9,
    ammo: 30,
  },
  ENGINEER_TEAM: {
    kind: 'ENGINEER_TEAM',
    isVehicle: false,
    supplyCost: 140,
    manpowerCost: 4,
    armyCost: 4,
    trainTimeSec: 9,
    requiresBuilding: 'BARRACKS',
    requiresResearch: false,
    squadSize: 4,
    hp: 100,
    speed: 4.0,
    sightRange: 66,
    weaponRange: 54,
    damage: 12,
    fireInterval: 0.85,
    suppressionPerShot: 6,
    ammo: 45,
  },
  MEDEVAC_TEAM: {
    kind: 'MEDEVAC_TEAM',
    isVehicle: false,
    supplyCost: 90,
    manpowerCost: 2,
    armyCost: 2,
    trainTimeSec: 8,
    requiresBuilding: 'MEDIC_TENT',
    requiresResearch: false,
    squadSize: 2,
    hp: 110,
    speed: 4.8,
    sightRange: 64,
    weaponRange: 0,
    damage: 0,
    fireInterval: 1.0,
    suppressionPerShot: 0,
    ammo: 0,
  },
  BRADLEY: {
    kind: 'BRADLEY',
    isVehicle: true,
    supplyCost: 340,
    manpowerCost: 0,
    armyCost: 2,
    trainTimeSec: 16,
    requiresBuilding: 'FACTORY',
    requiresResearch: false,
    factionOnly: 'WEST',
    squadSize: 1,
    hp: 460,
    speed: 9.2,
    sightRange: 92,
    weaponRange: 86,
    damage: 38,
    fireInterval: 0.45,
    suppressionPerShot: 16,
    ammo: 40,
  },
  LEOPARD_2A7V: {
    kind: 'LEOPARD_2A7V',
    isVehicle: true,
    supplyCost: 540,
    manpowerCost: 0,
    armyCost: 2,
    trainTimeSec: 22,
    requiresBuilding: 'FACTORY',
    requiresResearch: true,
    factionOnly: 'WEST',
    squadSize: 1,
    hp: 760,
    speed: 8.2,
    sightRange: 98,
    weaponRange: 108,
    damage: 210,
    fireInterval: 3.1,
    suppressionPerShot: 38,
    ammo: 24,
  },
  BMP3: {
    kind: 'BMP3',
    isVehicle: true,
    supplyCost: 310,
    manpowerCost: 0,
    armyCost: 2,
    trainTimeSec: 15,
    requiresBuilding: 'FACTORY',
    requiresResearch: false,
    factionOnly: 'EAST',
    squadSize: 1,
    hp: 410,
    speed: 9.8,
    sightRange: 90,
    weaponRange: 84,
    damage: 42,
    fireInterval: 0.52,
    suppressionPerShot: 16,
    ammo: 40,
  },
  T90: {
    kind: 'T90',
    isVehicle: true,
    supplyCost: 510,
    manpowerCost: 0,
    armyCost: 2,
    trainTimeSec: 21,
    requiresBuilding: 'FACTORY',
    requiresResearch: true,
    factionOnly: 'EAST',
    squadSize: 1,
    hp: 720,
    speed: 8.4,
    sightRange: 95,
    weaponRange: 104,
    damage: 220,
    fireInterval: 3.2,
    suppressionPerShot: 40,
    ammo: 24,
  },
  SUPPLY_LORRY: {
    kind: 'SUPPLY_LORRY',
    isVehicle: true,
    supplyCost: 135,
    manpowerCost: 0,
    armyCost: 1,
    trainTimeSec: 10,
    requiresBuilding: 'FACTORY',
    requiresResearch: false,
    squadSize: 1,
    hp: 180,
    speed: 12.2,
    sightRange: 56,
    weaponRange: 0,
    damage: 0,
    fireInterval: 1.0,
    suppressionPerShot: 0,
    ammo: 0,
  },
  AMMO_TRUCK: {
    kind: 'AMMO_TRUCK',
    isVehicle: true,
    supplyCost: 180,
    manpowerCost: 0,
    armyCost: 1,
    trainTimeSec: 11,
    requiresBuilding: 'FACTORY',
    requiresResearch: false,
    squadSize: 1,
    hp: 190,
    speed: 11.4,
    sightRange: 54,
    weaponRange: 0,
    damage: 0,
    fireInterval: 1.0,
    suppressionPerShot: 0,
    ammo: 0,
  },
  DIGGER: {
    kind: 'DIGGER',
    isVehicle: true,
    supplyCost: 160,
    manpowerCost: 0,
    armyCost: 1,
    trainTimeSec: 11,
    requiresBuilding: 'FACTORY',
    requiresResearch: false,
    squadSize: 1,
    hp: 260,
    speed: 6.4,
    sightRange: 52,
    weaponRange: 0,
    damage: 0,
    fireInterval: 1.0,
    suppressionPerShot: 0,
    ammo: 0,
  },
};

export interface BuildingSpec {
  kind: BuildingKind;
  cost: number;
  hp: number;
  radius: number;
  buildTimeSec: number;
}

export const BUILDING_SPECS: Record<BuildingKind, BuildingSpec> = {
  HQ: { kind: 'HQ', cost: 0, hp: 2200, radius: 10, buildTimeSec: 1 },
  FOB: { kind: 'FOB', cost: 210, hp: 1440, radius: 8.5, buildTimeSec: 14 },
  BARRACKS: { kind: 'BARRACKS', cost: 170, hp: 720, radius: 6.5, buildTimeSec: 10 },
  FACTORY: { kind: 'FACTORY', cost: 320, hp: 820, radius: 8.0, buildTimeSec: 14 },
  RESEARCH: { kind: 'RESEARCH', cost: 240, hp: 700, radius: 6.2, buildTimeSec: 12 },
  MEDIC_TENT: { kind: 'MEDIC_TENT', cost: 150, hp: 620, radius: 5.5, buildTimeSec: 8 },
};

export interface FortificationSpec {
  kind: FortificationKind;
  cost: number;
  hp: number;
  radius: number;
  buildTimeSec: number;
}

export const FORTIFICATION_SPECS: Record<FortificationKind, FortificationSpec> = {
  MG_NEST: { kind: 'MG_NEST', cost: 34, hp: 320, radius: 2.5, buildTimeSec: 5 },
  BUNKER: { kind: 'BUNKER', cost: 72, hp: 900, radius: 3.4, buildTimeSec: 9 },
  BARBED_WIRE: { kind: 'BARBED_WIRE', cost: 10, hp: 200, radius: 3.2, buildTimeSec: 3 },
  ANTI_FPV_NET: { kind: 'ANTI_FPV_NET', cost: 18, hp: 180, radius: 5.5, buildTimeSec: 3 },
};

export const FORTIFY_BUILDING_COST = 20;

export const DIFFICULTY_SUPPLY_MULT = {
  BEGINNER: 0.45,
  EASY: 0.65,
  NORMAL: 1.0,
  HARD: 1.35,
  BRUTAL: 1.75,
} as const;

export const ARTILLERY_COST = 180;
export const ARTILLERY_COOLDOWN_SEC = 35;
export const ARTILLERY_SHELLS = 5;
export const ARTILLERY_RADIUS = 16;
export const ARTILLERY_DAMAGE = 185;
