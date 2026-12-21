import type {
  BuildingWindowSlot,
  CoverSlot,
  CraterState,
  CoverLensData,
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
  WorldBuildingState,
  WreckState,
} from '../types';
import type { IWorldEngine, LosQueryResult, MobileCoverEntry } from './api';
import {
  BuildingSystem,
  OSTKAMM_BUILDINGS,
  getBuildingFlattenPads,
  isPointInBuildingBox,
} from './buildings';
import type { SerializedBuildingsState } from './buildings';
import { CoverSystem } from './cover';
import type { SerializedCoverClaims } from './cover';
import { CoverLensSystem } from './coverLens';
import { TerrainHeightmap } from './heightmap';
import type { SerializedHeightmapEntities } from './heightmap';
import { PathfindingSystem } from './pathfinding';
import { TrenchSystem } from './trenches';
import type { SerializedTrenchState } from './trenches';

export * from './api';
export { SURFACE_CODE, SURFACE_NAMES } from './heightmap';
export { BUILDING_FLOOR_HEIGHT, OSTKAMM_BUILDINGS } from './buildings';

interface SerializedWorldEntities {
  version: number;
  heightmap: SerializedHeightmapEntities;
  buildings: SerializedBuildingsState;
  trenches: SerializedTrenchState;
  coverClaims: SerializedCoverClaims;
  dangerHeat: number[];
}

export class WorldEngine implements IWorldEngine {
  readonly gridSize: number;
  readonly cellSize: number;
  readonly mapSize: number;

  private readonly heightmap: TerrainHeightmap;
  private readonly buildings: BuildingSystem;
  private readonly trenches: TrenchSystem;
  private readonly cover: CoverSystem;
  private readonly coverLens: CoverLensSystem;
  private readonly pathfinding: PathfindingSystem;

  constructor(seed: number) {
    const pads = getBuildingFlattenPads();
    this.heightmap = new TerrainHeightmap(seed, pads, (x, z, pad) =>
      OSTKAMM_BUILDINGS.some((b) => isPointInBuildingBox(b, x, z, pad))
    );
    this.gridSize = this.heightmap.gridSize;
    this.cellSize = this.heightmap.cellSize;
    this.mapSize = this.heightmap.mapSize;

    this.buildings = new BuildingSystem(
      (x, z) => this.heightmap.getHeightAt(x, z),
      () => this.rebuildDynamicStructures()
    );

    this.trenches = new TrenchSystem(
      this.heightmap,
      (x, z, pad) => this.buildings.isInsideIntactBuilding(x, z, pad),
      () => this.rebuildDynamicStructures()
    );

    this.cover = new CoverSystem(this.heightmap);
    this.coverLens = new CoverLensSystem(
      this.heightmap,
      () => this.heightmap.trees,
      () => this.buildings.getBuildings()
    );
    this.pathfinding = new PathfindingSystem(
      this.heightmap,
      () => this.buildings.getBuildings(),
      () => this.trenches.getFortifications()
    );

    this.rebuildDynamicStructures();
  }

  private rebuildCoverOnly(): void {
    this.cover.rebuildStatic(
      this.heightmap.trees,
      this.heightmap.craters,
      this.trenches.getTrenches(),
      this.trenches.getFortifications(),
      this.buildings.getBuildings(),
      this.heightmap.wrecks
    );
  }

  private rebuildDynamicStructures(): void {
    this.rebuildCoverOnly();
    this.pathfinding.rebuildStatic();
  }

  // Heightmap & terrain queries
  getHeightsArray(): Float32Array {
    return this.heightmap.heights;
  }

  getBaseHeightsArray(): Float32Array {
    return this.heightmap.baseHeights;
  }

  getSurfaceArray(): Uint8Array {
    return this.heightmap.surface;
  }

  loadRawArrays(heights: number[], baseHeights: number[], surface: number[]): void {
    this.heightmap.loadRawArrays(heights, baseHeights, surface);
    this.pathfinding.rebuildStatic();
  }

  getHeightAt(x: number, z: number): number {
    return this.heightmap.getHeightAt(x, z);
  }

  getSurfaceAt(x: number, z: number): TerrainSurface {
    return this.heightmap.getSurfaceAt(x, z);
  }

