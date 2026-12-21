import { MAP_SIZE } from '../constants';
import type { FortificationState, Vec2, WorldBuildingState } from '../types';
import { isPointInBuildingBox } from './buildings';
import type { TerrainHeightmap } from './heightmap';
import { SURFACE_CODE } from './heightmap';

const NAV_SIZE = 96; // 96 x 96 grid over 384m -> 4.0m resolution
const NAV_CELL = MAP_SIZE / NAV_SIZE;
const NAV_TOTAL = NAV_SIZE * NAV_SIZE;
const MAX_EXPANSIONS = 3600;
const SQRT2 = Math.SQRT2;

const DIRS: readonly { dx: number; dz: number; dist: number }[] = [
  { dx: 1, dz: 0, dist: 1 },
  { dx: -1, dz: 0, dist: 1 },
  { dx: 0, dz: 1, dist: 1 },
  { dx: 0, dz: -1, dist: 1 },
  { dx: 1, dz: 1, dist: SQRT2 },
  { dx: -1, dz: 1, dist: SQRT2 },
  { dx: 1, dz: -1, dist: SQRT2 },
  { dx: -1, dz: -1, dist: SQRT2 },
];

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

class MinHeap {
  private nodes: number[] = [];
  private priorities: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  clear(): void {
    this.nodes.length = 0;
    this.priorities.length = 0;
  }

  push(node: number, priority: number): void {
    let idx = this.nodes.length;
    this.nodes.push(node);
    this.priorities.push(priority);
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.priorities[parent] <= priority) break;
      this.nodes[idx] = this.nodes[parent];
      this.priorities[idx] = this.priorities[parent];
      idx = parent;
    }
    this.nodes[idx] = node;
    this.priorities[idx] = priority;
  }

  pop(): number {
    const top = this.nodes[0];
    const lastNode = this.nodes.pop()!;
    const lastPrio = this.priorities.pop()!;
    const n = this.nodes.length;
    if (n > 0) {
      let idx = 0;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        let smallestPrio = lastPrio;
        if (left < n && this.priorities[left] < smallestPrio) {
          smallest = left;
          smallestPrio = this.priorities[left];
        }
        if (right < n && this.priorities[right] < smallestPrio) {
          smallest = right;
          smallestPrio = this.priorities[right];
        }
        if (smallest === idx) break;
        this.nodes[idx] = this.nodes[smallest];
        this.priorities[idx] = this.priorities[smallest];
        idx = smallest;
      }
      this.nodes[idx] = lastNode;
      this.priorities[idx] = lastPrio;
    }
    return top;
  }
}

export class PathfindingSystem {
  private heightmap: TerrainHeightmap;
  private getBuildings: () => WorldBuildingState[];
  private getFortifications: () => FortificationState[];

  private infCost = new Float32Array(NAV_TOTAL);
  private vehCost = new Float32Array(NAV_TOTAL);
  private vehRoadCost = new Float32Array(NAV_TOTAL);
  private buildingMask = new Int16Array(NAV_TOTAL); // building id if intact, else 0
  private dangerHeat = new Float32Array(NAV_TOTAL);

  // Reusable stamped A* buffers (zero GC churn per query)
  private heap = new MinHeap();
  private gScore = new Float32Array(NAV_TOTAL);
  private cameFrom = new Int32Array(NAV_TOTAL);
  private openStamp = new Uint32Array(NAV_TOTAL);
  private closedStamp = new Uint32Array(NAV_TOTAL);
  private curStamp = 1;

  constructor(
    heightmap: TerrainHeightmap,
    getBuildings: () => WorldBuildingState[],
    getFortifications: () => FortificationState[]
  ) {
    this.heightmap = heightmap;
    this.getBuildings = getBuildings;
    this.getFortifications = getFortifications;
  }

  private worldToNav(x: number, z: number): { nx: number; nz: number } {
    return {
      nx: clampInt(Math.floor(x / NAV_CELL), 0, NAV_SIZE - 1),
      nz: clampInt(Math.floor(z / NAV_CELL), 0, NAV_SIZE - 1),
    };
  }

