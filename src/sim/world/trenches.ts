import {
  CELL_SIZE,
  FORTIFICATION_SPECS,
  GRID_SIZE,
  MAP_SIZE,
  TRENCH_DEPTH,
  TRENCH_PARAPET_HEIGHT,
  TRENCH_WIDTH_COMMS,
  TRENCH_WIDTH_FIRE,
} from '../constants';
import type {
  Faction,
  FortificationKind,
  FortificationState,
  TrenchSegment,
  TrenchShape,
  TrenchType,
  Vec2,
} from '../types';
import type { TerrainHeightmap } from './heightmap';
import { SURFACE_CODE, pointToSegmentDistSq } from './heightmap';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeVec(x: number, z: number, fallbackX: number, fallbackZ: number): Vec2 {
  const len = Math.hypot(x, z);
  if (len < 1e-5) {
    return { x: fallbackX, z: fallbackZ };
  }
  return { x: x / len, z: z / len };
}

interface RawSegment {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  facingX: number;
  facingZ: number;
}

export interface SerializedTrenchState {
  trenches: TrenchSegment[];
  fortifications: FortificationState[];
  nextTrenchId: number;
  nextFortId: number;
}

const TRENCH_GRID_DIM = 16;
const TRENCH_BUCKET_SIZE = MAP_SIZE / TRENCH_GRID_DIM; // 24m (matches 16x16 chunk grid)

export class TrenchSystem {
  private heightmap: TerrainHeightmap;
  private isInsideBuilding: (x: number, z: number, pad: number) => boolean;
  private onTerrainModified: () => void;
  private onDirtyChunkRect?: (minGx: number, minGz: number, maxGx: number, maxGz: number) => void;

  private trenches: TrenchSegment[] = [];
  private trenchById = new Map<number, TrenchSegment>();
  private buckets: TrenchSegment[][];
  private queryStamp = 0;
  private seenStamp = new Uint32Array(256);
  private fortifications: FortificationState[] = [];
  private nextTrenchId = 1;
  private nextFortId = 1;