  isRoadAt(x: number, z: number): boolean {
    return this.heightmap.isRoadAt(x, z);
  }

  isPassableForVehicle(x: number, z: number): boolean {
    return this.pathfinding.isPassableForVehicle(x, z);
  }

  isInsideBarbedWire(x: number, z: number): boolean {
    return this.trenches.isInsideBarbedWire(x, z);
  }

  // Dirty chunk tracking (16x16 chunks)
  consumeDirtyChunks(): number[] {
    return this.heightmap.consumeDirtyChunks();
  }

  markAllChunksDirty(): void {
    this.heightmap.markAllChunksDirty();
  }

  // World entities
  getTrees(): TreeState[] {
    return this.heightmap.trees;
  }

  getCraters(): CraterState[] {
    return this.heightmap.craters;
  }

  getWrecks(): WreckState[] {
    return this.heightmap.wrecks;
  }

  getTrenches(): TrenchSegment[] {
    return this.trenches.getTrenches();
  }

  getFortifications(): FortificationState[] {
    return this.trenches.getFortifications();
  }

  getWorldBuildings(): WorldBuildingState[] {
    return this.buildings.getBuildings();
  }

  getRoadPolylines(): Vec2[][] {
    return this.heightmap.roadPolylines;
  }

  getDepots(): { WEST: Vec2; EAST: Vec2 } {
    return this.heightmap.depots;
  }

  // Dynamic terrain edits
  addCrater(x: number, z: number, radius: number, depth: number): CraterState {
    const crater = this.heightmap.addCrater(x, z, radius, depth);
    this.rebuildDynamicStructures();
    return crater;
  }

  knockDownTreesInRadius(x: number, z: number, radius: number): number {
    const count = this.heightmap.knockDownTreesInRadius(x, z, radius);
    if (count > 0) {
      this.rebuildCoverOnly();
    }
    return count;
  }

  addWreck(kind: WreckState['kind'], x: number, z: number, facing: number): WreckState {
    const wreck = this.heightmap.addWreck(kind, x, z, facing);
    this.rebuildCoverOnly();
    return wreck;
  }

  // Trench & Fortification API
  planAndCarveTrench(
    faction: Faction,
    points: Vec2[],
    shape: TrenchShape,
    type: TrenchType,
    facingX: number,
    facingZ: number,
    instant = false
  ): TrenchSegment[] {
    return this.trenches.planAndCarveTrench(faction, points, shape, type, facingX, facingZ, instant);
  }

  advanceTrenchProgress(segmentId: number, deltaProgress: number): boolean {
    return this.trenches.advanceTrenchProgress(segmentId, deltaProgress);
  }

  damageTrenchInRadius(x: number, z: number, radius: number, damage: number): number {
    return this.trenches.damageTrenchInRadius(x, z, radius, damage);
  }

  getTrenchAt(x: number, z: number): TrenchSegment | null {
    return this.trenches.getTrenchAt(x, z);
  }

  placeFortification(
    faction: Faction,
    kind: FortificationKind,
    x: number,
    z: number,
    rotation: number,
    instant = false
  ): FortificationState {
    return this.trenches.placeFortification(faction, kind, x, z, rotation, instant);
  }

  damageFortificationsInRadius(x: number, z: number, radius: number, damage: number): void {
    this.trenches.damageFortificationsInRadius(x, z, radius, damage);
  }

  checkAntiFpvNetIntercept(
    x: number,
    y: number,
    z: number
  ): { intercepted: boolean; fortificationId?: number; trenchId?: number } {
    return this.trenches.checkAntiFpvNetIntercept(x, y, z);
  }

  // Multi-floor enterable buildings
  getBuildingById(id: number): WorldBuildingState | null {
    return this.buildings.getBuildingById(id);
  }

  getBuildingAt(x: number, z: number, padding = 0): WorldBuildingState | null {
    return this.buildings.getBuildingAt(x, z, padding);
  }

  claimBuildingSlot(
    buildingId: number,
    soldierId: number,
    preferredFloor?: number
  ): BuildingWindowSlot | null {
    return this.buildings.claimBuildingSlot(buildingId, soldierId, preferredFloor);
  }

