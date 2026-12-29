import { CELL_SIZE, CHUNK_CELLS, CHUNKS_PER_SIDE, GRID_SIZE, MAP_SIZE } from '../constants';
import { SeededPRNG } from '../prng';
import type { CraterState, TerrainSurface, TreeState, Vec2, WreckState } from '../types';
import type { BuildingPad } from './buildings';

export const SURFACE_CODE = {
  GRASS: 0,
  RIDGE: 1,
  ROAD: 2,
  TRENCH: 3,
  CRATER: 4,
  MUD: 5,
  WATER: 6,
} as const;

export const SURFACE_NAMES: readonly TerrainSurface[] = [
  'GRASS',
  'RIDGE',
  'ROAD',
  'TRENCH',
  'CRATER',
  'MUD',
  'WATER',
];

export const ROAD_HALF_WIDTH = 3.65;
export const ROAD_CORE_HALF_WIDTH = 2.65;
export const ROAD_GRADE_HALF_WIDTH = 5.4;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Minimum squared distance from point (px, pz) to segment (ax, az)-(bx, bz), returning { distSq, t }. */
export function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { distSq: number; t: number; cx: number; cz: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  let t = 0;
  if (lenSq > 1e-8) {
    t = clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1);
  }
  const cx = ax + abx * t;
  const cz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return { distSq: dx * dx + dz * dz, t, cx, cz };
}

/** Smooth 2D value noise seeded deterministically from SeededPRNG. */
class ValueNoise2D {
  private perm: Uint8Array;

  constructor(prng: SeededPRNG) {
    this.perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = prng.int(0, i);
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
    }
  }

  private hash(ix: number, iz: number): number {
    const h = this.perm[(this.perm[ix & 255] + (iz & 255)) & 255];
    return (h / 255) * 2 - 1;
  }

  noise(x: number, z: number): number {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const u = fx * fx * (3 - 2 * fx);
    const v = fz * fz * (3 - 2 * fz);

    const a = this.hash(ix, iz);
    const b = this.hash(ix + 1, iz);
    const c = this.hash(ix, iz + 1);
    const d = this.hash(ix + 1, iz + 1);

    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  fbm(x: number, z: number, octaves: number): number {
    let val = 0;
    let amp = 0.5;
    let freq = 1.0;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      val += this.noise(x * freq, z * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.02;
    }
    return val / norm;
  }
}

export interface SerializedHeightmapEntities {
  trees: TreeState[];
  craters: CraterState[];
  wrecks: WreckState[];
  nextTreeId: number;
  nextCraterId: number;
  nextWreckId: number;
}

export class TerrainHeightmap {
  readonly gridSize = GRID_SIZE;
  readonly cellSize = CELL_SIZE;
  readonly mapSize = MAP_SIZE;

  readonly heights: Float32Array;
  readonly baseHeights: Float32Array;
  readonly surface: Uint8Array;
  readonly roadMask: Uint8Array; // 1 = road shoulder/surface, 2 = paved road core
  readonly dirtyChunks: Uint8Array;

  readonly roadPolylines: Vec2[][];
  readonly depots: { WEST: Vec2; EAST: Vec2 };

  trees: TreeState[] = [];
  craters: CraterState[] = [];
  wrecks: WreckState[] = [];
  private nextTreeId = 1;
  private nextCraterId = 1;
  private nextWreckId = 1;

