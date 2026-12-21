import { MAP_SIZE } from '../constants';
import type {
  CoverLevel,
  CoverSlot,
  CraterState,
  FortificationState,
  TreeState,
  TrenchSegment,
  WorldBuildingState,
  WreckState,
} from '../types';
import type { MobileCoverEntry } from './api';
import type { TerrainHeightmap } from './heightmap';

const HASH_CELL_SIZE = 6.0;
const HASH_GRID_DIM = Math.ceil(MAP_SIZE / HASH_CELL_SIZE); // 64 x 64 buckets

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

class SpatialHashGrid {
  private buckets: CoverSlot[][];

  constructor() {
    this.buckets = new Array(HASH_GRID_DIM * HASH_GRID_DIM);
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i] = [];
    }
  }

  clear(): void {
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i].length = 0;
    }
  }

  private bucketIndex(x: number, z: number): number {
    const cx = clampInt(Math.floor(x / HASH_CELL_SIZE), 0, HASH_GRID_DIM - 1);
    const cz = clampInt(Math.floor(z / HASH_CELL_SIZE), 0, HASH_GRID_DIM - 1);
    return cz * HASH_GRID_DIM + cx;
  }

  insert(slot: CoverSlot): void {
    this.buckets[this.bucketIndex(slot.x, slot.z)].push(slot);
  }

  remove(slot: CoverSlot): void {
    const arr = this.buckets[this.bucketIndex(slot.x, slot.z)];
    const idx = arr.indexOf(slot);
    if (idx !== -1) {
      arr[idx] = arr[arr.length - 1];
      arr.pop();
    }
  }

  queryRadius(x: number, z: number, radius: number, out: CoverSlot[]): void {
    out.length = 0;
    const minCx = clampInt(Math.floor((x - radius) / HASH_CELL_SIZE), 0, HASH_GRID_DIM - 1);
    const maxCx = clampInt(Math.floor((x + radius) / HASH_CELL_SIZE), 0, HASH_GRID_DIM - 1);
    const minCz = clampInt(Math.floor((z - radius) / HASH_CELL_SIZE), 0, HASH_GRID_DIM - 1);
    const maxCz = clampInt(Math.floor((z + radius) / HASH_CELL_SIZE), 0, HASH_GRID_DIM - 1);
    const rSq = radius * radius;

    for (let cz = minCz; cz <= maxCz; cz++) {
      const row = cz * HASH_GRID_DIM;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.buckets[row + cx];
        for (let i = 0; i < bucket.length; i++) {
          const s = bucket[i];
          const dx = s.x - x;
          const dz = s.z - z;
          if (dx * dx + dz * dz <= rSq) {
            out.push(s);
          }
        }
      }
    }
  }
}

const COVER_LEVEL_SCORE: Record<CoverLevel, number> = {
  NONE: 0,
  LOW: 1.5,
  HIGH: 3.1,
  FULL: 4.5,
};

export interface SerializedCoverClaims {
  claims: { slotId: number; soldierId: number }[];
}

export class CoverSystem {
  private heightmap: TerrainHeightmap;
  private grid = new SpatialHashGrid();
  private staticSlots: CoverSlot[] = [];
  private mobileSlots: CoverSlot[] = [];
  private byId = new Map<number, CoverSlot>();
  private soldierClaim = new Map<number, number>();
  private queryBuf: CoverSlot[] = [];
  private nextStaticId = 1;
  private readonly MOBILE_ID_BASE = 1_000_000;

  constructor(heightmap: TerrainHeightmap) {
    this.heightmap = heightmap;
  }

  private createStaticSlot(
    x: number,
    z: number,
    normalX: number,
    normalZ: number,
    level: CoverLevel,
    overheadCover: boolean,
    source: CoverSlot['source'],
    sourceId: number
  ): CoverSlot {
    const cx = Math.max(2, Math.min(MAP_SIZE - 2, x));
    const cz = Math.max(2, Math.min(MAP_SIZE - 2, z));
    const nLen = Math.hypot(normalX, normalZ) || 1;
    return {
      id: this.nextStaticId++,
      x: cx,
      y: this.heightmap.getHeightAt(cx, cz),
      z: cz,
      normalX: normalX / nLen,
      normalZ: normalZ / nLen,
      level,
      overheadCover,
      source,
      sourceId,
      occupantId: null,
    };
  }

