import type {
  BuildingWindowSlot,
  CoverSlot,
  CraterState,
  CoverLensData,
  CoverResult,
  Faction,
  FortificationKind,
  FortificationState,
  ResolvedPosture,
  TerrainSurface,
  TreeState,
  TrenchSegment,
  TrenchShape,
  TrenchType,
  Vec2,
  Vec3,
  WorldBuildingState,
  WreckState,
} from '../types';

export interface LosQueryResult {
  status: CoverResult;
  occludedBy: 'NONE' | 'TERRAIN' | 'BUILDING' | 'TREE' | 'VEHICLE' | 'SMOKE' | 'TRENCH_WALL';
  hitPoint: Vec3 | null;
}

export interface MobileCoverEntry {
  id: number;
  x: number;
  y: number;
  z: number;
  facing: number;
  halfLength: number;
  halfWidth: number;
  height: number;
}

export interface IWorldEngine {
  readonly gridSize: number;
  readonly cellSize: number;
  readonly mapSize: number;

  // Heightmap & terrain queries
  getHeightsArray(): Float32Array;
  getBaseHeightsArray(): Float32Array;
  getSurfaceArray(): Uint8Array;
  loadRawArrays(heights: number[], baseHeights: number[], surface: number[]): void;
  getHeightAt(x: number, z: number): number;
  getSurfaceAt(x: number, z: number): TerrainSurface;
  isRoadAt(x: number, z: number): boolean;
  isPassableForVehicle(x: number, z: number): boolean;
  isInsideBarbedWire(x: number, z: number): boolean;

  // Dirty chunk tracking (16x16 chunks)
  consumeDirtyChunks(): number[];
  markAllChunksDirty(): void;

  // World entities
  getTrees(): TreeState[];
  getCraters(): CraterState[];
  getWrecks(): WreckState[];
  getTrenches(): TrenchSegment[];
  getFortifications(): FortificationState[];
  getWorldBuildings(): WorldBuildingState[];
  getRoadPolylines(): Vec2[][];
  getDepots(): { WEST: Vec2; EAST: Vec2 };

  // Dynamic terrain edits
  addCrater(x: number, z: number, radius: number, depth: number): CraterState;
  knockDownTreesInRadius(x: number, z: number, radius: number): number;
  addWreck(kind: WreckState['kind'], x: number, z: number, facing: number): WreckState;

  // Trench & Fortification API
  planAndCarveTrench(
    faction: Faction,
    points: Vec2[],
    shape: TrenchShape,
    type: TrenchType,
    facingX: number,
    facingZ: number,
    instant?: boolean
  ): TrenchSegment[];
  advanceTrenchProgress(segmentId: number, deltaProgress: number): boolean;
  damageTrenchInRadius(x: number, z: number, radius: number, damage: number): number;
  getTrenchAt(x: number, z: number): TrenchSegment | null;
  placeFortification(
    faction: Faction,
    kind: FortificationKind,
    x: number,
    z: number,
    rotation: number,
    instant?: boolean
  ): FortificationState;
  damageFortificationsInRadius(x: number, z: number, radius: number, damage: number): void;
  checkAntiFpvNetIntercept(x: number, y: number, z: number): { intercepted: boolean; fortificationId?: number; trenchId?: number };

  // Multi-floor enterable buildings
  getBuildingById(id: number): WorldBuildingState | null;
  getBuildingAt(x: number, z: number, padding?: number): WorldBuildingState | null;
  claimBuildingSlot(buildingId: number, soldierId: number, preferredFloor?: number): BuildingWindowSlot | null;
  releaseBuildingSlot(buildingId: number, soldierId: number): void;
  fortifyBuilding(buildingId: number, faction: Faction): boolean;
  damageBuilding(buildingId: number, damage: number): { collapsedFloor: boolean; fullyCollapsed: boolean; crushedOccupantIds: number[] };

  // Cover Lens, LOS & Cover
  setMobileCovers(entries: MobileCoverEntry[]): void;
  setActiveSmokes(smokes: { x: number; z: number; radius: number }[]): void;
  getRaycastCount(): number;
  resetRaycastCount(): void;
  checkLOS(
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    tz: number,
    targetHeightBase: number,
    targetPosture: ResolvedPosture
  ): LosQueryResult;
  computeCoverLens(
    originX: number,
    originZ: number,
    size: number,
    resolution: number,
    enemyObservers: { x: number; y: number; z: number; range: number }[]
  ): CoverLensData;
  getCoverSlotById(id: number): CoverSlot | null;
  findBestCover(
    x: number,
    z: number,
    threatX: number,
    threatZ: number,
    maxRadius: number,
    soldierId: number,
    preferOverhead?: boolean
  ): CoverSlot | null;
  claimCoverSlot(slotId: number, soldierId: number): boolean;
  releaseCoverSlot(slotId: number, soldierId: number): void;
  getAllCoverSlots(): CoverSlot[];

  // Hybrid weighted pathfinding
  addDangerHeat(x: number, z: number, amount: number): void;
  decayDangerHeat(dt: number): void;
  findPath(startX: number, startZ: number, goalX: number, goalZ: number, isVehicle: boolean, preferRoad?: boolean): Vec2[];

  // Serialization
  serializeEntities(): unknown;
  deserializeEntities(data: unknown): void;
}