  constructor(
    seed: number,
    buildingPads: BuildingPad[],
    isInsideBuilding: (x: number, z: number, pad: number) => boolean
  ) {
    const total = GRID_SIZE * GRID_SIZE;
    this.heights = new Float32Array(total);
    this.baseHeights = new Float32Array(total);
    this.surface = new Uint8Array(total);
    this.roadMask = new Uint8Array(total);
    this.dirtyChunks = new Uint8Array(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE);

    this.depots = {
      WEST: { x: 14, z: 192 },
      EAST: { x: 370, z: 192 },
    };

    // Main East-West supply highway + North/South curved ridge spurs
    this.roadPolylines = [
      [
        { x: 14, z: 192 },
        { x: 52, z: 192 },
        { x: 98, z: 190 },
        { x: 146, z: 194 },
        { x: 192, z: 192 },
        { x: 238, z: 190 },
        { x: 286, z: 194 },
        { x: 332, z: 192 },
        { x: 370, z: 192 },
      ],
      [
        { x: 192, z: 192 },
        { x: 191, z: 162 },
        { x: 186, z: 134 },
        { x: 185, z: 110 },
        { x: 192, z: 86 },
      ],
      [
        { x: 192, z: 192 },
        { x: 193, z: 222 },
        { x: 198, z: 250 },
        { x: 199, z: 274 },
        { x: 192, z: 298 },
      ],
    ];

    const prng = new SeededPRNG(seed ^ 0x4f53544b); // 'OSTK'
    this.generateOstkamm(prng, buildingPads);
    this.spawnHedgerowTrees(prng, isInsideBuilding);
    this.markAllChunksDirty();
  }

  private sampleBaseProceduralHeight(x: number, z: number, noise: ValueNoise2D): number {
    // Base gentle undulating plains
    let h = 2.0;

    // Slight sway along the central ridge crest (~192)
    const crestX = 192 + Math.sin(z * 0.022) * 5.5 + noise.noise(0.15, z * 0.015) * 4.0;
    const dx = x - crestX;

    // Main central defensive ridge ("Ostkamm")
    const ridgeSigma = 56;
    const ridgeBell = Math.exp(-(dx * dx) / (2 * ridgeSigma * ridgeSigma));

    // North/South saddle passes at Flag A (z=86) and Flag C (z=298)
    const saddleA = Math.exp(-((z - 86) * (z - 86)) / (2 * 26 * 26));
    const saddleC = Math.exp(-((z - 298) * (z - 298)) / (2 * 26 * 26));
    // Commanding ridge knobs between B and A/C
    const knobN = Math.exp(-((z - 140) * (z - 140)) / (2 * 22 * 22));
    const knobS = Math.exp(-((z - 244) * (z - 244)) / (2 * 22 * 22));

    const ridgeAmp = 7.4 - 2.3 * saddleA - 2.1 * saddleC + 2.6 * knobN + 2.4 * knobS;
    h += ridgeBell * ridgeAmp;

    // Reverse-slope dead-ground pockets behind both west and east crests
    const westPocket =
      Math.exp(-((x - (crestX - 24)) * (x - (crestX - 24))) / (2 * 14 * 14)) *
      (0.55 + 0.45 * Math.sin(z * 0.045 + 0.8));
    const eastPocket =
      Math.exp(-((x - (crestX + 24)) * (x - (crestX + 24))) / (2 * 14 * 14)) *
      (0.55 + 0.45 * Math.cos(z * 0.045 - 0.5));
    const midMask = smoothstep(24, 64, z) * (1 - smoothstep(320, 360, z));
    h -= (westPocket + eastPocket) * 1.55 * midMask;

    // Rolling approach valleys on west (x=40..145) and east (x=240..345)
    const westValleyMask = smoothstep(30, 62, x) * (1 - smoothstep(126, 160, x));
    const eastValleyMask = smoothstep(224, 258, x) * (1 - smoothstep(322, 354, x));
    const valleyRolls =
      Math.sin(x * 0.055) * 0.85 +
      Math.cos(z * 0.042 + x * 0.015) * 0.95 +
      noise.fbm(x * 0.025, z * 0.025, 3) * 1.8;
    h += (westValleyMask + eastValleyMask) * valleyRolls;

    // Gentle macro terrain micro-relief across whole map
    h += noise.fbm(x * 0.018 + 11.3, z * 0.018 - 7.1, 3) * 1.35;

    // Low mud basins in far flanking draws (off main road lanes)
    const mudBasinNW = Math.exp(-(((x - 112) * (x - 112)) / (2 * 16 * 16) + ((z - 104) * (z - 104)) / (2 * 18 * 18)));
    const mudBasinSE = Math.exp(-(((x - 274) * (x - 274)) / (2 * 16 * 16) + ((z - 280) * (z - 280)) / (2 * 18 * 18)));
    h -= (mudBasinNW + mudBasinSE) * 1.35;

    // Extreme flank shallow ponds in low approach valleys (away from flags/roads/bases)
    const pondN = Math.exp(-(((x - 92) * (x - 92)) / (2 * 10 * 10) + ((z - 46) * (z - 46)) / (2 * 9 * 9)));
    const pondS = Math.exp(-(((x - 292) * (x - 292)) / (2 * 10 * 10) + ((z - 338) * (z - 338)) / (2 * 9 * 9)));
    h -= (pondN + pondS) * 3.4;

    return h;
  }

