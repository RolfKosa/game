import { CELL_SIZE, EYE_HEIGHT, GRID_SIZE, MAP_SIZE, TORSO_HEIGHT } from '../constants';
import type { CoverLensData, ResolvedPosture, TreeState, WorldBuildingState } from '../types';
import type { LosQueryResult, MobileCoverEntry } from './api';
import { getBuildingOcclusionHeight, isPointInBuildingBox } from './buildings';
import type { TerrainHeightmap } from './heightmap';
import { SURFACE_CODE } from './heightmap';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 2D ray-vs-circle intersection test along t in [0, 1]. Returns entry t or -1. */
function segmentCircleHitT(
  sx: number,
  sz: number,
  dx: number,
  dz: number,
  cx: number,
  cz: number,
  radius: number
): number {
  const fx = sx - cx;
  const fz = sz - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-8) return -1;
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - radius * radius;
  let disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  disc = Math.sqrt(disc);
  const t1 = (-b - disc) / (2 * a);
  const t2 = (-b + disc) / (2 * a);
  if (t1 >= 0 && t1 <= 1) return t1;
  if (t2 >= 0 && t2 <= 1 && t1 < 0) return 0; // starts inside circle
  return -1;
}

/** 2D ray-vs-oriented-box slab test along t in [tMin, tMax]. Returns entry t or -1. */
function segmentObbHitT(
  sx: number,
  sz: number,
  tx: number,
  tz: number,
  bx: number,
  bz: number,
  halfW: number,
  halfD: number,
  rotation: number,
  tMin: number,
  tMax: number
): number {
  const cos = Math.cos(-rotation);
  const sin = Math.sin(-rotation);
  const rx1 = sx - bx;
  const rz1 = sz - bz;
  const lx1 = rx1 * cos - rz1 * sin;
  const lz1 = rx1 * sin + rz1 * cos;

  const rx2 = tx - bx;
  const rz2 = tz - bz;
  const lx2 = rx2 * cos - rz2 * sin;
  const lz2 = rx2 * sin + rz2 * cos;

  const dx = lx2 - lx1;
  const dz = lz2 - lz1;

  let t0 = tMin;
  let t1 = tMax;

  if (Math.abs(dx) < 1e-7) {
    if (lx1 < -halfW || lx1 > halfW) return -1;
  } else {
    const inv = 1 / dx;
    let ta = (-halfW - lx1) * inv;
    let tb = (halfW - lx1) * inv;
    if (ta > tb) {
      const tmp = ta;
      ta = tb;
      tb = tmp;
    }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }

  if (Math.abs(dz) < 1e-7) {
    if (lz1 < -halfD || lz1 > halfD) return -1;
  } else {
    const inv = 1 / dz;
    let ta = (-halfD - lz1) * inv;
    let tb = (halfD - lz1) * inv;
    if (ta > tb) {
      const tmp = ta;
      ta = tb;
      tb = tmp;
    }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }

  return t0;
}

function getPostureHeights(posture: ResolvedPosture): { eye: number; torso: number } {
  switch (posture) {
    case 'STAND':
      return { eye: EYE_HEIGHT.STAND, torso: TORSO_HEIGHT.STAND };
    case 'CROUCH':
      return { eye: EYE_HEIGHT.CROUCH, torso: TORSO_HEIGHT.CROUCH };
    case 'PRONE':
      return { eye: EYE_HEIGHT.PRONE, torso: TORSO_HEIGHT.PRONE };
    case 'DOWNED':
    case 'CARRIED':
    case 'DRAGGED':
      return { eye: EYE_HEIGHT.DOWNED, torso: 0.14 };
  }
}

export class CoverLensSystem {
  private heightmap: TerrainHeightmap;
  private getTrees: () => TreeState[];
  private getBuildings: () => WorldBuildingState[];
  private mobileCovers: MobileCoverEntry[] = [];
  private smokes: { x: number; z: number; radius: number }[] = [];
  private raycastCount = 0;