  private navToWorld(nx: number, nz: number): Vec2 {
    return {
      x: (nx + 0.5) * NAV_CELL,
      z: (nz + 0.5) * NAV_CELL,
    };
  }

  rebuildStatic(): void {
    const buildings = this.getBuildings();
    const forts = this.getFortifications();

    this.buildingMask.fill(0);

    // Pre-mark barbed wire cells for fast lookup
    const wireMask = new Uint8Array(NAV_TOTAL);
    for (let i = 0; i < forts.length; i++) {
      const f = forts[i];
      if (!f.alive || !f.complete || f.kind !== 'BARBED_WIRE') continue;
      const minX = clampInt(Math.floor((f.x - f.radius) / NAV_CELL), 0, NAV_SIZE - 1);
      const maxX = clampInt(Math.ceil((f.x + f.radius) / NAV_CELL), 0, NAV_SIZE - 1);
      const minZ = clampInt(Math.floor((f.z - f.radius) / NAV_CELL), 0, NAV_SIZE - 1);
      const maxZ = clampInt(Math.ceil((f.z + f.radius) / NAV_CELL), 0, NAV_SIZE - 1);
      const rSq = (f.radius + 1.0) * (f.radius + 1.0);
      for (let nz = minZ; nz <= maxZ; nz++) {
        const wz = (nz + 0.5) * NAV_CELL;
        for (let nx = minX; nx <= maxX; nx++) {
          const wx = (nx + 0.5) * NAV_CELL;
          const dx = wx - f.x;
          const dz = wz - f.z;
          if (dx * dx + dz * dz <= rSq) {
            wireMask[nz * NAV_SIZE + nx] = 1;
          }
        }
      }
    }

    for (let nz = 0; nz < NAV_SIZE; nz++) {
      const wz = (nz + 0.5) * NAV_CELL;
      for (let nx = 0; nx < NAV_SIZE; nx++) {
        const wx = (nx + 0.5) * NAV_CELL;
        const idx = nz * NAV_SIZE + nx;

        const surface = this.heightmap.getSurfaceCodeAt(wx, wz);
        const slope = this.heightmap.getSlopeAt(wx, wz);
        const isRoad = this.heightmap.isRoadAt(wx, wz);

        let inf = 1.0;
        let veh = 1.25;
        let vehRoad = 2.6;

        switch (surface) {
          case SURFACE_CODE.ROAD:
            inf = 0.78;
            veh = 0.58;
            vehRoad = 0.28;
            break;
          case SURFACE_CODE.RIDGE:
            inf = 1.12;
            veh = 1.4;
            vehRoad = 2.9;
            break;
          case SURFACE_CODE.TRENCH:
            // Trenches are fast sheltered highways for infantry, slow obstacles for vehicles
            inf = 0.72;
            veh = 1.9;
            vehRoad = 4.2;
            break;
          case SURFACE_CODE.CRATER:
            inf = 1.18;
            veh = 1.95;
            vehRoad = 3.8;
            break;
          case SURFACE_CODE.MUD:
            inf = 1.45;
            veh = 2.5;
            vehRoad = 4.6;
            break;
          case SURFACE_CODE.WATER:
            inf = Infinity;
            veh = Infinity;
            vehRoad = Infinity;
            break;
          default:
            break;
        }

        if (isRoad && surface !== SURFACE_CODE.WATER) {
          veh = Math.min(veh, 0.62);
          vehRoad = Math.min(vehRoad, 0.3);
        }

        if (Number.isFinite(inf)) {
          inf += slope * 2.2;
        }
        if (Number.isFinite(veh)) {
          if (slope > 0.85) {
            veh = Infinity;
            vehRoad = Infinity;
          } else {
            veh += slope * 5.2;
            vehRoad += slope * 5.2;
          }
        }

        // Barbed wire heavily slows infantry, barely slows armor
        if (wireMask[idx] !== 0) {
          if (Number.isFinite(inf)) inf += 5.5;
          if (Number.isFinite(veh)) veh += 0.35;
        }

        // Building footprints
        for (let bi = 0; bi < buildings.length; bi++) {
          const b = buildings[bi];
          if (b.collapsed || b.intactFloors <= 0) {
            if (isPointInBuildingBox(b, wx, wz, 0.6)) {
              if (Number.isFinite(inf)) inf += 0.45;
              if (Number.isFinite(veh)) veh += 2.8;
              if (Number.isFinite(vehRoad)) vehRoad += 4.5;
            }
          } else if (isPointInBuildingBox(b, wx, wz, 0.85)) {
            this.buildingMask[idx] = b.id;
            inf = Infinity;
            veh = Infinity;
            vehRoad = Infinity;
            break;
          }
        }

        this.infCost[idx] = inf;
        this.vehCost[idx] = veh;
        this.vehRoadCost[idx] = vehRoad;
      }
    }
  }