  private generateOstkamm(prng: SeededPRNG, buildingPads: BuildingPad[]): void {
    const noise = new ValueNoise2D(prng);

    // 1. Base procedural ridge + valley elevation
    for (let gz = 0; gz < GRID_SIZE; gz++) {
      const wz = (gz + 0.5) * CELL_SIZE;
      for (let gx = 0; gx < GRID_SIZE; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        this.heights[gz * GRID_SIZE + gx] = this.sampleBaseProceduralHeight(wx, wz, noise);
      }
    }

    // 2. Flatten tactical pads smoothly: Depots, HQs, Flag A/B/C, and building footprints
    const flattenPads: { x: number; z: number; innerR: number; outerR: number; targetY: number }[] = [
      { x: 14, z: 192, innerR: 12, outerR: 26, targetY: 2.0 },
      { x: 52, z: 192, innerR: 22, outerR: 40, targetY: 2.1 },
      { x: 332, z: 192, innerR: 22, outerR: 40, targetY: 2.1 },
      { x: 370, z: 192, innerR: 12, outerR: 26, targetY: 2.0 },
      { x: 192, z: 192, innerR: 24, outerR: 44, targetY: 7.4 }, // Flag B Village Crossroads
      { x: 192, z: 86, innerR: 14, outerR: 28, targetY: 6.2 },  // Flag A North Saddle
      { x: 192, z: 298, innerR: 14, outerR: 28, targetY: 6.3 }, // Flag C South Saddle
    ];

    for (const bp of buildingPads) {
      const sampleIdx =
        clamp(Math.floor(bp.z / CELL_SIZE), 0, GRID_SIZE - 1) * GRID_SIZE +
        clamp(Math.floor(bp.x / CELL_SIZE), 0, GRID_SIZE - 1);
      flattenPads.push({
        x: bp.x,
        z: bp.z,
        innerR: bp.radius,
        outerR: bp.radius + 9.0,
        targetY: this.heights[sampleIdx],
      });
    }

    for (const pad of flattenPads) {
      const minGx = clamp(Math.floor((pad.x - pad.outerR) / CELL_SIZE), 0, GRID_SIZE - 1);
      const maxGx = clamp(Math.ceil((pad.x + pad.outerR) / CELL_SIZE), 0, GRID_SIZE - 1);
      const minGz = clamp(Math.floor((pad.z - pad.outerR) / CELL_SIZE), 0, GRID_SIZE - 1);
      const maxGz = clamp(Math.ceil((pad.z + pad.outerR) / CELL_SIZE), 0, GRID_SIZE - 1);

      for (let gz = minGz; gz <= maxGz; gz++) {
        const wz = (gz + 0.5) * CELL_SIZE;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const wx = (gx + 0.5) * CELL_SIZE;
          const d = Math.hypot(wx - pad.x, wz - pad.z);
          if (d >= pad.outerR) continue;
          const blend = 1 - smoothstep(pad.innerR, pad.outerR, d);
          const idx = gz * GRID_SIZE + gx;
          this.heights[idx] = this.heights[idx] + (pad.targetY - this.heights[idx]) * blend;
        }
      }
    }