  rebuildStatic(
    trees: TreeState[],
    craters: CraterState[],
    trenches: TrenchSegment[],
    fortifications: FortificationState[],
    buildings: WorldBuildingState[],
    wrecks: WreckState[]
  ): void {
    // Remember existing claims by (source, sourceId, rounded position) so dynamic rebuilds keep claims stable
    const prevClaims: { source: CoverSlot['source']; sourceId: number; x: number; z: number; occupantId: number }[] = [];
    for (let i = 0; i < this.staticSlots.length; i++) {
      const s = this.staticSlots[i];
      if (s.occupantId !== null) {
        prevClaims.push({
          source: s.source,
          sourceId: s.sourceId,
          x: s.x,
          z: s.z,
          occupantId: s.occupantId,
        });
      }
    }

    // Preserve mobile cover occupants separately
    const mobileClaims = new Map<number, number>();
    for (let i = 0; i < this.mobileSlots.length; i++) {
      const m = this.mobileSlots[i];
      if (m.occupantId !== null) {
        mobileClaims.set(m.id, m.occupantId);
      }
    }

    this.staticSlots = [];
    this.nextStaticId = 1;
    this.grid.clear();
    this.byId.clear();
    this.soldierClaim.clear();

    // 1. Standing trees & fallen trunks/stumps
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      if (t.standing) {
        const offset = t.radius + 0.75;
        for (let k = 0; k < 4; k++) {
          const ang = (k * Math.PI) / 2 + 0.35;
          const dx = Math.cos(ang);
          const dz = Math.sin(ang);
          // Normal points from soldier back toward trunk (direction shielded against)
          this.staticSlots.push(
            this.createStaticSlot(t.x - dx * offset, t.z - dz * offset, dx, dz, 'HIGH', false, 'TREE', t.id)
          );
        }
      } else {
        // Stump slot + 2 fallen log cover positions perpendicular to trunk
        const cos = Math.cos(t.fallDir);
        const sin = Math.sin(t.fallDir);
        this.staticSlots.push(
          this.createStaticSlot(t.x - cos * 0.9, t.z - sin * 0.9, cos, sin, 'LOW', false, 'STUMP', t.id)
        );
        const midX = t.x + cos * Math.min(3.5, t.height * 0.35);
        const midZ = t.z + sin * Math.min(3.5, t.height * 0.35);
        const px = -sin;
        const pz = cos;
        this.staticSlots.push(
          this.createStaticSlot(midX - px * 0.95, midZ - pz * 0.95, px, pz, 'LOW', false, 'STUMP', t.id)
        );
        this.staticSlots.push(
          this.createStaticSlot(midX + px * 0.95, midZ + pz * 0.95, -px, -pz, 'LOW', false, 'STUMP', t.id)
        );
      }
    }

    // 2. Craters (rim bank shields outward)
    for (let i = 0; i < craters.length; i++) {
      const c = craters[i];
      const slotCount = c.radius >= 3.2 ? 6 : 4;
      const innerR = Math.max(0.75, c.radius * 0.55);
      for (let k = 0; k < slotCount; k++) {
        const ang = (k / slotCount) * Math.PI * 2;
        const nx = Math.cos(ang);
        const nz = Math.sin(ang);
        this.staticSlots.push(
          this.createStaticSlot(c.x + nx * innerR, c.z + nz * innerR, nx, nz, 'LOW', false, 'CRATER', c.id)
        );
      }
    }