  constructor(
    heightmap: TerrainHeightmap,
    isInsideBuilding: (x: number, z: number, pad: number) => boolean,
    onTerrainModified: () => void,
    onDirtyChunkRect?: (minGx: number, minGz: number, maxGx: number, maxGz: number) => void
  ) {
    this.heightmap = heightmap;
    this.isInsideBuilding = isInsideBuilding;
    this.onTerrainModified = onTerrainModified;
    this.onDirtyChunkRect = onDirtyChunkRect;
    this.buckets = new Array(TRENCH_GRID_DIM * TRENCH_GRID_DIM);
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i] = [];
    }
  }

  private bucketCoord(v: number): number {
    const c = Math.floor(v / TRENCH_BUCKET_SIZE);
    return c < 0 ? 0 : c >= TRENCH_GRID_DIM ? TRENCH_GRID_DIM - 1 : c;
  }

  private bucketIndex(x: number, z: number): number {
    return this.bucketCoord(z) * TRENCH_GRID_DIM + this.bucketCoord(x);
  }

  private insertSegmentIntoBuckets(seg: TrenchSegment): void {
    // Covers getTrenchAt (0.65*w + 0.35), damageTrenchInRadius (0.6*w), and anti-FPV canopy (0.75*w + 1.4).
    const pad = seg.width * 0.75 + 1.5;
    const minBx = this.bucketCoord(Math.min(seg.x1, seg.x2) - pad);
    const maxBx = this.bucketCoord(Math.max(seg.x1, seg.x2) + pad);
    const minBz = this.bucketCoord(Math.min(seg.z1, seg.z2) - pad);
    const maxBz = this.bucketCoord(Math.max(seg.z1, seg.z2) + pad);
    for (let bz = minBz; bz <= maxBz; bz++) {
      const row = bz * TRENCH_GRID_DIM;
      for (let bx = minBx; bx <= maxBx; bx++) {
        this.buckets[row + bx].push(seg);
      }
    }
  }

  private rebuildBuckets(): void {
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i].length = 0;
    }
    for (let i = 0; i < this.trenches.length; i++) {
      this.insertSegmentIntoBuckets(this.trenches[i]);
    }
  }

  private nextQueryStamp(): number {
    this.queryStamp = (this.queryStamp + 1) >>> 0;
    if (this.queryStamp === 0) {
      this.seenStamp.fill(0);
      this.queryStamp = 1;
    }
    return this.queryStamp;
  }

  private markSeen(id: number, stamp: number): boolean {
    if (id >= this.seenStamp.length) {
      const next = new Uint32Array(Math.max(this.seenStamp.length * 2, id + 64));
      next.set(this.seenStamp);
      this.seenStamp = next;
    }
    if (this.seenStamp[id] === stamp) return false;
    this.seenStamp[id] = stamp;
    return true;
  }

  private forEachSegmentInRect(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    visitor: (seg: TrenchSegment) => void
  ): void {
    const minBx = this.bucketCoord(minX);
    const maxBx = this.bucketCoord(maxX);
    const minBz = this.bucketCoord(minZ);
    const maxBz = this.bucketCoord(maxZ);
    if (minBx === maxBx && minBz === maxBz) {
      const bucket = this.buckets[minBz * TRENCH_GRID_DIM + minBx];
      for (let i = 0; i < bucket.length; i++) {
        visitor(bucket[i]);
      }
      return;
    }
    const stamp = this.nextQueryStamp();
    for (let bz = minBz; bz <= maxBz; bz++) {
      const row = bz * TRENCH_GRID_DIM;
      for (let bx = minBx; bx <= maxBx; bx++) {
        const bucket = this.buckets[row + bx];
        for (let i = 0; i < bucket.length; i++) {
          const seg = bucket[i];
          if (this.markSeen(seg.id, stamp)) {
            visitor(seg);
          }
        }
      }
    }
  }

  getTrenches(): TrenchSegment[] {
    return this.trenches;
  }

  getFortifications(): FortificationState[] {
    return this.fortifications;
  }

  isInsideBarbedWire(x: number, z: number): boolean {
    for (let i = 0; i < this.fortifications.length; i++) {
      const f = this.fortifications[i];
      if (!f.alive || !f.complete || f.kind !== 'BARBED_WIRE') continue;
      const dx = x - f.x;
      const dz = z - f.z;
      if (dx * dx + dz * dz <= f.radius * f.radius) return true;
    }
    return false;
  }

  getTrenchAt(x: number, z: number): TrenchSegment | null {
    const bucket = this.buckets[this.bucketIndex(x, z)];
    let best: TrenchSegment | null = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < bucket.length; i++) {
      const seg = bucket[i];
      if (seg.progress < 0.25) continue;
      const hitRadius = seg.width * 0.65 + 0.35;
      const res = pointToSegmentDistSq(x, z, seg.x1, seg.z1, seg.x2, seg.z2);
      if (res.distSq <= hitRadius * hitRadius && res.distSq < bestDistSq) {
        bestDistSq = res.distSq;
        best = seg;
      }
    }
    return best;
  }

  private buildShapeSegments(
    points: Vec2[],
    shape: TrenchShape,
    facingX: number,
    facingZ: number,
    fallbackDirX: number
  ): RawSegment[] {
    if (points.length === 0) return [];
    const face = normalizeVec(facingX, facingZ, fallbackDirX, 0);

    if (shape === 'RING') {
      const out: RawSegment[] = [];
      let vertices: Vec2[];
      if (points.length >= 3) {
        vertices = points.map((p) => ({
          x: clamp(p.x, 4, MAP_SIZE - 4),
          z: clamp(p.z, 4, MAP_SIZE - 4),
        }));
      } else {
        const cx = clamp(points[0].x, 10, MAP_SIZE - 10);
        const cz = clamp(points[0].z, 10, MAP_SIZE - 10);
        const r =
          points.length >= 2
            ? clamp(Math.hypot(points[1].x - cx, points[1].z - cz), 5.5, 22)
            : 8.5;
        const sides = r >= 12 ? 10 : 8;
        vertices = [];
        for (let i = 0; i < sides; i++) {
          const ang = (i / sides) * Math.PI * 2;
          vertices.push({
            x: clamp(cx + Math.cos(ang) * r, 4, MAP_SIZE - 4),
            z: clamp(cz + Math.sin(ang) * r, 4, MAP_SIZE - 4),
          });
        }
      }
      // Centroid for outward facing normals
      let avgX = 0;
      let avgZ = 0;
      for (const v of vertices) {
        avgX += v.x;
        avgZ += v.z;
      }
      avgX /= vertices.length;
      avgZ /= vertices.length;
      for (let i = 0; i < vertices.length; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % vertices.length];
        const mx = (a.x + b.x) * 0.5;
        const mz = (a.z + b.z) * 0.5;
        const n = normalizeVec(mx - avgX, mz - avgZ, face.x, face.z);
        out.push({ x1: a.x, z1: a.z, x2: b.x, z2: b.z, facingX: n.x, facingZ: n.z });
      }
      return out;
    }

    if (points.length < 2) {
      // Single click creates a short 7m tactical fighting bay perpendicular to facing
      const perpX = -face.z;
      const perpZ = face.x;
      const c = points[0];
      return [
        {
          x1: clamp(c.x - perpX * 3.5, 4, MAP_SIZE - 4),
          z1: clamp(c.z - perpZ * 3.5, 4, MAP_SIZE - 4),
          x2: clamp(c.x + perpX * 3.5, 4, MAP_SIZE - 4),
          z2: clamp(c.z + perpZ * 3.5, 4, MAP_SIZE - 4),
          facingX: face.x,
          facingZ: face.z,
        },
      ];
    }

    const out: RawSegment[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const segDx = b.x - a.x;
      const segDz = b.z - a.z;
      const len = Math.hypot(segDx, segDz);
      if (len < 1.5) continue;

      const dirX = segDx / len;
      const dirZ = segDz / len;
      // Normal aligned toward player's requested facing
      let perpX = -dirZ;
      let perpZ = dirX;
      if (perpX * face.x + perpZ * face.z < 0) {
        perpX = -perpX;
        perpZ = -perpZ;
      }

      if (shape === 'STRAIGHT') {
        const steps = Math.max(1, Math.ceil(len / 7.5));
        for (let k = 0; k < steps; k++) {
          const t0 = k / steps;
          const t1 = (k + 1) / steps;
          out.push({
            x1: a.x + segDx * t0,
            z1: a.z + segDz * t0,
            x2: a.x + segDx * t1,
            z2: a.z + segDz * t1,
            facingX: perpX,
            facingZ: perpZ,
          });
        }
      } else if (shape === 'ZIGZAG') {
        const stepLen = 5.6;
        const steps = Math.max(2, Math.ceil(len / stepLen));
        const amp = 1.65;
        let prevX = a.x;
        let prevZ = a.z;
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          const side = k === steps ? 0 : k % 2 === 1 ? 1 : -1;
          const nx = a.x + segDx * t + perpX * side * amp;
          const nz = a.z + segDz * t + perpZ * side * amp;
          out.push({
            x1: clamp(prevX, 4, MAP_SIZE - 4),
            z1: clamp(prevZ, 4, MAP_SIZE - 4),
            x2: clamp(nx, 4, MAP_SIZE - 4),
            z2: clamp(nz, 4, MAP_SIZE - 4),
            facingX: perpX,
            facingZ: perpZ,
          });
          prevX = nx;
          prevZ = nz;
        }
      } else {
        // BAYS: alternating forward firing bays and recessed traverse links
        const bayCount = Math.max(1, Math.floor(len / 7.5));
        const bayStep = len / bayCount;
        const bayDepth = 1.5;
        let prevX = a.x;
        let prevZ = a.z;
        for (let k = 0; k < bayCount; k++) {
          const s0 = k * bayStep;
          const s1 = s0 + bayStep * 0.22;
          const s2 = s0 + bayStep * 0.78;
          const s3 = (k + 1) * bayStep;

          const p1 = { x: a.x + dirX * s1 + perpX * bayDepth, z: a.z + dirZ * s1 + perpZ * bayDepth };
          const p2 = { x: a.x + dirX * s2 + perpX * bayDepth, z: a.z + dirZ * s2 + perpZ * bayDepth };
          const p3 = { x: a.x + dirX * s3, z: a.z + dirZ * s3 };

          out.push({ x1: prevX, z1: prevZ, x2: p1.x, z2: p1.z, facingX: perpX, facingZ: perpZ });
          out.push({ x1: p1.x, z1: p1.z, x2: p2.x, z2: p2.z, facingX: perpX, facingZ: perpZ });
          out.push({ x1: p2.x, z1: p2.z, x2: p3.x, z2: p3.z, facingX: perpX, facingZ: perpZ });
          prevX = p3.x;
          prevZ = p3.z;
        }
      }
    }

    return out;
  }

  /** Splits a raw segment to avoid carving across paved road cores or intact buildings. */
  private clipSegmentFromObstacles(seg: RawSegment): RawSegment[] {
    const len = Math.hypot(seg.x2 - seg.x1, seg.z2 - seg.z1);
    if (len < 1.0) return [];
    const samples = Math.max(4, Math.ceil(len / 1.4));
    const blocked: boolean[] = new Array(samples + 1);
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const px = seg.x1 + (seg.x2 - seg.x1) * t;
      const pz = seg.z1 + (seg.z2 - seg.z1) * t;
      blocked[i] =
        this.heightmap.isRoadCoreAt(px, pz) ||
        this.isInsideBuilding(px, pz, 1.4) ||
        this.heightmap.getSurfaceAt(px, pz) === 'WATER';
    }

    const out: RawSegment[] = [];
    let startIdx = -1;
    for (let i = 0; i <= samples; i++) {
      if (!blocked[i] && startIdx === -1) {
        startIdx = i;
      }
      const endOfRun = startIdx !== -1 && (blocked[i] || i === samples);
      if (endOfRun) {
        const endIdx = blocked[i] ? i - 1 : i;
        if (endIdx > startIdx) {
          const t0 = startIdx / samples;
          const t1 = endIdx / samples;
          const x1 = seg.x1 + (seg.x2 - seg.x1) * t0;
          const z1 = seg.z1 + (seg.z2 - seg.z1) * t0;
          const x2 = seg.x1 + (seg.x2 - seg.x1) * t1;
          const z2 = seg.z1 + (seg.z2 - seg.z1) * t1;
          if (Math.hypot(x2 - x1, z2 - z1) >= 1.5) {
            out.push({ x1, z1, x2, z2, facingX: seg.facingX, facingZ: seg.facingZ });
          }
        }
        startIdx = -1;
      }
    }
    return out;
  }

  private carveSegmentIntoHeightmap(seg: TrenchSegment): void {
    if (seg.progress <= 0.01) return;
    const scale = seg.collapsed ? 0.42 : seg.progress;
    const halfW = seg.width * 0.5;
    const innerW = Math.max(halfW * 0.92, CELL_SIZE * 0.82);
    const bermOuter = innerW + 2.2;
    const margin = bermOuter + 0.2;

    const minGx = clamp(Math.floor((Math.min(seg.x1, seg.x2) - margin) / CELL_SIZE), 0, GRID_SIZE - 1);
    const maxGx = clamp(Math.ceil((Math.max(seg.x1, seg.x2) + margin) / CELL_SIZE), 0, GRID_SIZE - 1);
    const minGz = clamp(Math.floor((Math.min(seg.z1, seg.z2) - margin) / CELL_SIZE), 0, GRID_SIZE - 1);
    const maxGz = clamp(Math.ceil((Math.max(seg.z1, seg.z2) + margin) / CELL_SIZE), 0, GRID_SIZE - 1);

    const heights = this.heightmap.heights;
    const baseHeights = this.heightmap.baseHeights;
    const surface = this.heightmap.surface;

    for (let gz = minGz; gz <= maxGz; gz++) {
      const wz = (gz + 0.5) * CELL_SIZE;
      for (let gx = minGx; gx <= maxGx; gx++) {
        const wx = (gx + 0.5) * CELL_SIZE;
        const idx = gz * GRID_SIZE + gx;
        // Preserve paved road core completely
        if (this.heightmap.roadMask[idx] === 2) continue;

        const res = pointToSegmentDistSq(wx, wz, seg.x1, seg.z1, seg.x2, seg.z2);
        const dist = Math.sqrt(res.distSq);
        if (dist > margin) continue;

        if (dist <= innerW) {
          const targetY = baseHeights[idx] - seg.depth * scale;
          if (seg.collapsed) {
            // Partially fill collapsed floor unless another intact trench also shares this cell
            if (!this.isPointInOtherIntactTrench(wx, wz, seg.id)) {
              heights[idx] = Math.max(heights[idx], targetY);
            }
          } else {
            heights[idx] = Math.min(heights[idx], targetY);
          }
          if (seg.progress >= 0.25) {
            surface[idx] = SURFACE_CODE.TRENCH;
          }
        } else if (!seg.collapsed && dist <= bermOuter && surface[idx] !== SURFACE_CODE.TRENCH) {
          // Raised parapet berm on the enemy-facing side (and light back lip)
          const signedDot = (wx - res.cx) * seg.facingX + (wz - res.cz) * seg.facingZ;
          const isFacingSide = signedDot >= -0.15;
          const bermFactor = isFacingSide ? 1.0 : 0.35;
          const u = (dist - innerW) / (bermOuter - innerW);
          const bermCurve = Math.sin(clamp(u, 0, 1) * Math.PI);
          const bermTarget = baseHeights[idx] + TRENCH_PARAPET_HEIGHT * scale * bermCurve * bermFactor;
          if (bermTarget > heights[idx] && this.heightmap.roadMask[idx] === 0) {
            heights[idx] = bermTarget;
          }
        }
      }
    }

    const dMinGx = minGx - 1;
    const dMinGz = minGz - 1;
    const dMaxGx = maxGx + 1;
    const dMaxGz = maxGz + 1;
    this.heightmap.markDirtyRect(dMinGx, dMinGz, dMaxGx, dMaxGz);
    this.onDirtyChunkRect?.(dMinGx, dMinGz, dMaxGx, dMaxGz);
  }

  private isPointInOtherIntactTrench(x: number, z: number, excludeId: number): boolean {
    const bucket = this.buckets[this.bucketIndex(x, z)];
    for (let i = 0; i < bucket.length; i++) {
      const seg = bucket[i];
      if (seg.id === excludeId || seg.collapsed || seg.progress < 0.25) continue;
      const hw = seg.width * 0.45;
      if (pointToSegmentDistSq(x, z, seg.x1, seg.z1, seg.x2, seg.z2).distSq <= hw * hw) {
        return true;
      }
    }
    return false;
  }

  planAndCarveTrench(
    faction: Faction,
    points: Vec2[],
    shape: TrenchShape,
    type: TrenchType,
    facingX: number,
    facingZ: number,
    instant = false
  ): TrenchSegment[] {
    const fallbackDirX = faction === 'WEST' ? 1 : -1;
    const rawSegs = this.buildShapeSegments(points, shape, facingX, facingZ, fallbackDirX);
    const width = type === 'FIRE' ? TRENCH_WIDTH_FIRE : TRENCH_WIDTH_COMMS;
    const maxHp = type === 'FIRE' ? 220 : 180;

    const created: TrenchSegment[] = [];
    for (const raw of rawSegs) {
      const clipped = this.clipSegmentFromObstacles(raw);
      for (const c of clipped) {
        const seg: TrenchSegment = {
          id: this.nextTrenchId++,
          faction,
          type,
          shape,
          x1: clamp(c.x1, 3, MAP_SIZE - 3),
          z1: clamp(c.z1, 3, MAP_SIZE - 3),
          x2: clamp(c.x2, 3, MAP_SIZE - 3),
          z2: clamp(c.z2, 3, MAP_SIZE - 3),
          width,
          depth: TRENCH_DEPTH,
          facingX: c.facingX,
          facingZ: c.facingZ,
          progress: instant ? 1 : 0,
          complete: instant,
          collapsed: false,
          hp: maxHp,
          maxHp,
          hasRoof: false,
          hasAntiFpvNet: false,
          antiFpvCharges: 0,
          connectedSegmentIds: [],
        };
        this.trenches.push(seg);
        this.trenchById.set(seg.id, seg);
        this.insertSegmentIntoBuckets(seg);
        created.push(seg);
      }
    }

    // Link adjacent segments within endpoint tolerance (network graph)
    const linkTol = 4.0;
    const linkTolSq = linkTol * linkTol;
    for (const seg of created) {
      const minX = Math.min(seg.x1, seg.x2) - linkTol;
      const maxX = Math.max(seg.x1, seg.x2) + linkTol;
      const minZ = Math.min(seg.z1, seg.z2) - linkTol;
      const maxZ = Math.max(seg.z1, seg.z2) + linkTol;
      this.forEachSegmentInRect(minX, minZ, maxX, maxZ, (other) => {
        if (other.id === seg.id || other.faction !== seg.faction) return;
        const near =
          Math.hypot(seg.x1 - other.x1, seg.z1 - other.z1) ** 2 <= linkTolSq ||
          Math.hypot(seg.x1 - other.x2, seg.z1 - other.z2) ** 2 <= linkTolSq ||
          Math.hypot(seg.x2 - other.x1, seg.z2 - other.z1) ** 2 <= linkTolSq ||
          Math.hypot(seg.x2 - other.x2, seg.z2 - other.z2) ** 2 <= linkTolSq;
        if (near) {
          if (!seg.connectedSegmentIds.includes(other.id)) {
            seg.connectedSegmentIds.push(other.id);
          }
          if (!other.connectedSegmentIds.includes(seg.id)) {
            other.connectedSegmentIds.push(seg.id);
          }
        }
      });
      if (instant) {
        this.carveSegmentIntoHeightmap(seg);
      }
    }

    if (created.length > 0 && instant) {
      this.onTerrainModified();
    }
    return created;
  }

  advanceTrenchProgress(segmentId: number, deltaProgress: number): boolean {
    const seg = this.trenchById.get(segmentId);
    if (!seg || seg.collapsed || seg.complete || deltaProgress <= 0) return false;

    const prevProg = seg.progress;
    seg.progress = clamp(seg.progress + deltaProgress, 0, 1);
    const completedNow = seg.progress >= 1;
    if (completedNow) {
      seg.complete = true;
    }

    // Carve terrain smoothly as trench progresses
    if (completedNow || seg.progress - prevProg >= 0.04 || prevProg === 0) {
      this.carveSegmentIntoHeightmap(seg);
    }

    if (completedNow) {
      this.onTerrainModified();
      return true;
    }
    return false;
  }

  damageTrenchInRadius(x: number, z: number, radius: number, damage: number): number {
    if (damage <= 0 || radius <= 0) return 0;
    let collapsedCount = 0;
    let modified = false;

    this.forEachSegmentInRect(x - radius, z - radius, x + radius, z + radius, (seg) => {
      if (seg.collapsed) return;
      const res = pointToSegmentDistSq(x, z, seg.x1, seg.z1, seg.x2, seg.z2);
      const dist = Math.sqrt(res.distSq);
      const reach = radius + seg.width * 0.6;
      if (dist > reach) return;

      const falloff = 1 - clamp(dist / reach, 0, 1) * 0.45;
      seg.hp = Math.max(0, seg.hp - damage * falloff);
      if (seg.hp <= 0) {
        seg.collapsed = true;
        seg.hasRoof = false;
        seg.hasAntiFpvNet = false;
        seg.antiFpvCharges = 0;
        this.carveSegmentIntoHeightmap(seg);
        collapsedCount++;
        modified = true;
      }
    });

    if (modified) {
      this.onTerrainModified();
    }
    return collapsedCount;
  }

  placeFortification(
    faction: Faction,
    kind: FortificationKind,
    x: number,
    z: number,
    rotation: number,
    instant = false
  ): FortificationState {
    const spec = FORTIFICATION_SPECS[kind];
    const cx = clamp(x, 4, MAP_SIZE - 4);
    const cz = clamp(z, 4, MAP_SIZE - 4);
    const y = this.heightmap.getHeightAt(cx, cz);

    // Optional snap link to an underlying/adjacent trench segment
    let linkedTrench: TrenchSegment | null = null;
    if (kind === 'ANTI_FPV_NET' || kind === 'BUNKER' || kind === 'MG_NEST') {
      let bestDistSq = 4.2 * 4.2;
      this.forEachSegmentInRect(cx - 4.2, cz - 4.2, cx + 4.2, cz + 4.2, (seg) => {
        if (seg.collapsed) return;
        const res = pointToSegmentDistSq(cx, cz, seg.x1, seg.z1, seg.x2, seg.z2);
        if (res.distSq < bestDistSq) {
          bestDistSq = res.distSq;
          linkedTrench = seg;
        }
      });
    }

    const charges = kind === 'ANTI_FPV_NET' ? 3 : 0;
    const fort: FortificationState = {
      id: this.nextFortId++,
      faction,
      kind,
      x: cx,
      y,
      z: cz,
      rotation,
      radius: spec.radius,
      hp: spec.hp,
      maxHp: spec.hp,
      progress: instant ? 1 : 0,
      complete: instant,
      alive: true,
      crewSoldierId: null,
      fireCooldown: 0,
      charges,
      trenchSegmentId: linkedTrench ? (linkedTrench as TrenchSegment).id : null,
    };

    this.fortifications.push(fort);

    if (linkedTrench) {
      const target = linkedTrench as TrenchSegment;
      if (kind === 'BUNKER') {
        target.hasRoof = true;
      } else if (kind === 'ANTI_FPV_NET') {
        target.hasAntiFpvNet = true;
        target.antiFpvCharges += charges;
      }
    }

    this.onTerrainModified();
    return fort;
  }

  damageFortificationsInRadius(x: number, z: number, radius: number, damage: number): void {
    if (damage <= 0 || radius <= 0) return;
    let modified = false;

    for (let i = 0; i < this.fortifications.length; i++) {
      const f = this.fortifications[i];
      if (!f.alive) continue;
      const dist = Math.hypot(f.x - x, f.z - z);
      const reach = radius + f.radius;
      if (dist > reach) continue;

      const falloff = 1 - clamp(dist / reach, 0, 1) * 0.45;
      f.hp = Math.max(0, f.hp - damage * falloff);
      if (f.hp <= 0) {
        f.alive = false;
        f.charges = 0;
        if (f.trenchSegmentId !== null) {
          const seg = this.trenchById.get(f.trenchSegmentId);
          if (seg) {
            if (f.kind === 'BUNKER') seg.hasRoof = false;
            if (f.kind === 'ANTI_FPV_NET') {
              seg.hasAntiFpvNet = false;
              seg.antiFpvCharges = 0;
            }
          }
        }
        modified = true;
      }
    }

    if (modified) {
      this.onTerrainModified();
    }
  }

  checkAntiFpvNetIntercept(
    x: number,
    y: number,
    z: number
  ): { intercepted: boolean; fortificationId?: number; trenchId?: number } {
    // 1. Check standing ANTI_FPV_NET canopy fortifications
    for (let i = 0; i < this.fortifications.length; i++) {
      const f = this.fortifications[i];
      if (!f.alive || f.kind !== 'ANTI_FPV_NET' || f.charges <= 0) continue;
      if (!f.complete && f.progress < 0.75) continue;
      const dist = Math.hypot(x - f.x, z - f.z);
      if (dist <= f.radius && y >= f.y - 0.8 && y <= f.y + 4.8) {
        f.charges = Math.max(0, f.charges - 1);
        const trenchId = f.trenchSegmentId ?? undefined;
        if (f.trenchSegmentId !== null) {
          const seg = this.trenchById.get(f.trenchSegmentId);
          if (seg) {
            seg.antiFpvCharges = Math.max(0, seg.antiFpvCharges - 1);
            if (seg.antiFpvCharges === 0) seg.hasAntiFpvNet = false;
          }
        }
        if (f.charges === 0) {
          f.hp = 0;
          f.alive = false;
          this.onTerrainModified();
        }
        return { intercepted: true, fortificationId: f.id, trenchId };
      }
    }

    // 2. Check netted trench segments directly (spatial bucket lookup)
    const bucket = this.buckets[this.bucketIndex(x, z)];
    for (let i = 0; i < bucket.length; i++) {
      const seg = bucket[i];
      if (seg.collapsed || !seg.hasAntiFpvNet || seg.antiFpvCharges <= 0) continue;
      const res = pointToSegmentDistSq(x, z, seg.x1, seg.z1, seg.x2, seg.z2);
      const canopyR = seg.width * 0.75 + 1.4;
      if (res.distSq > canopyR * canopyR) continue;
      const baseY = this.heightmap.getHeightAt(res.cx, res.cz);
      if (y >= baseY - 0.5 && y <= baseY + 4.8) {
        seg.antiFpvCharges = Math.max(0, seg.antiFpvCharges - 1);
        if (seg.antiFpvCharges === 0) {
          seg.hasAntiFpvNet = false;
        }
        return { intercepted: true, trenchId: seg.id };
      }
    }

    return { intercepted: false };
  }

  serialize(): SerializedTrenchState {
    return {
      nextTrenchId: this.nextTrenchId,
      nextFortId: this.nextFortId,
      trenches: this.trenches.map((t) => ({
        ...t,
        connectedSegmentIds: [...t.connectedSegmentIds],
      })),
      fortifications: this.fortifications.map((f) => ({ ...f })),
    };
  }

  deserialize(data: SerializedTrenchState): void {
    this.nextTrenchId = data.nextTrenchId;
    this.nextFortId = data.nextFortId;
    this.trenches = data.trenches.map((t) => ({
      ...t,
      connectedSegmentIds: [...t.connectedSegmentIds],
    }));
    this.fortifications = data.fortifications.map((f) => ({ ...f }));
    this.trenchById.clear();
    for (const seg of this.trenches) {
      this.trenchById.set(seg.id, seg);
    }
    this.rebuildBuckets();
  }
}