  isPassableForVehicle(x: number, z: number): boolean {
    if (x < 0 || x > MAP_SIZE || z < 0 || z > MAP_SIZE) return false;
    const { nx, nz } = this.worldToNav(x, z);
    return Number.isFinite(this.vehCost[nz * NAV_SIZE + nx]);
  }

  addDangerHeat(x: number, z: number, amount: number): void {
    if (amount <= 0) return;
    const { nx, nz } = this.worldToNav(x, z);
    for (let dz = -2; dz <= 2; dz++) {
      const cz = nz + dz;
      if (cz < 0 || cz >= NAV_SIZE) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const cx = nx + dx;
        if (cx < 0 || cx >= NAV_SIZE) continue;
        const dSq = dx * dx + dz * dz;
        if (dSq > 5) continue;
        const falloff = Math.exp(-dSq * 0.45);
        const idx = cz * NAV_SIZE + cx;
        this.dangerHeat[idx] = Math.min(12.0, this.dangerHeat[idx] + amount * falloff);
      }
    }
  }

  decayDangerHeat(dt: number): void {
    if (dt <= 0) return;
    const factor = Math.exp(-dt * 0.16);
    for (let i = 0; i < NAV_TOTAL; i++) {
      const v = this.dangerHeat[i] * factor;
      this.dangerHeat[i] = v < 0.02 ? 0 : v;
    }
  }

  private getCellCost(
    idx: number,
    costGrid: Float32Array,
    heatWeight: number,
    allowBuildingA: number,
    allowBuildingB: number
  ): number {
    let base = costGrid[idx];
    if (!Number.isFinite(base)) {
      const bid = this.buildingMask[idx];
      if (bid !== 0 && (bid === allowBuildingA || bid === allowBuildingB)) {
        base = 1.6;
      } else {
        return Infinity;
      }
    }
    return base + this.dangerHeat[idx] * heatWeight;
  }

  private findNearestPassable(
    nx: number,
    nz: number,
    costGrid: Float32Array,
    allowBuildingA: number,
    allowBuildingB: number
  ): { nx: number; nz: number } | null {
    for (let r = 1; r <= 9; r++) {
      let bestNx = -1;
      let bestNz = -1;
      let bestDistSq = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        const cz = nz + dz;
        if (cz < 0 || cz >= NAV_SIZE) continue;
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const cx = nx + dx;
          if (cx < 0 || cx >= NAV_SIZE) continue;
          const c = this.getCellCost(cz * NAV_SIZE + cx, costGrid, 0, allowBuildingA, allowBuildingB);
          if (Number.isFinite(c)) {
            const dSq = dx * dx + dz * dz;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestNx = cx;
              bestNz = cz;
            }
          }
        }
      }
      if (bestNx !== -1) return { nx: bestNx, nz: bestNz };
    }
    return null;
  }

  private heuristic(ax: number, az: number, bx: number, bz: number, minCost: number): number {
    const dx = Math.abs(bx - ax);
    const dz = Math.abs(bz - az);
    return (dx + dz + (SQRT2 - 2) * Math.min(dx, dz)) * minCost;
  }

  private lineIsClean(
    a: Vec2,
    b: Vec2,
    costGrid: Float32Array,
    heatWeight: number,
    allowBuildingA: number,
    allowBuildingB: number,
    preferRoad: boolean
  ): boolean {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(2, Math.ceil(dist / (NAV_CELL * 0.5)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const px = a.x + (b.x - a.x) * t;
      const pz = a.z + (b.z - a.z) * t;
      const { nx, nz } = this.worldToNav(px, pz);
      const idx = nz * NAV_SIZE + nx;
      const c = this.getCellCost(idx, costGrid, heatWeight, allowBuildingA, allowBuildingB);
      if (!Number.isFinite(c)) return false;
      // Avoid smoothing straight through barbed wire or heavy danger zones or cutting off road
      if (preferRoad && c > 0.9) return false;
      if (c > 4.2) return false;
    }
    return true;
  }

  private smoothPath(
    raw: Vec2[],
    costGrid: Float32Array,
    heatWeight: number,
    allowBuildingA: number,
    allowBuildingB: number,
    preferRoad: boolean
  ): Vec2[] {
    if (raw.length <= 2) return raw;
    const out: Vec2[] = [raw[0]];
    let anchor = 0;
    while (anchor < raw.length - 1) {
      let next = raw.length - 1;
      while (next > anchor + 1) {
        if (
          this.lineIsClean(
            raw[anchor],
            raw[next],
            costGrid,
            heatWeight,
            allowBuildingA,
            allowBuildingB,
            preferRoad
          )
        ) {
          break;
        }
        next--;
      }
      out.push(raw[next]);
      anchor = next;
    }
    return out;
  }

  findPath(
    startX: number,
    startZ: number,
    goalX: number,
    goalZ: number,
    isVehicle: boolean,
    preferRoad = false
  ): Vec2[] {
    const costGrid = isVehicle ? (preferRoad ? this.vehRoadCost : this.vehCost) : this.infCost;
    const minCost = isVehicle ? (preferRoad ? 0.28 : 0.58) : 0.72;
    const heatWeight = isVehicle ? (preferRoad ? 0.3 : 0.55) : 0.95;

    let s = this.worldToNav(startX, startZ);
    let g = this.worldToNav(goalX, goalZ);

    const allowBuildingA = isVehicle ? 0 : this.buildingMask[s.nz * NAV_SIZE + s.nx];
    const allowBuildingB = isVehicle ? 0 : this.buildingMask[g.nz * NAV_SIZE + g.nx];

    if (!Number.isFinite(this.getCellCost(s.nz * NAV_SIZE + s.nx, costGrid, 0, allowBuildingA, allowBuildingB))) {
      const altStart = this.findNearestPassable(s.nx, s.nz, costGrid, allowBuildingA, allowBuildingB);
      if (!altStart) return [{ x: goalX, z: goalZ }];
      s = altStart;
    }

    let exactGoalReachable = true;
    if (!Number.isFinite(this.getCellCost(g.nz * NAV_SIZE + g.nx, costGrid, 0, allowBuildingA, allowBuildingB))) {
      exactGoalReachable = false;
      const altGoal = this.findNearestPassable(g.nx, g.nz, costGrid, allowBuildingA, allowBuildingB);
      if (!altGoal) return [{ x: goalX, z: goalZ }];
      g = altGoal;
    }

    if (s.nx === g.nx && s.nz === g.nz) {
      return [exactGoalReachable ? { x: goalX, z: goalZ } : this.navToWorld(g.nx, g.nz)];
    }

    // Advance visit stamp (handle wraparound safely)
    this.curStamp++;
    if (this.curStamp === 0xffffffff) {
      this.openStamp.fill(0);
      this.closedStamp.fill(0);
      this.curStamp = 1;
    }
    const stamp = this.curStamp;

    const startIdx = s.nz * NAV_SIZE + s.nx;
    const goalIdx = g.nz * NAV_SIZE + g.nx;

    this.heap.clear();
    this.gScore[startIdx] = 0;
    this.cameFrom[startIdx] = -1;
    this.openStamp[startIdx] = stamp;
    const startH = this.heuristic(s.nx, s.nz, g.nx, g.nz, minCost);
    this.heap.push(startIdx, startH);

    let bestPartialIdx = startIdx;
    let bestPartialH = startH;
    let found = false;
    let expansions = 0;

    while (this.heap.size > 0 && expansions < MAX_EXPANSIONS) {
      const current = this.heap.pop();
      if (this.closedStamp[current] === stamp) continue;
      if (current === goalIdx) {
        found = true;
        break;
      }
      this.closedStamp[current] = stamp;
      expansions++;

      const cx = current % NAV_SIZE;
      const cz = (current - cx) / NAV_SIZE;
      const currentG = this.gScore[current];

      for (let d = 0; d < DIRS.length; d++) {
        const dir = DIRS[d];
        const nx = cx + dir.dx;
        const nz = cz + dir.dz;
        if (nx < 0 || nx >= NAV_SIZE || nz < 0 || nz >= NAV_SIZE) continue;
        const nIdx = nz * NAV_SIZE + nx;
        if (this.closedStamp[nIdx] === stamp) continue;

        const cellCost = this.getCellCost(nIdx, costGrid, heatWeight, allowBuildingA, allowBuildingB);
        if (!Number.isFinite(cellCost)) continue;

        // Prevent diagonal corner-clipping through impassable building/water cells
        if (dir.dx !== 0 && dir.dz !== 0) {
          const adj1 = this.getCellCost(cz * NAV_SIZE + nx, costGrid, 0, allowBuildingA, allowBuildingB);
          const adj2 = this.getCellCost(nz * NAV_SIZE + cx, costGrid, 0, allowBuildingA, allowBuildingB);
          if (!Number.isFinite(adj1) || !Number.isFinite(adj2)) continue;
        }

        const tentativeG = currentG + cellCost * dir.dist;
        if (this.openStamp[nIdx] !== stamp || tentativeG < this.gScore[nIdx]) {
          this.cameFrom[nIdx] = current;
          this.gScore[nIdx] = tentativeG;
          this.openStamp[nIdx] = stamp;
          const h = this.heuristic(nx, nz, g.nx, g.nz, minCost);
          this.heap.push(nIdx, tentativeG + h);
          if (h < bestPartialH) {
            bestPartialH = h;
            bestPartialIdx = nIdx;
          }
        }
      }
    }

    const endNode = found ? goalIdx : bestPartialIdx;
    const rev: Vec2[] = [];
    let cur = endNode;
    while (cur !== -1 && cur !== startIdx) {
      const cx = cur % NAV_SIZE;
      const cz = (cur - cx) / NAV_SIZE;
      rev.push(this.navToWorld(cx, cz));
      cur = this.cameFrom[cur];
    }

    if (rev.length === 0) {
      return [exactGoalReachable ? { x: goalX, z: goalZ } : this.navToWorld(g.nx, g.nz)];
    }

    rev.reverse();
    if (found && exactGoalReachable) {
      rev[rev.length - 1] = { x: goalX, z: goalZ };
    }

    const smoothed = this.smoothPath(
      [{ x: startX, z: startZ }, ...rev],
      costGrid,
      heatWeight,
      allowBuildingA,
      allowBuildingB,
      preferRoad && isVehicle
    );

    // Strip leading start coordinate so units head straight to waypoint[0]
    if (smoothed.length > 1) {
      smoothed.shift();
    }
    return smoothed;
  }

  getDangerHeatSnapshot(): number[] {
    return Array.from(this.dangerHeat);
  }

  loadDangerHeatSnapshot(data: number[] | undefined): void {
    this.dangerHeat.fill(0);
    if (!data) return;
    const n = Math.min(NAV_TOTAL, data.length);
    for (let i = 0; i < n; i++) {
      this.dangerHeat[i] = data[i];
    }
  }
}