    // 3. Trench firing steps & roofed bays
    for (let i = 0; i < trenches.length; i++) {
      const seg = trenches[i];
      if (seg.progress < 0.4) continue;
      const len = Math.hypot(seg.x2 - seg.x1, seg.z2 - seg.z1);
      const count = Math.max(1, Math.floor(len / 2.4));
      const level: CoverLevel = seg.collapsed
        ? 'LOW'
        : seg.hasRoof
        ? 'FULL'
        : seg.type === 'FIRE'
        ? 'HIGH'
        : 'LOW';

      for (let k = 0; k < count; k++) {
        const frac = (k + 0.5) / count;
        const sx = seg.x1 + (seg.x2 - seg.x1) * frac;
        const sz = seg.z1 + (seg.z2 - seg.z1) * frac;
        this.staticSlots.push(
          this.createStaticSlot(
            sx,
            sz,
            seg.facingX,
            seg.facingZ,
            level,
            seg.hasRoof && !seg.collapsed,
            'TRENCH',
            seg.id
          )
        );
      }
    }

    // 4. Fortifications (MG_NEST, BUNKER)
    for (let i = 0; i < fortifications.length; i++) {
      const f = fortifications[i];
      if (!f.alive || (f.kind !== 'MG_NEST' && f.kind !== 'BUNKER')) continue;
      if (!f.complete && f.progress < 0.6) continue;
      const isBunker = f.kind === 'BUNKER';
      const fx = Math.cos(f.rotation);
      const fz = Math.sin(f.rotation);
      const slotCount = isBunker ? 2 : 1;
      for (let k = 0; k < slotCount; k++) {
        const sideOffset = slotCount === 1 ? 0 : (k === 0 ? -0.9 : 0.9);
        const px = -fz * sideOffset;
        const pz = fx * sideOffset;
        this.staticSlots.push(
          this.createStaticSlot(
            f.x + px - fx * 0.4,
            f.z + pz - fz * 0.4,
            fx,
            fz,
            isBunker ? 'FULL' : 'HIGH',
            isBunker,
            'WALL',
            f.id
          )
        );
      }
    }

    // 5. Buildings (exterior wall cover) or collapsed rubble piles
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const cos = Math.cos(b.rotation);
      const sin = Math.sin(b.rotation);
      const hw = b.width * 0.5;
      const hd = b.depth * 0.5;