  releaseBuildingSlot(buildingId: number, soldierId: number): void {
    this.buildings.releaseBuildingSlot(buildingId, soldierId);
  }

  fortifyBuilding(buildingId: number, faction: Faction): boolean {
    return this.buildings.fortifyBuilding(buildingId, faction);
  }

  damageBuilding(
    buildingId: number,
    damage: number
  ): { collapsedFloor: boolean; fullyCollapsed: boolean; crushedOccupantIds: number[] } {
    return this.buildings.damageBuilding(buildingId, damage);
  }

  // Cover Lens, LOS & Cover
  setMobileCovers(entries: MobileCoverEntry[]): void {
    this.coverLens.setMobileCovers(entries);
    this.cover.setMobileCovers(entries);
  }

  setActiveSmokes(smokes: { x: number; z: number; radius: number }[]): void {
    this.coverLens.setActiveSmokes(smokes);
  }

  getRaycastCount(): number {
    return this.coverLens.getRaycastCount();
  }

  resetRaycastCount(): void {
    this.coverLens.resetRaycastCount();
  }

  checkLOS(
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    tz: number,
    targetHeightBase: number,
    targetPosture: ResolvedPosture
  ): LosQueryResult {
    return this.coverLens.checkLOS(sx, sy, sz, tx, tz, targetHeightBase, targetPosture);
  }

  computeCoverLens(
    originX: number,
    originZ: number,
    size: number,
    resolution: number,
    enemyObservers: { x: number; y: number; z: number; range: number }[]
  ): CoverLensData {
    return this.coverLens.computeCoverLens(originX, originZ, size, resolution, enemyObservers);
  }

  getCoverSlotById(id: number): CoverSlot | null {
    return this.cover.getSlotById(id);
  }

  findBestCover(
    x: number,
    z: number,
    threatX: number,
    threatZ: number,
    maxRadius: number,
    soldierId: number,
    preferOverhead = false
  ): CoverSlot | null {
    return this.cover.findBestCover(x, z, threatX, threatZ, maxRadius, soldierId, preferOverhead);
  }

  claimCoverSlot(slotId: number, soldierId: number): boolean {
    return this.cover.claimSlot(slotId, soldierId);
  }

  releaseCoverSlot(slotId: number, soldierId: number): void {
    this.cover.releaseSlot(slotId, soldierId);
  }

  getAllCoverSlots(): CoverSlot[] {
    return this.cover.getAllSlots();
  }

  // Hybrid weighted pathfinding
  addDangerHeat(x: number, z: number, amount: number): void {
    this.pathfinding.addDangerHeat(x, z, amount);
  }

  decayDangerHeat(dt: number): void {
    this.pathfinding.decayDangerHeat(dt);
  }

  findPath(
    startX: number,
    startZ: number,
    goalX: number,
    goalZ: number,
    isVehicle: boolean,
    preferRoad = false
  ): Vec2[] {
    return this.pathfinding.findPath(startX, startZ, goalX, goalZ, isVehicle, preferRoad);
  }

  // Serialization
  serializeEntities(): unknown {
    const payload: SerializedWorldEntities = {
      version: 1,
      heightmap: this.heightmap.serializeEntities(),
      buildings: this.buildings.serialize(),
      trenches: this.trenches.serialize(),
      coverClaims: this.cover.serializeClaims(),
      dangerHeat: this.pathfinding.getDangerHeatSnapshot(),
    };
    return payload;
  }

  deserializeEntities(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const payload = data as Partial<SerializedWorldEntities>;
    if (payload.heightmap) {
      this.heightmap.deserializeEntities(payload.heightmap);
    }
    if (payload.buildings) {
      this.buildings.deserialize(payload.buildings);
    }
    if (payload.trenches) {
      this.trenches.deserialize(payload.trenches);
    }
    this.rebuildDynamicStructures();
    if (payload.coverClaims) {
      this.cover.deserializeClaims(payload.coverClaims);
    }
    this.pathfinding.loadDangerHeatSnapshot(payload.dangerHeat);
    this.markAllChunksDirty();
  }
}

export function createWorldEngine(seed: number): WorldEngine {
  return new WorldEngine(seed);
}