    // 3. Carve & grade smooth road polylines (1.0 full flattening across <= 3.65m + smooth Hermite taper to 5.4m)
    const gradeHalf = ROAD_GRADE_HALF_WIDTH;
    const preRoadSegs: {
      ax: number;
      az: number;
      bx: number;
      bz: number;
      ya: number;
      yb: number;
    }[] = [];
    for (const poly of this.roadPolylines) {
      for (let s = 0; s < poly.length - 1; s++) {
        const a = poly[s];
        const b = poly[s + 1];
        preRoadSegs.push({
          ax: a.x,
          az: a.z,
          bx: b.x,
          bz: b.z,
          ya: this.getHeightAt(a.x, a.z),
          yb: this.getHeightAt(b.x, b.z),
        });
      }
    }

    const bestRoadDist = new Float32Array(GRID_SIZE * GRID_SIZE);
    bestRoadDist.fill(Infinity);
    const bestRoadTargetY = new Float32Array(GRID_SIZE * GRID_SIZE);

    for (const seg of preRoadSegs) {
      const minGx = clamp(Math.floor((Math.min(seg.ax, seg.bx) - gradeHalf) / CELL_SIZE), 0, GRID_SIZE - 1);
      const maxGx = clamp(Math.ceil((Math.max(seg.ax, seg.bx) + gradeHalf) / CELL_SIZE), 0, GRID_SIZE - 1);
      const minGz = clamp(Math.floor((Math.min(seg.az, seg.bz) - gradeHalf) / CELL_SIZE), 0, GRID_SIZE - 1);
      const maxGz = clamp(Math.ceil((Math.max(seg.az, seg.bz) + gradeHalf) / CELL_SIZE), 0, GRID_SIZE - 1);

      for (let gz = minGz; gz <= maxGz; gz++) {
        const wz = (gz + 0.5) * CELL_SIZE;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const wx = (gx + 0.5) * CELL_SIZE;
          const res = pointToSegmentDistSq(wx, wz, seg.ax, seg.az, seg.bx, seg.bz);
          const dist = Math.sqrt(res.distSq);
          if (dist > gradeHalf) continue;
          const idx = gz * GRID_SIZE + gx;
          if (dist < bestRoadDist[idx]) {
            bestRoadDist[idx] = dist;
            bestRoadTargetY[idx] = seg.ya + (seg.yb - seg.ya) * res.t;
          }
          if (dist <= ROAD_CORE_HALF_WIDTH) {
            this.roadMask[idx] = 2;
          } else if (dist <= ROAD_HALF_WIDTH && this.roadMask[idx] < 1) {
            this.roadMask[idx] = 1;
          }
        }
      }
    }

    // Pad flat cell-center plateau by half a grid cell so bilinear getHeightAt() stays 100% flat across <= 3.65m
    const flatHalf = ROAD_HALF_WIDTH + CELL_SIZE * 0.5;
    for (let idx = 0; idx < this.heights.length; idx++) {
      const dist = bestRoadDist[idx];
      if (dist > gradeHalf) continue;
      const blend = dist <= flatHalf ? 1.0 : 1.0 - smoothstep(flatHalf, gradeHalf, dist);
      this.heights[idx] = this.heights[idx] + (bestRoadTargetY[idx] - this.heights[idx]) * blend;
    }

    // 3b. Grade Flag B crossroads center (192, 192) as a dead-flat plaza (radius ~10.5m) so overlapping roads never fight
    const plazaX = 192;
    const plazaZ = 192;
    const plazaInnerR = 10.5;
    const plazaOuterR = 16.5;
    const plazaY = 7.4;
    const pMinGx = clamp(Math.floor((plazaX - plazaOuterR) / CELL_SIZE), 0, GRID_SIZE - 1);
    const pMaxGx = clamp(Math.ceil((plazaX + plazaOuterR) / CELL_SIZE), 0, GRID_SIZE - 1);
    const pMinGz = clamp(Math.floor((plazaZ - plazaOuterR) / CELL_SIZE), 0, GRID_SIZE - 1);
    const pMaxGz = clamp(Math.ceil((plazaZ + plazaOuterR) / CELL_SIZE), 0, GRID_SIZE - 1);

    for (let gz = pMinGz; gz <= pMaxGz; gz++) {
      const wz = (gz + 0.5) * CELL_SIZE;
      for (let gx = pMinGx; gx <= pMaxGx; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        const d = Math.hypot(wx - plazaX, wz - plazaZ);
        if (d >= plazaOuterR) continue;
        const blend = d <= plazaInnerR ? 1.0 : 1.0 - smoothstep(plazaInnerR, plazaOuterR, d);
        const idx = gz * GRID_SIZE + gx;
        this.heights[idx] = this.heights[idx] + (plazaY - this.heights[idx]) * blend;
      }
    }

    // 4. Freeze baseHeights & assign initial surface enum
    this.baseHeights.set(this.heights);
    for (let gz = 0; gz < GRID_SIZE; gz++) {
      const wz = (gz + 0.5) * CELL_SIZE;
      for (let gx = 0; gx < GRID_SIZE; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        const idx = gz * GRID_SIZE + gx;
        const h = this.heights[idx];

        if (this.roadMask[idx] > 0) {
          this.surface[idx] = SURFACE_CODE.ROAD;
        } else if (
          h < 0.65 &&
          (Math.hypot(wx - 92, wz - 46) < 14 || Math.hypot(wx - 292, wz - 338) < 14)
        ) {
          this.surface[idx] = SURFACE_CODE.WATER;
        } else if (
          Math.hypot(wx - 112, wz - 104) < 16 ||
          Math.hypot(wx - 274, wz - 280) < 16
        ) {
          this.surface[idx] = SURFACE_CODE.MUD;
        } else if (h >= 5.2) {
          this.surface[idx] = SURFACE_CODE.RIDGE;
        } else {
          this.surface[idx] = SURFACE_CODE.GRASS;
        }
      }
    }
  }

  private spawnHedgerowTrees(
    prng: SeededPRNG,
    isInsideBuilding: (x: number, z: number, pad: number) => boolean
  ): void {
    // Tactical hedgerows & woodlines along approach flanks and ridge shoulders
    const lines: { x1: number; z1: number; x2: number; z2: number; count: number; jitter: number }[] = [
      // Western valley hedgerows
      { x1: 86, z1: 120, x2: 112, z2: 170, count: 9, jitter: 4.0 },
      { x1: 92, z1: 215, x2: 122, z2: 268, count: 9, jitter: 4.5 },
      { x1: 132, z1: 72, x2: 158, z2: 102, count: 8, jitter: 4.5 },
      { x1: 128, z1: 280, x2: 158, z2: 318, count: 8, jitter: 4.5 },
      // Central ridge woodline pockets (reverse-slope cover!)
      { x1: 162, z1: 140, x2: 176, z2: 156, count: 6, jitter: 3.5 },
      { x1: 208, z1: 134, x2: 222, z2: 156, count: 7, jitter: 3.5 },
      { x1: 160, z1: 230, x2: 178, z2: 250, count: 6, jitter: 3.5 },
      { x1: 206, z1: 228, x2: 224, z2: 250, count: 7, jitter: 3.5 },
      // Eastern valley hedgerows
      { x1: 268, z1: 118, x2: 296, z2: 168, count: 9, jitter: 4.0 },
      { x1: 262, z1: 216, x2: 292, z2: 270, count: 9, jitter: 4.5 },
      { x1: 228, z1: 68, x2: 258, z2: 104, count: 8, jitter: 4.5 },
      { x1: 228, z1: 286, x2: 258, z2: 320, count: 8, jitter: 4.5 },
    ];

    const TARGET_MIN = 80;
    const TARGET_MAX = 104;

    const canPlaceTree = (x: number, z: number): boolean => {
      if (x < 14 || x > MAP_SIZE - 14 || z < 14 || z > MAP_SIZE - 14) return false;
      // Clear of HQ pads, Depots, Flags
      if (Math.hypot(x - 14, z - 192) < 17) return false;
      if (Math.hypot(x - 52, z - 192) < 28) return false;
      if (Math.hypot(x - 332, z - 192) < 28) return false;
      if (Math.hypot(x - 370, z - 192) < 17) return false;
      if (Math.hypot(x - 192, z - 192) < 16) return false;
      if (Math.hypot(x - 192, z - 86) < 14) return false;
      if (Math.hypot(x - 192, z - 298) < 14) return false;
      // Clear of roads
      if (this.distanceToRoad(x, z) < ROAD_HALF_WIDTH + 3.8) return false;
      // Clear of world buildings
      if (isInsideBuilding(x, z, 3.6)) return false;
      // Avoid water
      if (this.getSurfaceAt(x, z) === 'WATER') return false;
      // Avoid overlapping other trees
      for (let i = 0; i < this.trees.length; i++) {
        const t = this.trees[i];
        if ((t.x - x) * (t.x - x) + (t.z - z) * (t.z - z) < 3.6 * 3.6) return false;
      }
      return true;
    };

    for (const line of lines) {
      if (this.trees.length >= TARGET_MAX) break;
      for (let i = 0; i < line.count; i++) {
        if (this.trees.length >= TARGET_MAX) break;
        const frac = line.count === 1 ? 0.5 : i / (line.count - 1);
        const tx = line.x1 + (line.x2 - line.x1) * frac + prng.range(-line.jitter, line.jitter);
        const tz = line.z1 + (line.z2 - line.z1) * frac + prng.range(-line.jitter, line.jitter);
        if (!canPlaceTree(tx, tz)) continue;
        this.trees.push({
          id: this.nextTreeId++,
          x: tx,
          y: this.getHeightAt(tx, tz),
          z: tz,
          height: prng.range(7.2, 13.0),
          radius: prng.range(0.55, 0.9),
          standing: true,
          fallAngle: 0,
          fallDir: prng.range(0, Math.PI * 2),
        });
      }
    }

    // Guarantee at least TARGET_MIN trees in flank woodlines if pruning removed many
    let attempts = 0;
    while (this.trees.length < TARGET_MIN && attempts < 200) {
      attempts++;
      const tx = prng.range(76, 308);
      const tz = prng.range(50, 334);
      if (!canPlaceTree(tx, tz)) continue;
      this.trees.push({
        id: this.nextTreeId++,
        x: tx,
        y: this.getHeightAt(tx, tz),
        z: tz,
        height: prng.range(7.0, 12.5),
        radius: prng.range(0.55, 0.88),
        standing: true,
        fallAngle: 0,
        fallDir: prng.range(0, Math.PI * 2),
      });
    }
  }

  distanceToRoad(x: number, z: number): number {
    let bestSq = Infinity;
    for (let p = 0; p < this.roadPolylines.length; p++) {
      const poly = this.roadPolylines[p];
      for (let s = 0; s < poly.length - 1; s++) {
        const res = pointToSegmentDistSq(x, z, poly[s].x, poly[s].z, poly[s + 1].x, poly[s + 1].z);
        if (res.distSq < bestSq) bestSq = res.distSq;
      }
    }
    return Math.sqrt(bestSq);
  }

  isRoadCoreAt(x: number, z: number): boolean {
    const gx = clamp(Math.floor(x / CELL_SIZE), 0, GRID_SIZE - 1);
    const gz = clamp(Math.floor(z / CELL_SIZE), 0, GRID_SIZE - 1);
    return this.roadMask[gz * GRID_SIZE + gx] === 2;
  }

  isRoadAt(x: number, z: number): boolean {
    const gx = clamp(Math.floor(x / CELL_SIZE), 0, GRID_SIZE - 1);
    const gz = clamp(Math.floor(z / CELL_SIZE), 0, GRID_SIZE - 1);
    return this.roadMask[gz * GRID_SIZE + gx] > 0;
  }

  /** Bilinear height sample at world coordinates (x, z). */
  getHeightAt(x: number, z: number): number {
    const u = clamp(x / CELL_SIZE - 0.5, 0, GRID_SIZE - 1.0001);
    const v = clamp(z / CELL_SIZE - 0.5, 0, GRID_SIZE - 1.0001);
    const x0 = Math.floor(u);
    const z0 = Math.floor(v);
    const fx = u - x0;
    const fz = v - z0;
    const row0 = z0 * GRID_SIZE;
    const row1 = (z0 + 1) * GRID_SIZE;
    const h00 = this.heights[row0 + x0];
    const h10 = this.heights[row0 + x0 + 1];
    const h01 = this.heights[row1 + x0];
    const h11 = this.heights[row1 + x0 + 1];
    return (h00 + (h10 - h00) * fx) * (1 - fz) + (h01 + (h11 - h01) * fx) * fz;
  }

  getSlopeAt(x: number, z: number): number {
    const d = CELL_SIZE;
    const hx = this.getHeightAt(x + d, z) - this.getHeightAt(x - d, z);
    const hz = this.getHeightAt(x, z + d) - this.getHeightAt(x, z - d);
    return Math.hypot(hx, hz) / (2 * d);
  }

  getSurfaceAt(x: number, z: number): TerrainSurface {
    const gx = clamp(Math.floor(x / CELL_SIZE), 0, GRID_SIZE - 1);
    const gz = clamp(Math.floor(z / CELL_SIZE), 0, GRID_SIZE - 1);
    const code = this.surface[gz * GRID_SIZE + gx];
    return SURFACE_NAMES[code] ?? 'GRASS';
  }

  getSurfaceCodeAt(x: number, z: number): number {
    const gx = clamp(Math.floor(x / CELL_SIZE), 0, GRID_SIZE - 1);
    const gz = clamp(Math.floor(z / CELL_SIZE), 0, GRID_SIZE - 1);
    return this.surface[gz * GRID_SIZE + gx];
  }

  markDirtyCell(gx: number, gz: number): void {
    const cx = clamp(Math.floor(gx / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const cz = clamp(Math.floor(gz / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    this.dirtyChunks[cz * CHUNKS_PER_SIDE + cx] = 1;
  }

  markDirtyRect(minGx: number, minGz: number, maxGx: number, maxGz: number): void {
    const minCx = clamp(Math.floor(minGx / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const maxCx = clamp(Math.floor(maxGx / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const minCz = clamp(Math.floor(minGz / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    const maxCz = clamp(Math.floor(maxGz / CHUNK_CELLS), 0, CHUNKS_PER_SIDE - 1);
    for (let cz = minCz; cz <= maxCz; cz++) {
      const row = cz * CHUNKS_PER_SIDE;
      for (let cx = minCx; cx <= maxCx; cx++) {
        this.dirtyChunks[row + cx] = 1;
      }
    }
  }

  markDirtyWorldRect(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.markDirtyRect(
      Math.floor(minX / CELL_SIZE) - 1,
      Math.floor(minZ / CELL_SIZE) - 1,
      Math.ceil(maxX / CELL_SIZE) + 1,
      Math.ceil(maxZ / CELL_SIZE) + 1
    );
  }

  consumeDirtyChunks(): number[] {
    const result: number[] = [];
    for (let i = 0; i < this.dirtyChunks.length; i++) {
      if (this.dirtyChunks[i] !== 0) {
        result.push(i);
        this.dirtyChunks[i] = 0;
      }
    }
    return result;
  }

  markAllChunksDirty(): void {
    this.dirtyChunks.fill(1);
  }

  loadRawArrays(heights: number[], baseHeights: number[], surface: number[]): void {
    const len = this.heights.length;
    for (let i = 0; i < len; i++) {
      if (i < heights.length) this.heights[i] = heights[i];
      if (i < baseHeights.length) this.baseHeights[i] = baseHeights[i];
      if (i < surface.length) this.surface[i] = surface[i];
    }
    this.markAllChunksDirty();
  }

  addCrater(x: number, z: number, radius: number, depth: number): CraterState {
    const r = Math.max(1.2, radius);
    const d = Math.max(0.25, depth);
    const rimOuter = r * 1.4;

    const minGx = clamp(Math.floor((x - rimOuter) / CELL_SIZE), 0, GRID_SIZE - 1);
    const maxGx = clamp(Math.ceil((x + rimOuter) / CELL_SIZE), 0, GRID_SIZE - 1);
    const minGz = clamp(Math.floor((z - rimOuter) / CELL_SIZE), 0, GRID_SIZE - 1);
    const maxGz = clamp(Math.ceil((z + rimOuter) / CELL_SIZE), 0, GRID_SIZE - 1);

    for (let gz = minGz; gz <= maxGz; gz++) {
      const wz = (gz + 0.5) * CELL_SIZE;
      for (let gx = minGx; gx <= maxGx; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        const dist = Math.hypot(wx - x, wz - z);
        if (dist > rimOuter) continue;
        const idx = gz * GRID_SIZE + gx;
        const u = dist / r;
        if (u <= 1.0) {
          // Smooth bowl excavation
          const bowl = (1 - u * u) * d;
          this.heights[idx] = this.heights[idx] - bowl;
          if (u <= 0.88) {
            this.surface[idx] = SURFACE_CODE.CRATER;
          }
        } else {
          // Raised blast ejecta rim
          const lipT = (u - 1.0) / 0.4;
          const rim = Math.sin((1 - lipT) * Math.PI * 0.5) * d * 0.16;
          this.heights[idx] = this.heights[idx] + rim;
        }
      }
    }

    this.markDirtyRect(minGx - 1, minGz - 1, maxGx + 1, maxGz + 1);

    const crater: CraterState = {
      id: this.nextCraterId++,
      x,
      z,
      radius: r,
      depth: d,
    };
    this.craters.push(crater);
    return crater;
  }

  knockDownTreesInRadius(x: number, z: number, radius: number): number {
    const rSq = radius * radius;
    let count = 0;
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      if (!t.standing) continue;
      const dx = t.x - x;
      const dz = t.z - z;
      if (dx * dx + dz * dz <= rSq) {
        t.standing = false;
        t.fallAngle = Math.PI * 0.48;
        if (dx * dx + dz * dz > 0.04) {
          t.fallDir = Math.atan2(dz, dx);
        }
        count++;
      }
    }
    return count;
  }

  addWreck(kind: WreckState['kind'], x: number, z: number, facing: number): WreckState {
    const wreck: WreckState = {
      id: this.nextWreckId++,
      kind,
      x,
      y: this.getHeightAt(x, z),
      z,
      facing,
    };
    this.wrecks.push(wreck);
    return wreck;
  }

  serializeEntities(): SerializedHeightmapEntities {
    return {
      trees: this.trees.map((t) => ({ ...t })),
      craters: this.craters.map((c) => ({ ...c })),
      wrecks: this.wrecks.map((w) => ({ ...w })),
      nextTreeId: this.nextTreeId,
      nextCraterId: this.nextCraterId,
      nextWreckId: this.nextWreckId,
    };
  }

  deserializeEntities(data: SerializedHeightmapEntities): void {
    this.trees = data.trees.map((t) => ({ ...t }));
    this.craters = data.craters.map((c) => ({ ...c }));
    this.wrecks = data.wrecks.map((w) => ({ ...w }));
    this.nextTreeId = data.nextTreeId;
    this.nextCraterId = data.nextCraterId;
    this.nextWreckId = data.nextWreckId;
  }
}