  constructor(
    heightmap: TerrainHeightmap,
    getTrees: () => TreeState[],
    getBuildings: () => WorldBuildingState[]
  ) {
    this.heightmap = heightmap;
    this.getTrees = getTrees;
    this.getBuildings = getBuildings;
  }

  setMobileCovers(entries: MobileCoverEntry[]): void {
    this.mobileCovers = entries;
  }

  setActiveSmokes(smokes: { x: number; z: number; radius: number }[]): void {
    this.smokes = smokes;
  }

  getRaycastCount(): number {
    return this.raycastCount;
  }

  resetRaycastCount(): void {
    this.raycastCount = 0;
  }

  /**
   * 2.5D DDA heightmap raymarch + obstacle tests (smoke, buildings, mobile vehicles, standing trees).
   */
  private castRay(
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    ty: number,
    tz: number
  ): { hit: boolean; occludedBy: LosQueryResult['occludedBy']; t: number } {
    this.raycastCount++;

    const dx = tx - sx;
    const dy = ty - sy;
    const dz = tz - sz;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 0.6) {
      return { hit: false, occludedBy: 'NONE', t: 1 };
    }

    let bestT = 1.01;
    let bestBy: LosQueryResult['occludedBy'] = 'NONE';

    // 1. Smoke clouds (fast 2D circle test; smoke blocks full sightline)
    for (let i = 0; i < this.smokes.length; i++) {
      const sm = this.smokes[i];
      if (sm.radius <= 0.1) continue;
      const t = segmentCircleHitT(sx, sz, dx, dz, sm.x, sm.z, sm.radius);
      if (t >= 0 && t < bestT) {
        const rayY = sy + dy * t;
        const groundY = this.heightmap.getHeightAt(sx + dx * t, sz + dz * t);
        if (rayY <= groundY + sm.radius * 1.45) {
          bestT = t;
          bestBy = 'SMOKE';
        }
      }
    }

    // 2. 2D DDA heightmap march (with shooter parapet grace so peeking shooters don't self-blind)
    const startGrace = Math.min(2.2, horizDist * 0.25) / horizDist;
    const endGrace = 1.0 - Math.min(0.45, horizDist * 0.08) / horizDist;

    const heights = this.heightmap.heights;
    const baseHeights = this.heightmap.baseHeights;
    const surface = this.heightmap.surface;

    const x0 = clamp(sx / CELL_SIZE, 0.001, GRID_SIZE - 0.001);
    const z0 = clamp(sz / CELL_SIZE, 0.001, GRID_SIZE - 0.001);
    const x1 = clamp(tx / CELL_SIZE, 0.001, GRID_SIZE - 0.001);
    const z1 = clamp(tz / CELL_SIZE, 0.001, GRID_SIZE - 0.001);
    const rdx = x1 - x0;
    const rdz = z1 - z0;

    let gx = Math.floor(x0);
    let gz = Math.floor(z0);
    const endGx = Math.floor(x1);
    const endGz = Math.floor(z1);