      if (b.collapsed || b.intactFloors <= 0) {
        // Rubble pile directional cover
        for (let k = 0; k < 6; k++) {
          const ang = (k / 6) * Math.PI * 2;
          const dx = Math.cos(ang);
          const dz = Math.sin(ang);
          const rx = b.x - dx * (Math.min(hw, hd) * 0.85);
          const rz = b.z - dz * (Math.min(hw, hd) * 0.85);
          this.staticSlots.push(
            this.createStaticSlot(rx, rz, dx, dz, 'LOW', false, 'RUBBLE', b.id)
          );
        }
      } else {
        const wallOff = 0.85;
        const addExterior = (lx: number, lz: number, lnx: number, lnz: number) => {
          const wx = b.x + lx * cos - lz * sin;
          const wz = b.z + lx * sin + lz * cos;
          const nx = lnx * cos - lnz * sin;
          const nz = lnx * sin + lnz * cos;
          this.staticSlots.push(
            this.createStaticSlot(wx, wz, nx, nz, 'HIGH', false, 'BUILDING', b.id)
          );
        };
        const xs = [-hw * 0.55, hw * 0.55];
        const zs = [-hd * 0.55, hd * 0.55];
        for (const lx of xs) {
          addExterior(lx, -(hd + wallOff), 0, 1);
          addExterior(lx, hd + wallOff, 0, -1);
        }
        for (const lz of zs) {
          addExterior(-(hw + wallOff), lz, 1, 0);
          addExterior(hw + wallOff, lz, -1, 0);
        }
      }
    }

    // 6. Vehicle wrecks (permanent high hard cover)
    for (let i = 0; i < wrecks.length; i++) {
      const w = wrecks[i];
      const cos = Math.cos(w.facing);
      const sin = Math.sin(w.facing);
      const sides = [
        { lx: -2.8, lz: 0, nx: 1, nz: 0 },
        { lx: 2.8, lz: 0, nx: -1, nz: 0 },
        { lx: 0, lz: -2.2, nx: 0, nz: 1 },
        { lx: 0, lz: 2.2, nx: 0, nz: -1 },
      ];
      for (const sd of sides) {
        this.staticSlots.push(
          this.createStaticSlot(
            w.x + sd.lx * cos - sd.lz * sin,
            w.z + sd.lx * sin + sd.lz * cos,
            sd.nx * cos - sd.nz * sin,
            sd.nx * sin + sd.nz * cos,
            'HIGH',
            false,
            'WRECK',
            w.id
          )
        );
      }
    }

    // Index all static slots
    for (let i = 0; i < this.staticSlots.length; i++) {
      const s = this.staticSlots[i];
      this.grid.insert(s);
      this.byId.set(s.id, s);
    }

    // Restore prior static claims if close slot still exists
    for (let i = 0; i < prevClaims.length; i++) {
      const pc = prevClaims[i];
      let best: CoverSlot | null = null;
      let bestSq = 1.6 * 1.6;
      for (let j = 0; j < this.staticSlots.length; j++) {
        const s = this.staticSlots[j];
        if (s.occupantId !== null || s.source !== pc.source || s.sourceId !== pc.sourceId) continue;
        const dSq = (s.x - pc.x) * (s.x - pc.x) + (s.z - pc.z) * (s.z - pc.z);
        if (dSq < bestSq) {
          bestSq = dSq;
          best = s;
        }
      }
      if (best) {
        best.occupantId = pc.occupantId;
        this.soldierClaim.set(pc.occupantId, best.id);
      }
    }

    // Re-insert active mobile vehicle slots
    for (let i = 0; i < this.mobileSlots.length; i++) {
      const m = this.mobileSlots[i];
      const priorOcc = mobileClaims.get(m.id) ?? null;
      m.occupantId = priorOcc;
      this.grid.insert(m);
      this.byId.set(m.id, m);
      if (priorOcc !== null) {
        this.soldierClaim.set(priorOcc, m.id);
      }
    }
  }

  /** Fast per-tick update for moving vehicles without rebuilding static terrain cover. */
  setMobileCovers(entries: MobileCoverEntry[]): void {
    const prevById = new Map<number, number>();
    for (let i = 0; i < this.mobileSlots.length; i++) {
      const m = this.mobileSlots[i];
      this.grid.remove(m);
      this.byId.delete(m.id);
      if (m.occupantId !== null) {
        prevById.set(m.id, m.occupantId);
        this.soldierClaim.delete(m.occupantId);
      }
    }

    this.mobileSlots = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const cos = Math.cos(e.facing);
      const sin = Math.sin(e.facing);
      const offL = e.halfLength + 0.9;
      const offW = e.halfWidth + 0.85;
      const baseId = this.MOBILE_ID_BASE + e.id * 4;
      const sides = [
        { k: 0, lx: -offL, lz: 0, nx: 1, nz: 0 },
        { k: 1, lx: offL, lz: 0, nx: -1, nz: 0 },
        { k: 2, lx: 0, lz: -offW, nx: 0, nz: 1 },
        { k: 3, lx: 0, lz: offW, nx: 0, nz: -1 },
      ];
      for (const sd of sides) {
        const slotId = baseId + sd.k;
        const wx = Math.max(2, Math.min(MAP_SIZE - 2, e.x + sd.lx * cos - sd.lz * sin));
        const wz = Math.max(2, Math.min(MAP_SIZE - 2, e.z + sd.lx * sin + sd.lz * cos));
        const occ = prevById.get(slotId) ?? null;
        const slot: CoverSlot = {
          id: slotId,
          x: wx,
          y: this.heightmap.getHeightAt(wx, wz),
          z: wz,
          normalX: sd.nx * cos - sd.nz * sin,
          normalZ: sd.nx * sin + sd.nz * cos,
          level: e.height >= 1.8 ? 'HIGH' : 'LOW',
          overheadCover: false,
          source: 'VEHICLE',
          sourceId: e.id,
          occupantId: occ,
        };
        this.mobileSlots.push(slot);
        this.grid.insert(slot);
        this.byId.set(slotId, slot);
        if (occ !== null) {
          this.soldierClaim.set(occ, slotId);
        }
      }
    }
  }

  getSlotById(id: number): CoverSlot | null {
    return this.byId.get(id) ?? null;
  }

  getAllSlots(): CoverSlot[] {
    return this.staticSlots.concat(this.mobileSlots);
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
    this.grid.queryRadius(x, z, maxRadius, this.queryBuf);
    if (this.queryBuf.length === 0) return null;

    let best: CoverSlot | null = null;
    let bestScore = -Infinity;

    for (let i = 0; i < this.queryBuf.length; i++) {
      const s = this.queryBuf[i];
      if (s.occupantId !== null && s.occupantId !== soldierId) continue;

      const dist = Math.hypot(s.x - x, s.z - z);
      const tdx = threatX - s.x;
      const tdz = threatZ - s.z;
      const tLen = Math.hypot(tdx, tdz);
      const dirX = tLen > 1e-4 ? tdx / tLen : 1;
      const dirZ = tLen > 1e-4 ? tdz / tLen : 0;

      const align = s.normalX * dirX + s.normalZ * dirZ; // +1 = cover directly faces threat
      let score = COVER_LEVEL_SCORE[s.level];

      // Strong directional protection scoring
      if (align >= 0.35) {
        score += 3.6 * align;
      } else if (align >= 0) {
        score += 1.0 * align;
      } else {
        score += 2.2 * align; // penalty when facing away from threat
      }

      // Elevation occlusion check (2m & 5m toward threat)
      const nearH = this.heightmap.getHeightAt(s.x + dirX * 2.5, s.z + dirZ * 2.5);
      if (nearH > s.y + 0.25) {
        score += 1.25;
      } else if (s.source === 'TRENCH' && s.level !== 'LOW') {
        score += 0.9;
      }

      // Overhead protection bonus (vital against mortars / FPV drones!)
      if (s.overheadCover) {
        score += preferOverhead ? 4.5 : 1.7;
      }

      // Distance penalty + mild hysteresis for currently claimed slot
      score -= dist * 0.26;
      if (s.occupantId === soldierId) {
        score += 0.7;
      }

      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }

    return best;
  }

  claimSlot(slotId: number, soldierId: number): boolean {
    const slot = this.byId.get(slotId);
    if (!slot) return false;
    if (slot.occupantId !== null && slot.occupantId !== soldierId) return false;

    const prevId = this.soldierClaim.get(soldierId);
    if (prevId !== undefined && prevId !== slotId) {
      const prevSlot = this.byId.get(prevId);
      if (prevSlot && prevSlot.occupantId === soldierId) {
        prevSlot.occupantId = null;
      }
    }

    slot.occupantId = soldierId;
    this.soldierClaim.set(soldierId, slotId);
    return true;
  }

  releaseSlot(slotId: number, soldierId: number): void {
    const slot = this.byId.get(slotId);
    if (slot && slot.occupantId === soldierId) {
      slot.occupantId = null;
    }
    if (this.soldierClaim.get(soldierId) === slotId) {
      this.soldierClaim.delete(soldierId);
    }
  }

  serializeClaims(): SerializedCoverClaims {
    const claims: { slotId: number; soldierId: number }[] = [];
    this.soldierClaim.forEach((slotId, soldierId) => {
      claims.push({ slotId, soldierId });
    });
    return { claims };
  }

  deserializeClaims(data: SerializedCoverClaims): void {
    this.soldierClaim.clear();
    for (const s of this.staticSlots) s.occupantId = null;
    for (const m of this.mobileSlots) m.occupantId = null;
    for (const c of data.claims) {
      const slot = this.byId.get(c.slotId);
      if (slot) {
        slot.occupantId = c.soldierId;
        this.soldierClaim.set(c.soldierId, c.slotId);
      }
    }
  }
}
