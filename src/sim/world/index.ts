import { CELL_SIZE, CHUNK_CELLS, CHUNKS_PER_SIDE } from '../constants';
import type {
  BuildingWindowSlot,
  CoverSlot,
  CraterState,
  CoverLensData,
  Faction,
  FortificationKind,
  FortificationState,
  ImpactDecalEvent,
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

export interface DirtyBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface ChunkBounds {
  minCx: number;
  minCz: number;
  maxCx: number;
  maxCz: number;
}

const TREE_BUCKETS_PER_SIDE = 16;
const MAX_IMPACT_DECAL_QUEUE = 256;

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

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

  private structuresDirty = false;
  private coverDirty = false;
  private dirtyStructureBounds: DirtyBounds | null = null;
  private lastDirtyStructureBounds: DirtyBounds | null = null;
  private dirtyChunkBounds: ChunkBounds | null = null;
  private lastDirtyChunkBounds: ChunkBounds | null = null;
  private pendingBuildingBounds: DirtyBounds | null = null;
  private _dynamicRebuildCount = 0;
  private _coverOnlyRebuildCount = 0;
  private impactDecals: ImpactDecalEvent[] = [];

  private readonly treeBucketSize: number;
  private readonly treeBuckets: TreeState[][];
  private readonly rayTreeBuf: TreeState[] = [];
  private useRayTreeBuf = false;
  private treeQueryStamp = 0;
  private treeSeenStamp = new Uint32Array(256);

  constructor(seed: number) {
    const pads = getBuildingFlattenPads();
    this.heightmap = new TerrainHeightmap(seed, pads, (x, z, pad) =>
      OSTKAMM_BUILDINGS.some((b) => isPointInBuildingBox(b, x, z, pad))
    );
    this.gridSize = this.heightmap.gridSize;
    this.cellSize = this.heightmap.cellSize;
    this.mapSize = this.heightmap.mapSize;
    this.dirtyChunkBounds = {
      minCx: 0,
      minCz: 0,
      maxCx: CHUNKS_PER_SIDE - 1,
      maxCz: CHUNKS_PER_SIDE - 1,
    };

    this.treeBucketSize = this.mapSize / TREE_BUCKETS_PER_SIDE;
    this.treeBuckets = new Array(TREE_BUCKETS_PER_SIDE * TREE_BUCKETS_PER_SIDE);
    for (let i = 0; i < this.treeBuckets.length; i++) {
      this.treeBuckets[i] = [];
    }
    this.rebuildTreeBuckets();

    this.buildings = new BuildingSystem(
      (x, z) => this.heightmap.getHeightAt(x, z),
      () => {
        if (this.pendingBuildingBounds) {
          this.markStructuresDirty(
            this.pendingBuildingBounds.minX,
            this.pendingBuildingBounds.minZ,
            this.pendingBuildingBounds.maxX,
            this.pendingBuildingBounds.maxZ
          );
        } else {
          this.markStructuresDirty(0, 0, this.mapSize, this.mapSize);
        }
      }
    );

    this.trenches = new TrenchSystem(
      this.heightmap,
      (x, z, pad) => this.buildings.isInsideIntactBuilding(x, z, pad),
      () => this.markStructuresDirty(0, 0, this.mapSize, this.mapSize),
      (minGx, minGz, maxGx, maxGz) => this.expandDirtyChunkRect(minGx, minGz, maxGx, maxGz)
    );

    this.cover = new CoverSystem(this.heightmap);
    this.coverLens = new CoverLensSystem(
      this.heightmap,
      () => (this.useRayTreeBuf ? this.rayTreeBuf : this.heightmap.trees),
      () => this.buildings.getBuildings()
    );
    this.pathfinding = new PathfindingSystem(
      this.heightmap,
      () => this.buildings.getBuildings(),
      () => this.trenches.getFortifications()
    );

    this.rebuildDynamicStructures();
    this._dynamicRebuildCount = 0;
    this._coverOnlyRebuildCount = 0;
  }

  get dynamicRebuildCount(): number {
    return this._dynamicRebuildCount;
  }

  get coverOnlyRebuildCount(): number {
    return this._coverOnlyRebuildCount;
  }

  getDirtyStructureBounds(): DirtyBounds | null {
    return this.dirtyStructureBounds ? { ...this.dirtyStructureBounds } : null;
  }

  getLastDirtyStructureBounds(): DirtyBounds | null {
    return this.lastDirtyStructureBounds ? { ...this.lastDirtyStructureBounds } : null;
  }

  getDirtyChunkBounds(): ChunkBounds | null {
    return this.dirtyChunkBounds ? { ...this.dirtyChunkBounds } : null;
  }

  getLastDirtyChunkBounds(): ChunkBounds | null {
    return this.lastDirtyChunkBounds ? { ...this.lastDirtyChunkBounds } : null;
  }

  pushImpactDecal(event: ImpactDecalEvent): void {
    if (this.impactDecals.length >= MAX_IMPACT_DECAL_QUEUE) {
      this.impactDecals.shift();
    }
    this.impactDecals.push(event);
  }

  drainImpactDecals(): ImpactDecalEvent[] {
    if (this.impactDecals.length === 0) return [];
    const out = this.impactDecals;
    this.impactDecals = [];
    return out;
  }

  private expandDirtyStructureBounds(minX: number, minZ: number, maxX: number, maxZ: number): void {
    if (!this.dirtyStructureBounds) {
      this.dirtyStructureBounds = { minX, minZ, maxX, maxZ };
    } else {
      if (minX < this.dirtyStructureBounds.minX) this.dirtyStructureBounds.minX = minX;
      if (minZ < this.dirtyStructureBounds.minZ) this.dirtyStructureBounds.minZ = minZ;
      if (maxX > this.dirtyStructureBounds.maxX) this.dirtyStructureBounds.maxX = maxX;
      if (maxZ > this.dirtyStructureBounds.maxZ) this.dirtyStructureBounds.maxZ = maxZ;
    }
  }

  private markStructuresDirty(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.structuresDirty = true;
    this.expandDirtyStructureBounds(minX, minZ, maxX, maxZ);
  }

  private markCoverDirty(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.coverDirty = true;
    this.expandDirtyStructureBounds(minX, minZ, maxX, maxZ);
  }

  private expandDirtyChunkRect(minGx: number, minGz: number, maxGx: number, maxGz: number): void {
    const minCx = clampInt(Math.floor(minGx / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const maxCx = clampInt(Math.floor(maxGx / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const minCz = clampInt(Math.floor(minGz / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const maxCz = clampInt(Math.floor(maxGz / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    if (!this.dirtyChunkBounds) {
      this.dirtyChunkBounds = { minCx, minCz, maxCx, maxCz };
    } else {
      if (minCx < this.dirtyChunkBounds.minCx) this.dirtyChunkBounds.minCx = minCx;
      if (minCz < this.dirtyChunkBounds.minCz) this.dirtyChunkBounds.minCz = minCz;
      if (maxCx > this.dirtyChunkBounds.maxCx) this.dirtyChunkBounds.maxCx = maxCx;
      if (maxCz > this.dirtyChunkBounds.maxCz) this.dirtyChunkBounds.maxCz = maxCz;
    }
  }

  private treeBucketCoord(v: number): number {
    return clampInt(Math.floor(v / this.treeBucketSize), 0, TREE_BUCKETS_PER_SIDE - 1);
  }

  private insertTreeIntoBuckets(t: TreeState): void {
    if (!t.standing) return;
    // Pad covers ray cylinder hit radius (1.1 * radius) plus DDA corner grazing margin.
    const pad = t.radius * 1.1 + 0.2;
    const minBx = this.treeBucketCoord(t.x - pad);
    const maxBx = this.treeBucketCoord(t.x + pad);
    const minBz = this.treeBucketCoord(t.z - pad);
    const maxBz = this.treeBucketCoord(t.z + pad);
    for (let bz = minBz; bz <= maxBz; bz++) {
      const row = bz * TREE_BUCKETS_PER_SIDE;
      for (let bx = minBx; bx <= maxBx; bx++) {
        this.treeBuckets[row + bx].push(t);
      }
    }
  }

  private removeTreeFromBuckets(t: TreeState): void {
    const pad = t.radius * 1.1 + 0.2;
    const minBx = this.treeBucketCoord(t.x - pad);
    const maxBx = this.treeBucketCoord(t.x + pad);
    const minBz = this.treeBucketCoord(t.z - pad);
    const maxBz = this.treeBucketCoord(t.z + pad);
    for (let bz = minBz; bz <= maxBz; bz++) {
      const row = bz * TREE_BUCKETS_PER_SIDE;
      for (let bx = minBx; bx <= maxBx; bx++) {
        const bucket = this.treeBuckets[row + bx];
        const idx = bucket.indexOf(t);
        if (idx !== -1) {
          bucket[idx] = bucket[bucket.length - 1];
          bucket.pop();
        }
      }
    }
  }

  private rebuildTreeBuckets(): void {
    for (let i = 0; i < this.treeBuckets.length; i++) {
      this.treeBuckets[i].length = 0;
    }
    const trees = this.heightmap.trees;
    for (let i = 0; i < trees.length; i++) {
      this.insertTreeIntoBuckets(trees[i]);
    }
  }

  private nextTreeQueryStamp(): number {
    this.treeQueryStamp = (this.treeQueryStamp + 1) >>> 0;
    if (this.treeQueryStamp === 0) {
      this.treeSeenStamp.fill(0);
      this.treeQueryStamp = 1;
    }
    return this.treeQueryStamp;
  }

  private markTreeSeen(id: number, stamp: number): boolean {
    if (id >= this.treeSeenStamp.length) {
      const next = new Uint32Array(Math.max(this.treeSeenStamp.length * 2, id + 64));
      next.set(this.treeSeenStamp);
      this.treeSeenStamp = next;
    }
    if (this.treeSeenStamp[id] === stamp) return false;
    this.treeSeenStamp[id] = stamp;
    return true;
  }

  queryStandingTreesInRect(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    out: TreeState[] = []
  ): TreeState[] {
    out.length = 0;
    const minBx = this.treeBucketCoord(minX);
    const maxBx = this.treeBucketCoord(maxX);
    const minBz = this.treeBucketCoord(minZ);
    const maxBz = this.treeBucketCoord(maxZ);
    if (minBx === maxBx && minBz === maxBz) {
      const bucket = this.treeBuckets[minBz * TREE_BUCKETS_PER_SIDE + minBx];
      for (let i = 0; i < bucket.length; i++) {
        const t = bucket[i];
        if (t.standing && t.x >= minX && t.x <= maxX && t.z >= minZ && t.z <= maxZ) {
          out.push(t);
        }
      }
      return out;
    }
    const stamp = this.nextTreeQueryStamp();
    for (let bz = minBz; bz <= maxBz; bz++) {
      const row = bz * TREE_BUCKETS_PER_SIDE;
      for (let bx = minBx; bx <= maxBx; bx++) {
        const bucket = this.treeBuckets[row + bx];
        for (let i = 0; i < bucket.length; i++) {
          const t = bucket[i];
          if (t.standing && this.markTreeSeen(t.id, stamp) && t.x >= minX && t.x <= maxX && t.z >= minZ && t.z <= maxZ) {
            out.push(t);
          }
        }
      }
    }
    return out;
  }

  findNearestStandingTree(x: number, z: number, maxRadius: number): TreeState | null {
    const candidates = this.queryStandingTreesInRect(
      x - maxRadius,
      z - maxRadius,
      x + maxRadius,
      z + maxRadius
    );
    let best: TreeState | null = null;
    let bestDistSq = maxRadius * maxRadius;
    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      const dx = t.x - x;
      const dz = t.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = t;
      }
    }
    return best;
  }

  private collectTreesAlongSegment(
    sx: number,
    sz: number,
    tx: number,
    tz: number,
    out: TreeState[]
  ): void {
    out.length = 0;
    const inv = 1 / this.treeBucketSize;
    const maxCoord = TREE_BUCKETS_PER_SIDE - 0.0001;
    const x0 = Math.max(0.0001, Math.min(maxCoord, sx * inv));
    const z0 = Math.max(0.0001, Math.min(maxCoord, sz * inv));
    const x1 = Math.max(0.0001, Math.min(maxCoord, tx * inv));
    const z1 = Math.max(0.0001, Math.min(maxCoord, tz * inv));

    let bx = Math.floor(x0);
    let bz = Math.floor(z0);
    const endBx = Math.floor(x1);
    const endBz = Math.floor(z1);

    if (bx === endBx && bz === endBz) {
      const bucket = this.treeBuckets[bz * TREE_BUCKETS_PER_SIDE + bx];
      for (let i = 0; i < bucket.length; i++) {
        out.push(bucket[i]);
      }
      return;
    }

    const rdx = x1 - x0;
    const rdz = z1 - z0;
    const stepX = rdx > 0 ? 1 : rdx < 0 ? -1 : 0;
    const stepZ = rdz > 0 ? 1 : rdz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(1 / rdx) : 1e9;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / rdz) : 1e9;
    let tMaxX = stepX > 0 ? (bx + 1 - x0) * tDeltaX : stepX < 0 ? (x0 - bx) * tDeltaX : 1e9;
    let tMaxZ = stepZ > 0 ? (bz + 1 - z0) * tDeltaZ : stepZ < 0 ? (z0 - bz) * tDeltaZ : 1e9;

    const stamp = this.nextTreeQueryStamp();
    const maxSteps = TREE_BUCKETS_PER_SIDE * 2 + 2;
    for (let step = 0; step < maxSteps; step++) {
      const bucket = this.treeBuckets[bz * TREE_BUCKETS_PER_SIDE + bx];
      for (let i = 0; i < bucket.length; i++) {
        const t = bucket[i];
        if (this.markTreeSeen(t.id, stamp)) {
          out.push(t);
        }
      }
      if (bx === endBx && bz === endBz) break;
      if (tMaxX < tMaxZ) {
        tMaxX += tDeltaX;
        bx += stepX;
      } else {
        tMaxZ += tDeltaZ;
        bz += stepZ;
      }
      if (bx < 0 || bx >= TREE_BUCKETS_PER_SIDE || bz < 0 || bz >= TREE_BUCKETS_PER_SIDE) break;
    }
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
    this._dynamicRebuildCount += 1;
  }

  /** Flushes queued cover/navgrid rebuilds at most once per simulation tick. */
  flushDynamicStructures(): boolean {
    if (!this.structuresDirty && !this.coverDirty) return false;
    this.lastDirtyStructureBounds = this.dirtyStructureBounds ? { ...this.dirtyStructureBounds } : null;
    this.dirtyStructureBounds = null;
    if (this.structuresDirty) {
      this.structuresDirty = false;
      this.coverDirty = false;
      this.rebuildDynamicStructures();
      return true;
    }
    this.coverDirty = false;
    this.rebuildCoverOnly();
    this._coverOnlyRebuildCount += 1;
    return true;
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
    this.dirtyChunkBounds = {
      minCx: 0,
      minCz: 0,
      maxCx: CHUNKS_PER_SIDE - 1,
      maxCz: CHUNKS_PER_SIDE - 1,
    };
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

  // Dirty chunk tracking (16x16 chunks with AABB bounds)
  consumeDirtyChunks(): number[] {
    if (!this.dirtyChunkBounds) {
      this.lastDirtyChunkBounds = null;
      return [];
    }
    const { minCx, minCz, maxCx, maxCz } = this.dirtyChunkBounds;
    const dirty = this.heightmap.dirtyChunks;
    const result: number[] = [];
    for (let cz = minCz; cz <= maxCz; cz++) {
      const row = cz * CHUNKS_PER_SIDE;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const idx = row + cx;
        if (dirty[idx] !== 0) {
          result.push(idx);
          dirty[idx] = 0;
        }
      }
    }
    this.lastDirtyChunkBounds = { minCx, minCz, maxCx, maxCz };
    this.dirtyChunkBounds = null;
    return result;
  }

  markAllChunksDirty(): void {
    this.heightmap.markAllChunksDirty();
    this.dirtyChunkBounds = {
      minCx: 0,
      minCz: 0,
      maxCx: CHUNKS_PER_SIDE - 1,
      maxCz: CHUNKS_PER_SIDE - 1,
    };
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

  // Dynamic terrain edits (deferred rebuild flushed once per tick via flushDynamicStructures)
  addCrater(x: number, z: number, radius: number, depth: number): CraterState {
    const r = Math.max(1.2, radius);
    const rimOuter = r * 1.4;
    const minGx = Math.floor((x - rimOuter) / CELL_SIZE) - 1;
    const maxGx = Math.ceil((x + rimOuter) / CELL_SIZE) + 1;
    const minGz = Math.floor((z - rimOuter) / CELL_SIZE) - 1;
    const maxGz = Math.ceil((z + rimOuter) / CELL_SIZE) + 1;
    const crater = this.heightmap.addCrater(x, z, radius, depth);
    this.expandDirtyChunkRect(minGx, minGz, maxGx, maxGz);
    this.markStructuresDirty(x - rimOuter, z - rimOuter, x + rimOuter, z + rimOuter);
    return crater;
  }

  knockDownTreesInRadius(x: number, z: number, radius: number): number {
    const rSq = radius * radius;
    const candidates = this.queryStandingTreesInRect(
      x - radius,
      z - radius,
      x + radius,
      z + radius
    );
    let count = 0;
    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      if (!t.standing) continue;
      const dx = t.x - x;
      const dz = t.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= rSq) {
        t.standing = false;
        t.fallAngle = Math.PI * 0.48;
        if (dSq > 0.04) {
          t.fallDir = Math.atan2(dz, dx);
        }
        this.removeTreeFromBuckets(t);
        count++;
      }
    }
    if (count > 0) {
      this.markCoverDirty(x - radius, z - radius, x + radius, z + radius);
    }
    return count;
  }

  addWreck(kind: WreckState['kind'], x: number, z: number, facing: number): WreckState {
    const wreck = this.heightmap.addWreck(kind, x, z, facing);
    this.markCoverDirty(x - 4, z - 4, x + 4, z + 4);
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
    const b = this.buildings.getBuildingById(buildingId);
    if (b) {
      const r = Math.hypot(b.width, b.depth) * 0.5 + 1.5;
      this.pendingBuildingBounds = { minX: b.x - r, minZ: b.z - r, maxX: b.x + r, maxZ: b.z + r };
    }
    try {
      return this.buildings.damageBuilding(buildingId, damage);
    } finally {
      this.pendingBuildingBounds = null;
    }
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
    this.collectTreesAlongSegment(sx, sz, tx, tz, this.rayTreeBuf);
    this.useRayTreeBuf = true;
    try {
      return this.coverLens.checkLOS(sx, sy, sz, tx, tz, targetHeightBase, targetPosture);
    } finally {
      this.useRayTreeBuf = false;
    }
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
    if (this.structuresDirty || this.coverDirty) {
      this.flushDynamicStructures();
    }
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
    this.rebuildTreeBuckets();
    this.impactDecals.length = 0;
    this.structuresDirty = false;
    this.coverDirty = false;
    this.dirtyStructureBounds = null;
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

export function recordImpactDecal(world: IWorldEngine, event: ImpactDecalEvent): void {
  if (world instanceof WorldEngine) {
    world.pushImpactDecal(event);
  }
}

export function drainWorldImpactDecals(world: IWorldEngine): ImpactDecalEvent[] {
  return world instanceof WorldEngine ? world.drainImpactDecals() : [];
}

export function flushWorldDynamicStructures(world: IWorldEngine): boolean {
  return world instanceof WorldEngine ? world.flushDynamicStructures() : false;
}