    const stepX = rdx > 0 ? 1 : rdx < 0 ? -1 : 0;
    const stepZ = rdz > 0 ? 1 : rdz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(1 / rdx) : 1e9;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / rdz) : 1e9;
    let tMaxX = stepX > 0 ? (gx + 1 - x0) * tDeltaX : stepX < 0 ? (x0 - gx) * tDeltaX : 1e9;
    let tMaxZ = stepZ > 0 ? (gz + 1 - z0) * tDeltaZ : stepZ < 0 ? (z0 - gz) * tDeltaZ : 1e9;

    let t = 0;
    const maxSteps = GRID_SIZE * 2;
    for (let step = 0; step < maxSteps; step++) {
      if (t >= bestT || t > endGrace) break;
      if (t >= startGrace && gx >= 0 && gx < GRID_SIZE && gz >= 0 && gz < GRID_SIZE) {
        const idx = gz * GRID_SIZE + gx;
        const h = heights[idx];
        const rayY = sy + dy * t;
        if (h > rayY + 0.06) {
          bestT = t;
          // Classify raised trench parapet / berm occlusion separately
          const isTrenchBerm =
            surface[idx] === SURFACE_CODE.TRENCH || h > baseHeights[idx] + 0.1;
          bestBy = isTrenchBerm ? 'TRENCH_WALL' : 'TERRAIN';
          break;
        }
      }
      if (gx === endGx && gz === endGz) break;
      if (tMaxX < tMaxZ) {
        t = tMaxX;
        tMaxX += tDeltaX;
        gx += stepX;
      } else {
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        gz += stepZ;
      }
    }

    // 3. Intact world buildings (skip if shooter or target is inside that building firing from window/roof)
    const buildings = this.getBuildings();
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.collapsed || b.intactFloors <= 0) continue;
      if (isPointInBuildingBox(b, sx, sz, 0.35) || isPointInBuildingBox(b, tx, tz, 0.35)) {
        continue;
      }
      const hitT = segmentObbHitT(
        sx,
        sz,
        tx,
        tz,
        b.x,
        b.z,
        b.width * 0.5,
        b.depth * 0.5,
        b.rotation,
        0.01,
        Math.min(0.99, bestT)
      );
      if (hitT >= 0) {
        const rayY = sy + dy * hitT;
        const occTop = b.y + getBuildingOcclusionHeight(b);
        if (rayY >= b.y - 0.5 && rayY <= occTop) {
          bestT = hitT;
          bestBy = 'BUILDING';
        }
      }
    }

    // 4. Mobile vehicles (hard armor cover)
    for (let i = 0; i < this.mobileCovers.length; i++) {
      const v = this.mobileCovers[i];
      // Ignore if shooter or target is the vehicle itself
      if (Math.hypot(sx - v.x, sz - v.z) < 0.7 || Math.hypot(tx - v.x, tz - v.z) < 0.7) {
        continue;
      }
      const hitT = segmentObbHitT(
        sx,
        sz,
        tx,
        tz,
        v.x,
        v.z,
        v.halfLength,
        v.halfWidth,
        v.facing,
        startGrace,
        Math.min(0.99, bestT)
      );
      if (hitT >= 0) {
        const rayY = sy + dy * hitT;
        if (rayY >= v.y - 0.3 && rayY <= v.y + v.height) {
          bestT = hitT;
          bestBy = 'VEHICLE';
        }
      }
    }

    // 5. Standing tree trunks (tight cylinder test for realistic forest/hedgerow peeking)
    const trees = this.getTrees();
    const minRx = Math.min(sx, tx) - 2;
    const maxRx = Math.max(sx, tx) + 2;
    const minRz = Math.min(sz, tz) - 2;
    const maxRz = Math.max(sz, tz) + 2;

    for (let i = 0; i < trees.length; i++) {
      const tr = trees[i];
      if (!tr.standing) continue;
      if (tr.x < minRx || tr.x > maxRx || tr.z < minRz || tr.z > maxRz) continue;
      const tHit = segmentCircleHitT(sx, sz, dx, dz, tr.x, tr.z, tr.radius * 1.1);
      if (tHit >= startGrace && tHit <= endGrace && tHit < bestT) {
        const rayY = sy + dy * tHit;
        if (rayY >= tr.y - 0.2 && rayY <= tr.y + tr.height * 0.85) {
          bestT = tHit;
          bestBy = 'TREE';
        }
      }
    }

    return {
      hit: bestBy !== 'NONE',
      occludedBy: bestBy,
      t: bestBy !== 'NONE' ? bestT : 1,
    };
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
    const heights = getPostureHeights(targetPosture);
    const eyeY = targetHeightBase + heights.eye;
    const eyeRay = this.castRay(sx, sy, sz, tx, eyeY, tz);

    if (eyeRay.hit) {
      return {
        status: 'FULL_COVER',
        occludedBy: eyeRay.occludedBy,
        hitPoint: {
          x: sx + (tx - sx) * eyeRay.t,
          y: sy + (eyeY - sy) * eyeRay.t,
          z: sz + (tz - sz) * eyeRay.t,
        },
      };
    }

    const torsoY = targetHeightBase + heights.torso;
    const torsoRay = this.castRay(sx, sy, sz, tx, torsoY, tz);

    if (torsoRay.hit) {
      return {
        status: 'HULL_DOWN',
        occludedBy: torsoRay.occludedBy,
        hitPoint: {
          x: sx + (tx - sx) * torsoRay.t,
          y: sy + (torsoY - sy) * torsoRay.t,
          z: sz + (tz - sz) * torsoRay.t,
        },
      };
    }

    return {
      status: 'EXPOSED',
      occludedBy: 'NONE',
      hitPoint: null,
    };
  }

  /**
   * Computes a fast crisp cover-lens overlay grid centered at (originX, originZ).
   * Cell codes: 0 = out of enemy range, 1 = FULL_COVER (blue), 2 = single LOS (orange), 3 = crossfire 2+ (red).
   */
  computeCoverLens(
    originX: number,
    originZ: number,
    size: number,
    resolution: number,
    enemyObservers: { x: number; y: number; z: number; range: number }[]
  ): CoverLensData {
    const res = Math.max(16, Math.min(192, Math.floor(resolution) || 96));
    const cells = new Uint8Array(res * res);
    if (enemyObservers.length === 0 || size <= 0) {
      return { originX, originZ, size, resolution: res, cells };
    }

    const half = size * 0.5;
    const minLensX = originX - half;
    const minLensZ = originZ - half;
    const maxLensX = originX + half;
    const maxLensZ = originZ + half;
    const step = size / res;

    // Filter observers whose range circle intersects the lens square
    const obsCountMax = enemyObservers.length;
    const obsX = new Float32Array(obsCountMax);
    const obsY = new Float32Array(obsCountMax);
    const obsZ = new Float32Array(obsCountMax);
    const obsRangeSq = new Float32Array(obsCountMax);
    let obsCount = 0;

    for (let i = 0; i < obsCountMax; i++) {
      const o = enemyObservers[i];
      const cx = clamp(o.x, minLensX, maxLensX);
      const cz = clamp(o.z, minLensZ, maxLensZ);
      const dx = o.x - cx;
      const dz = o.z - cz;
      if (dx * dx + dz * dz <= o.range * o.range) {
        obsX[obsCount] = o.x;
        obsY[obsCount] = o.y;
        obsZ[obsCount] = o.z;
        obsRangeSq[obsCount] = o.range * o.range;
        obsCount++;
      }
    }

    if (obsCount === 0) {
      return { originX, originZ, size, resolution: res, cells };
    }

    // Pre-pack intact buildings overlapping the union of lens and observers
    let unionMinX = minLensX;
    let unionMaxX = maxLensX;
    let unionMinZ = minLensZ;
    let unionMaxZ = maxLensZ;
    for (let i = 0; i < obsCount; i++) {
      if (obsX[i] < unionMinX) unionMinX = obsX[i];
      if (obsX[i] > unionMaxX) unionMaxX = obsX[i];
      if (obsZ[i] < unionMinZ) unionMinZ = obsZ[i];
      if (obsZ[i] > unionMaxZ) unionMaxZ = obsZ[i];
    }

    const allBuildings = this.getBuildings();
    const bX = new Float32Array(allBuildings.length);
    const bZ = new Float32Array(allBuildings.length);
    const bHW = new Float32Array(allBuildings.length);
    const bHD = new Float32Array(allBuildings.length);
    const bCos = new Float32Array(allBuildings.length);
    const bSin = new Float32Array(allBuildings.length);
    const bMinY = new Float32Array(allBuildings.length);
    const bMaxY = new Float32Array(allBuildings.length);
    const bMinX = new Float32Array(allBuildings.length);
    const bMaxX = new Float32Array(allBuildings.length);
    const bMinZ = new Float32Array(allBuildings.length);
    const bMaxZ = new Float32Array(allBuildings.length);
    let bCount = 0;
    for (let i = 0; i < allBuildings.length; i++) {
      const b = allBuildings[i];
      if (b.collapsed || b.intactFloors <= 0) continue;
      const hw = b.width * 0.5;
      const hd = b.depth * 0.5;
      const rad = Math.hypot(hw, hd) + 0.5;
      const mnX = b.x - rad;
      const mxX = b.x + rad;
      const mnZ = b.z - rad;
      const mxZ = b.z + rad;
      if (mxX < unionMinX || mnX > unionMaxX || mxZ < unionMinZ || mnZ > unionMaxZ) continue;
      bX[bCount] = b.x;
      bZ[bCount] = b.z;
      bHW[bCount] = hw;
      bHD[bCount] = hd;
      bCos[bCount] = Math.cos(-b.rotation);
      bSin[bCount] = Math.sin(-b.rotation);
      bMinY[bCount] = b.y - 0.5;
      bMaxY[bCount] = b.y + getBuildingOcclusionHeight(b);
      bMinX[bCount] = mnX;
      bMaxX[bCount] = mxX;
      bMinZ[bCount] = mnZ;
      bMaxZ[bCount] = mxZ;
      bCount++;
    }

    // Pre-pack active smoke clouds
    const sCount = this.smokes.length;
    const sX = new Float32Array(sCount);
    const sZ = new Float32Array(sCount);
    const sR = new Float32Array(sCount);
    for (let i = 0; i < sCount; i++) {
      sX[i] = this.smokes[i].x;
      sZ[i] = this.smokes[i].z;
      sR[i] = this.smokes[i].radius;
    }

    const heights = this.heightmap.heights;
    const marchStep = 3.0;
    const invCell = 1 / CELL_SIZE;
    const standEye = EYE_HEIGHT.STAND;
    let rayTally = 0;

    for (let cz = 0; cz < res; cz++) {
      const wz = minLensZ + (cz + 0.5) * step;
      if (wz < 0 || wz >= MAP_SIZE) continue;
      const gzc = clamp((wz * invCell) | 0, 0, GRID_SIZE - 1);
      const rowOffset = cz * res;
      const gzcRow = gzc * GRID_SIZE;

      for (let cx = 0; cx < res; cx++) {
        const wx = minLensX + (cx + 0.5) * step;
        if (wx < 0 || wx >= MAP_SIZE) continue;
        const gxc = clamp((wx * invCell) | 0, 0, GRID_SIZE - 1);
        const wy = heights[gzcRow + gxc] + standEye;

        let inRange = false;
        let losCount = 0;

        for (let oi = 0; oi < obsCount; oi++) {
          const ox = obsX[oi];
          const oy = obsY[oi];
          const oz = obsZ[oi];
          const dx = wx - ox;
          const dz = wz - oz;
          const dSq = dx * dx + dz * dz;
          if (dSq > obsRangeSq[oi]) continue;
          inRange = true;
          rayTally++;

          const dist = Math.sqrt(dSq);
          if (dist < 1.2) {
            losCount++;
            if (losCount >= 2) break;
            continue;
          }

          let blocked = false;
          const dy = wy - oy;

          // Smoke check
          for (let si = 0; si < sCount; si++) {
            const tHit = segmentCircleHitT(ox, oz, dx, dz, sX[si], sZ[si], sR[si]);
            if (tHit >= 0) {
              blocked = true;
              break;
            }
          }

          // Fast fixed-step heightmap raymarch
          if (!blocked) {
            const nSteps = (dist / marchStep) | 0;
            const scale = marchStep / dist;
            const sxStep = dx * scale;
            const szStep = dz * scale;
            const syStep = dy * scale;
            let px = ox + sxStep;
            let py = oy + syStep;
            let pz = oz + szStep;
            for (let k = 1; k < nSteps; k++) {
              const igx = (px * invCell) | 0;
              const igz = (pz * invCell) | 0;
              if (igx >= 0 && igx < GRID_SIZE && igz >= 0 && igz < GRID_SIZE) {
                if (heights[(igz << 8) + igx] > py + 0.08) {
                  blocked = true;
                  break;
                }
              }
              px += sxStep;
              py += syStep;
              pz += szStep;
            }
          }

          // Intact buildings check with fast world AABB reject
          if (!blocked && bCount > 0) {
            const rMinX = ox < wx ? ox : wx;
            const rMaxX = ox > wx ? ox : wx;
            const rMinZ = oz < wz ? oz : wz;
            const rMaxZ = oz > wz ? oz : wz;

            for (let bi = 0; bi < bCount; bi++) {
              if (rMaxX < bMinX[bi] || rMinX > bMaxX[bi] || rMaxZ < bMinZ[bi] || rMinZ > bMaxZ[bi]) {
                continue;
              }
              const rx1 = ox - bX[bi];
              const rz1 = oz - bZ[bi];
              const lx1 = rx1 * bCos[bi] - rz1 * bSin[bi];
              const lz1 = rx1 * bSin[bi] + rz1 * bCos[bi];
              const rx2 = wx - bX[bi];
              const rz2 = wz - bZ[bi];
              const lx2 = rx2 * bCos[bi] - rz2 * bSin[bi];
              const lz2 = rx2 * bSin[bi] + rz2 * bCos[bi];
              const hw = bHW[bi];
              const hd = bHD[bi];
              if (Math.abs(lx1) <= hw + 0.3 && Math.abs(lz1) <= hd + 0.3) continue;
              if (Math.abs(lx2) <= hw + 0.3 && Math.abs(lz2) <= hd + 0.3) continue;

              const ldx = lx2 - lx1;
              const ldz = lz2 - lz1;
              let t0 = 0.01;
              let t1 = 0.99;
              if (Math.abs(ldx) < 1e-6) {
                if (lx1 < -hw || lx1 > hw) continue;
              } else {
                const inv = 1 / ldx;
                let ta = (-hw - lx1) * inv;
                let tb = (hw - lx1) * inv;
                if (ta > tb) {
                  const tmp = ta;
                  ta = tb;
                  tb = tmp;
                }
                if (ta > t0) t0 = ta;
                if (tb < t1) t1 = tb;
                if (t0 > t1) continue;
              }
              if (Math.abs(ldz) < 1e-6) {
                if (lz1 < -hd || lz1 > hd) continue;
              } else {
                const inv = 1 / ldz;
                let ta = (-hd - lz1) * inv;
                let tb = (hd - lz1) * inv;
                if (ta > tb) {
                  const tmp = ta;
                  ta = tb;
                  tb = tmp;
                }
                if (ta > t0) t0 = ta;
                if (tb < t1) t1 = tb;
                if (t0 > t1) continue;
              }
              const hitY = oy + dy * t0;
              if (hitY >= bMinY[bi] && hitY <= bMaxY[bi]) {
                blocked = true;
                break;
              }
            }
          }

          if (!blocked) {
            losCount++;
            if (losCount >= 2) break; // early exit: already crossfire!
          }
        }

        if (!inRange) {
          cells[rowOffset + cx] = 0;
        } else if (losCount === 0) {
          cells[rowOffset + cx] = 1; // FULL_COVER (blue)
        } else if (losCount === 1) {
          cells[rowOffset + cx] = 2; // Single enemy LOS (orange)
        } else {
          cells[rowOffset + cx] = 3; // Crossfire 2+ (red)
        }
      }
    }

    this.raycastCount += rayTally;
    return { originX, originZ, size, resolution: res, cells };
  }
}
