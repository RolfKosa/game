import { UNIT_SPECS } from '../constants';
import type { DrillKind, Faction, ResolvedPosture, SoldierState, SquadState, Vec2 } from '../types';
import {
  findNearbyEnemyDroneThreat,
  findNearestHostileSquadCenter,
  throwFragGrenade,
  throwSmokeGrenade,
} from '../combat/ballistics';
import {
  clamp,
  dist2D,
  normalizeAngle,
  oppositeFaction,
  stepAngleToward,
  type SimContext,
} from '../combat/context';

export const WEST_NAMES = [
  'Becker', 'Hoffmann', 'Schulz', 'Wagner', 'Richter', 'Klein', 'Krüger', 'Brandt',
  'Weber', 'Neumann', 'Schäfer', 'Meyer', 'Keller', 'Hartmann', 'Vogel', 'Krause',
  'Zimmermann', 'Braun', 'Miller', 'Kowalski', 'Laurent', 'Lindner', 'Berger', 'Fuchs',
  'Lang', 'Schmitt', 'Bauer', 'Wolf', 'Seidel', 'Frank', 'Albrecht', 'Stein',
] as const;

export const EAST_NAMES = [
  'Volkov', 'Sokolov', 'Morozov', 'Petrov', 'Ivanov', 'Kuznetsov', 'Lebedev', 'Novikov',
  'Smirnov', 'Kozlov', 'Orlov', 'Mikhailov', 'Fedorov', 'Antonov', 'Tarasov', 'Makarov',
  'Bogdanov', 'Zaitsev', 'Pavlov', 'Sorokin', 'Belov', 'Gusev', 'Kiselev', 'Karpov',
  'Titov', 'Semenov', 'Nikitin', 'Alekseev', 'Danilov', 'Kovalev', 'Rybakov', 'Egorov',
] as const;

export function pickSoldierName(ctx: SimContext, faction: Faction): string {
  const pool = faction === 'WEST' ? WEST_NAMES : EAST_NAMES;
  return ctx.rng.pick(pool);
}

function splitFireTeams(ctx: SimContext, squad: SquadState): void {
  const active: SoldierState[] = [];
  for (const id of squad.soldierIds) {
    const s = ctx.getSoldierById(id);
    if (s && s.alive && !s.downed) active.push(s);
  }
  squad.aliveCount = active.length;
  squad.downedCount = squad.soldierIds
    .map((id) => ctx.getSoldierById(id))
    .filter((s): s is SoldierState => !!s && s.alive && s.downed).length;

  if (active.length === 0) {
    squad.fireTeamA = [];
    squad.fireTeamB = [];
    return;
  }

  let cx = 0;
  let cz = 0;
  let supSum = 0;
  let morSum = 0;
  let contact = false;
  for (const s of active) {
    cx += s.x;
    cz += s.z;
    supSum += s.suppression;
    morSum += s.morale;
    if (s.inContact) contact = true;
  }
  squad.center = { x: cx / active.length, z: cz / active.length };
  squad.avgSuppression = supSum / active.length;
  squad.morale = morSum / active.length;
  squad.inContact = contact;

  // Base of Fire (MG, Marksman, half rifles) vs Maneuver Element (AT, Engineers, other rifles)
  const teamA: number[] = [];
  const teamB: number[] = [];
  for (let i = 0; i < active.length; i++) {
    const s = active[i];
    if (s.role === 'MG' || s.role === 'MARKSMAN') teamA.push(s.id);
    else if (s.role === 'AT' || s.role === 'ENGINEER' || s.role === 'FPV_OP') teamB.push(s.id);
    else if (teamA.length <= teamB.length) teamA.push(s.id);
    else teamB.push(s.id);
  }
  if (teamA.length === 0 && teamB.length > 0) teamA.push(teamB.shift()!);
  squad.fireTeamA = teamA;
  squad.fireTeamB = teamB;
}

function resolveAutoDrill(ctx: SimContext, squad: SquadState, enemyCenter: Vec2 | null): DrillKind {
  if (squad.kind === 'MEDEVAC_TEAM') return 'DEFAULT';
  if (squad.morale < 28 || (squad.avgSuppression > 82 && squad.aliveCount <= 2)) {
    return 'TACTICAL_RETREAT';
  }
  if (squad.garrisonBuildingId !== null) {
    return 'HOUSE_ASSAULT';
  }
  if (enemyCenter) {
    const d = dist2D(squad.center.x, squad.center.z, enemyCenter.x, enemyCenter.z);
    const enemyTrench = ctx.world.getTrenchAt(enemyCenter.x, enemyCenter.z);
    const enemyBuilding = ctx.world.getBuildingAt(enemyCenter.x, enemyCenter.z, 8);
    if (enemyBuilding && !enemyBuilding.collapsed && d < 46) {
      return 'HOUSE_ASSAULT';
    }
    if (enemyTrench && d < 52) {
      return 'TRENCH_ASSAULT';
    }
    if (squad.kind === 'MG_TEAM' || squad.kind === 'AT_TEAM') {
      return 'SUPPORT_BY_FIRE';
    }
    if (squad.inContact && d < 55 && squad.smokeCooldown <= 0 && squad.avgSuppression > 30) {
      return 'SMOKE_ASSAULT';
    }
    if (squad.inContact && d < 62 && squad.aliveCount >= 4) {
      return 'SQUAD_ASSAULT';
    }
  }
  return 'DEFAULT';
}

function findSquadSmokeThrower(ctx: SimContext, squad: SquadState): SoldierState | undefined {
  for (const id of squad.soldierIds) {
    const s = ctx.getSoldierById(id);
    if (s && s.alive && !s.downed && s.smokeGrenades > 0 && s.rescueState === 'NONE') return s;
  }
  return undefined;
}

function findSquadGrenadier(ctx: SimContext, squad: SquadState): SoldierState | undefined {
  for (const id of squad.soldierIds) {
    const s = ctx.getSoldierById(id);
    if (s && s.alive && !s.downed && s.grenades > 0 && s.rescueState === 'NONE') return s;
  }
  return undefined;
}

function stepSquadCoordinator(ctx: SimContext, squad: SquadState, dt: number): void {
  splitFireTeams(ctx, squad);
  if (squad.aliveCount === 0) {
    squad.drillStage = 'IDLE';
    return;
  }

  squad.smokeCooldown = Math.max(0, squad.smokeCooldown - dt);
  squad.grenadeCooldown = Math.max(0, squad.grenadeCooldown - dt);
  squad.boundTimer += dt;

  const enemyCenter = findNearestHostileSquadCenter(ctx, squad.faction, squad.center.x, squad.center.z, 92);
  squad.activeDrill = squad.drill === 'AUTO' ? resolveAutoDrill(ctx, squad, enemyCenter) : squad.drill;

  // Garrison handling overrides movement stage
  if (squad.order === 'GARRISON' && squad.garrisonBuildingId !== null) {
    const b = ctx.world.getBuildingById(squad.garrisonBuildingId);
    if (!b || b.collapsed) {
      squad.garrisonBuildingId = null;
      squad.order = 'IDLE';
    } else {
      squad.drillStage = squad.inContact ? 'WIN_FIREFIGHT' : 'HOLDING';
      return;
    }
  }

  const friendlyHq = ctx.getFactionBuildings(squad.faction, 'HQ', true)[0];
  const fallbackPos: Vec2 = friendlyHq
    ? { x: friendlyHq.x, z: friendlyHq.z }
    : ctx.world.getDepots()[squad.faction];

  switch (squad.activeDrill) {
    case 'TACTICAL_RETREAT': {
      squad.order = 'RETREAT';
      squad.orderTarget = fallbackPos;
      if (squad.smokeCooldown <= 0 && enemyCenter) {
        const thrower = findSquadSmokeThrower(ctx, squad);
        if (thrower) {
          const sx = (squad.center.x + enemyCenter.x) * 0.5;
          const sz = (squad.center.z + enemyCenter.z) * 0.5;
          if (throwSmokeGrenade(ctx, thrower, sx, sz)) {
            squad.smokeCooldown = 22;
            squad.drillStage = 'SMOKE_OUT';
            return;
          }
        }
      }
      squad.drillStage = 'FALLING_BACK';
      if (dist2D(squad.center.x, squad.center.z, fallbackPos.x, fallbackPos.z) < 18) {
        squad.order = 'IDLE';
        squad.drillStage = 'HOLDING';
      }
      return;
    }

    case 'SUPPORT_BY_FIRE': {
      squad.drillStage = squad.inContact ? 'WIN_FIREFIGHT' : squad.order === 'MOVE' ? 'MOVING' : 'ALL_ROUND_WATCH';
      return;
    }

    case 'SMOKE_ASSAULT': {
      if (enemyCenter && squad.smokeCooldown <= 0) {
        const thrower = findSquadSmokeThrower(ctx, squad);
        if (thrower) {
          const sx = squad.center.x + (enemyCenter.x - squad.center.x) * 0.55;
          const sz = squad.center.z + (enemyCenter.z - squad.center.z) * 0.55;
          if (throwSmokeGrenade(ctx, thrower, sx, sz)) {
            squad.smokeCooldown = 20;
            squad.boundTimer = 0;
            squad.drillStage = 'SMOKE_OUT';
            return;
          }
        }
      }
      if (squad.boundTimer < 4.5 && enemyCenter) {
        squad.drillStage = 'SMOKE_OUT';
      } else if (enemyCenter) {
        squad.drillStage = dist2D(squad.center.x, squad.center.z, enemyCenter.x, enemyCenter.z) < 22 ? 'ASSAULT_THROUGH' : 'BOUNDING';
        if (squad.order === 'IDLE' || squad.order === 'ATTACK_MOVE') {
          squad.orderTarget = enemyCenter;
        }
      } else {
        squad.drillStage = 'MOVING';
      }
      return;
    }

    case 'SQUAD_ASSAULT': {
      if (!enemyCenter) {
        squad.drillStage = squad.order === 'MOVE' || squad.order === 'ATTACK_MOVE' ? 'MOVING' : 'ALL_ROUND_WATCH';
        return;
      }
      const d = dist2D(squad.center.x, squad.center.z, enemyCenter.x, enemyCenter.z);
      if (d < 16) {
        squad.drillStage = 'ASSAULT_THROUGH';
      } else if (squad.boundTimer > 7.5) {
        squad.boundTimer = 0;
        squad.boundPhase = (squad.boundPhase + 1) % 3;
      }
      if (squad.boundPhase === 0) {
        squad.drillStage = 'WIN_FIREFIGHT';
      } else if (squad.boundPhase === 1) {
        squad.drillStage = 'FLANKING';
        // Assign flank maneuver waypoints to fireTeamB
        const dx = enemyCenter.x - squad.center.x;
        const dz = enemyCenter.z - squad.center.z;
        const len = Math.hypot(dx, dz) || 1;
        const side = squad.id % 2 === 0 ? 1 : -1;
        const fx = enemyCenter.x - (dz / len) * 20 * side;
        const fz = enemyCenter.z + (dx / len) * 20 * side;
        const clamped = ctx.clampToMap(fx, fz, 10);
        for (const sid of squad.fireTeamB) {
          const s = ctx.getSoldierById(sid);
          if (s && s.alive && !s.downed && s.rescueState === 'NONE') {
            s.targetPos = clamped;
            if (s.path.length === 0) {
              s.path = [clamped];
            }
          }
        }
      } else {
        squad.drillStage = 'BOUNDING';
      }
      return;
    }

    case 'TRENCH_ASSAULT': {
      if (!enemyCenter) {
        squad.drillStage = squad.order === 'IDLE' ? 'HOLDING' : 'MOVING';
        return;
      }
      const d = dist2D(squad.center.x, squad.center.z, enemyCenter.x, enemyCenter.z);
      if (d <= 26 && squad.grenadeCooldown <= 0) {
        const g = findSquadGrenadier(ctx, squad);
        if (g && throwFragGrenade(ctx, g, enemyCenter.x, enemyCenter.z)) {
          squad.grenadeCooldown = 8.5;
          squad.drillStage = 'GRENADES';
          return;
        }
      }
      squad.drillStage = d > 28 ? 'WIN_FIREFIGHT' : d > 18 ? 'GRENADES' : 'ASSAULT_THROUGH';
      return;
    }

    case 'HOUSE_ASSAULT': {
      if (!enemyCenter) {
        squad.drillStage = 'HOLDING';
        return;
      }
      const targetB = ctx.world.getBuildingAt(enemyCenter.x, enemyCenter.z, 10);
      const d = dist2D(squad.center.x, squad.center.z, enemyCenter.x, enemyCenter.z);
      if (d <= 24 && squad.grenadeCooldown <= 0) {
        const g = findSquadGrenadier(ctx, squad);
        if (g && throwFragGrenade(ctx, g, enemyCenter.x, enemyCenter.z)) {
          squad.grenadeCooldown = 7.5;
          squad.drillStage = 'GRENADES';
          return;
        }
      }
      if (targetB && !targetB.collapsed && d < 16) {
        squad.drillStage = 'BREACHING';
      } else if (d < 28) {
        squad.drillStage = 'GRENADES';
      } else {
        squad.drillStage = 'MOVING';
      }
      return;
    }

    case 'DEFAULT':
    case 'AUTO':
    default: {
      if (squad.order === 'MOVE' || squad.order === 'ATTACK_MOVE') {
        squad.drillStage = squad.inContact ? 'WIN_FIREFIGHT' : 'MOVING';
      } else if (squad.order === 'DIG') {
        squad.drillStage = 'HOLDING';
      } else if (squad.inContact) {
        squad.drillStage = 'WIN_FIREFIGHT';
      } else {
        squad.drillStage = squad.trenchTargetId !== null ? 'HOLDING' : 'ALL_ROUND_WATCH';
      }
    }
  }
}

function choosePostureForSoldier(soldier: SoldierState, squad: SquadState, nearDrone: boolean): ResolvedPosture {
  if (soldier.downed) return soldier.posture;
  if (nearDrone) return 'PRONE';
  if (squad.stance === 'STAND') return 'STAND';
  if (squad.stance === 'CROUCH') return 'CROUCH';
  if (squad.stance === 'PRONE') return 'PRONE';

  // AUTO smart posture
  if (soldier.suppression > 58) return 'PRONE';
  if (soldier.suppression > 28 || soldier.inTrenchId !== null || soldier.inBuildingId !== null) return 'CROUCH';
  if (soldier.coverSlotId !== null && soldier.inContact) return 'CROUCH';
  if (soldier.path.length > 0) return 'STAND';
  return soldier.inContact ? 'CROUCH' : 'STAND';
}

function findUnfinishedEngineerTask(ctx: SimContext, soldier: SoldierState): { kind: 'TRENCH' | 'BUILDING' | 'FORT'; id: number; x: number; z: number } | null {
  let best: { kind: 'TRENCH' | 'BUILDING' | 'FORT'; id: number; x: number; z: number } | null = null;
  let bestD = 42;

  for (const t of ctx.world.getTrenches()) {
    if (t.faction !== soldier.faction || t.complete || t.collapsed) continue;
    const mx = (t.x1 + t.x2) * 0.5;
    const mz = (t.z1 + t.z2) * 0.5;
    const d = dist2D(soldier.x, soldier.z, mx, mz);
    if (d < bestD) {
      bestD = d;
      best = { kind: 'TRENCH', id: t.id, x: mx, z: mz };
    }
  }
  for (const b of ctx.buildings) {
    if (!b.alive || b.faction !== soldier.faction || b.complete) continue;
    const d = dist2D(soldier.x, soldier.z, b.x, b.z);
    if (d < bestD) {
      bestD = d;
      best = { kind: 'BUILDING', id: b.id, x: b.x, z: b.z };
    }
  }
  for (const f of ctx.world.getFortifications()) {
    if (!f.alive || f.faction !== soldier.faction || f.complete) continue;
    const d = dist2D(soldier.x, soldier.z, f.x, f.z);
    if (d < bestD) {
      bestD = d;
      best = { kind: 'FORT', id: f.id, x: f.x, z: f.z };
    }
  }
  return best;
}

function stepSoldierUtilityBrain(ctx: SimContext, soldier: SoldierState): void {
  if (!soldier.alive || soldier.downed || soldier.rescueState !== 'NONE') return;
  const squad = ctx.getSquadById(soldier.squadId);
  if (!squad) return;

  // Incoming FPV drone scatter!
  const droneThreat = findNearbyEnemyDroneThreat(ctx, soldier.faction, soldier.x, soldier.z, 24);
  if (droneThreat) {
    const dx = soldier.x - droneThreat.x;
    const dz = soldier.z - droneThreat.z;
    const len = Math.hypot(dx, dz) || 1;
    const scatterTarget = ctx.clampToMap(
      soldier.x + (dx / len) * 14 + ctx.rng.range(-3, 3),
      soldier.z + (dz / len) * 14 + ctx.rng.range(-3, 3),
      6
    );
    soldier.targetPos = scatterTarget;
    soldier.path = [scatterTarget];
    soldier.posture = 'PRONE';
    return;
  }

  // Garrisoned soldier snaps to claimed window slot
  if (squad.garrisonBuildingId !== null && soldier.inBuildingId === squad.garrisonBuildingId) {
    const wb = ctx.world.getBuildingById(squad.garrisonBuildingId);
    if (wb && !wb.collapsed) {
      const slot = wb.windows.find((w) => w.occupantId === soldier.id);
      if (slot) {
        soldier.x = slot.worldX;
        soldier.z = slot.worldZ;
        soldier.y = slot.worldY;
        soldier.floorIndex = slot.floor;
        soldier.vx = 0;
        soldier.vz = 0;
        soldier.speed = 0;
        soldier.posture = choosePostureForSoldier(soldier, squad, false);
        return;
      }
    } else {
      ctx.world.releaseBuildingSlot(squad.garrisonBuildingId, soldier.id);
      soldier.inBuildingId = null;
      soldier.buildingSlotId = null;
      soldier.floorIndex = 0;
      soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);
    }
  }

  // Claim garrison slot if squad is ordered to garrison
  if (squad.order === 'GARRISON' && squad.garrisonBuildingId !== null && soldier.inBuildingId === null) {
    const wb = ctx.world.getBuildingById(squad.garrisonBuildingId);
    if (wb && !wb.collapsed) {
      const d = dist2D(soldier.x, soldier.z, wb.x, wb.z);
      if (d <= Math.max(wb.width, wb.depth) * 0.8 + 4) {
        const slot = ctx.world.claimBuildingSlot(wb.id, soldier.id, squad.garrisonFloor);
        if (slot) {
          soldier.inBuildingId = wb.id;
          soldier.buildingSlotId = slot.id;
          soldier.floorIndex = slot.floor;
          soldier.x = slot.worldX;
          soldier.z = slot.worldZ;
          soldier.y = slot.worldY;
          soldier.vx = 0;
          soldier.vz = 0;
          soldier.speed = 0;
          soldier.turnVel = 0;
          soldier.path = [];
          soldier.targetPos = null;
          return;
        }
      } else {
        const goal = ctx.clampToMap(wb.x, wb.z, 6);
        soldier.targetPos = goal;
        soldier.path = [goal];
      }
    }
  }

  // Engineer auto-dig nearby unfinished trenches/buildings/fortifications
  if (soldier.role === 'ENGINEER' && squad.order !== 'RETREAT' && !soldier.inContact) {
    const task = findUnfinishedEngineerTask(ctx, soldier);
    if (task) {
      const d = dist2D(soldier.x, soldier.z, task.x, task.z);
      if (d <= 6.5) {
        soldier.path = [];
        soldier.targetPos = null;
        if (task.kind === 'TRENCH') {
          ctx.world.advanceTrenchProgress(task.id, 0.25 * 0.28);
        } else if (task.kind === 'BUILDING') {
          const b = ctx.getBuildingById(task.id);
          if (b && !b.complete) {
            b.progress = Math.min(1, b.progress + 0.045);
            if (b.progress >= 1) b.complete = true;
          }
        } else {
          const f = ctx.world.getFortifications().find((ft) => ft.id === task.id);
          if (f && !f.complete) {
            f.progress = Math.min(1, f.progress + 0.08);
            if (f.progress >= 1) f.complete = true;
          }
        }
        if (ctx.rng.next() < 0.2) {
          ctx.emitAudio('DIG', soldier.x, soldier.y, soldier.z, 0.45);
        }
        return;
      } else {
        soldier.targetPos = { x: task.x, z: task.z };
        soldier.path = [{ x: task.x, z: task.z }];
        return;
      }
    }
  }

  // Medevac ignores combat cover logic when assigned a rescue
  if (squad.kind === 'MEDEVAC_TEAM') {
    if (squad.order === 'MOVE' && squad.orderTarget && soldier.path.length === 0) {
      const offsetAngle = (soldier.id % 4) * (Math.PI * 0.5);
      const goal = ctx.clampToMap(
        squad.orderTarget.x + Math.cos(offsetAngle) * 2.2,
        squad.orderTarget.z + Math.sin(offsetAngle) * 2.2,
        5
      );
      soldier.targetPos = goal;
      soldier.path = [goal];
    }
    return;
  }

  // Check if squad has active move order
  if ((squad.order === 'MOVE' || squad.order === 'ATTACK_MOVE' || squad.order === 'RETREAT') && squad.orderTarget) {
    const dToGoal = dist2D(soldier.x, soldier.z, squad.orderTarget.x, squad.orderTarget.z);
    if (dToGoal > 7.5) {
      if (soldier.suppression < 68 || squad.order === 'RETREAT') {
        const idx = squad.soldierIds.indexOf(soldier.id);
        const angle = (idx / Math.max(1, squad.soldierIds.length)) * Math.PI * 2;
        const spread = 2.5 + (idx % 3) * 1.4;
        const tx = clamp(squad.orderTarget.x + Math.cos(angle) * spread, 6, ctx.world.mapSize - 6);
        const tz = clamp(squad.orderTarget.z + Math.sin(angle) * spread, 6, ctx.world.mapSize - 6);
        soldier.targetPos = { x: tx, z: tz };
        if (soldier.path.length === 0 || dist2D(soldier.path[soldier.path.length - 1].x, soldier.path[soldier.path.length - 1].z, tx, tz) > 8) {
          soldier.path = ctx.world.findPath(soldier.x, soldier.z, tx, tz, false, false);
          if (soldier.path.length === 0) soldier.path = [{ x: tx, z: tz }];
        }
      }
      soldier.posture = choosePostureForSoldier(soldier, squad, false);
      return;
    } else if (squad.order !== 'RETREAT') {
      squad.order = 'IDLE';
    }
  }

  // Cover scoring WITH coverHoldUntil hysteresis (prevents erratic trench-hopping)
  const enemyThreat = findNearestHostileSquadCenter(ctx, soldier.faction, soldier.x, soldier.z, 95);
  const currentTrench = ctx.world.getTrenchAt(soldier.x, soldier.z);
  soldier.inTrenchId = currentTrench ? currentTrench.id : null;

  if (soldier.inContact || enemyThreat) {
    if (ctx.timeSec >= soldier.coverHoldUntil) {
      const threatX = enemyThreat ? enemyThreat.x : soldier.x + (soldier.faction === 'WEST' ? 30 : -30);
      const threatZ = enemyThreat ? enemyThreat.z : soldier.z;
      const best = ctx.world.findBestCover(soldier.x, soldier.z, threatX, threatZ, 18, soldier.id, soldier.suppression > 45);
      if (best && best.id !== soldier.coverSlotId) {
        if (soldier.coverSlotId !== null) ctx.world.releaseCoverSlot(soldier.coverSlotId, soldier.id);
        if (ctx.world.claimCoverSlot(best.id, soldier.id)) {
          soldier.coverSlotId = best.id;
          soldier.coverHoldUntil = ctx.timeSec + 4.5 + soldier.traits.patience * 3.0;
          soldier.targetPos = { x: best.x, z: best.z };
          soldier.path = [{ x: best.x, z: best.z }];
        }
      } else {
        soldier.coverHoldUntil = ctx.timeSec + 3.5 + soldier.traits.patience * 2.5;
      }
    }
  } else if (currentTrench && soldier.coverSlotId === null) {
    soldier.coverHoldUntil = ctx.timeSec + 5.0;
  }

  soldier.posture = choosePostureForSoldier(soldier, squad, false);
}

const SOLDIER_ACCEL = 14.0; // m/s^2
const SOLDIER_DECEL = 18.0; // m/s^2
const SOLDIER_TURN_RATE = 10.0; // rad/s
const SEP_RADIUS = 1.15;
const SEP_CELL_SIZE = 2.0; // >= SEP_RADIUS so 3x3 cells guarantee full neighbor coverage
const SEP_INV_CELL = 1 / SEP_CELL_SIZE;
const SEP_GRID_DIM = 192; // covers 384m map cleanly; grows clamp-safely if mapSize differs
const SEP_HEAD = new Int32Array(SEP_GRID_DIM * SEP_GRID_DIM).fill(-1);
let sepTouched = new Int32Array(512);
let sepTouchedCount = 0;
let sepNext = new Int32Array(512);
let activeSepGridCtx: SimContext | null = null;

function buildSoldierSepGrid(ctx: SimContext): void {
  for (let i = 0; i < sepTouchedCount; i++) {
    SEP_HEAD[sepTouched[i]] = -1;
  }
  sepTouchedCount = 0;

  const soldiers = ctx.soldiers;
  const n = soldiers.length;
  if (n > sepNext.length) {
    sepNext = new Int32Array(Math.max(sepNext.length * 2, n));
  }
  if (n > sepTouched.length) {
    sepTouched = new Int32Array(Math.max(sepTouched.length * 2, n));
  }

  const maxCoord = SEP_GRID_DIM - 1;
  for (let i = 0; i < n; i++) {
    const s = soldiers[i];
    if (!s.alive || s.downed || s.inBuildingId !== null) continue;
    let cx = Math.floor(s.x * SEP_INV_CELL);
    let cz = Math.floor(s.z * SEP_INV_CELL);
    if (cx < 0) cx = 0;
    else if (cx > maxCoord) cx = maxCoord;
    if (cz < 0) cz = 0;
    else if (cz > maxCoord) cz = maxCoord;
    const cellIdx = cz * SEP_GRID_DIM + cx;
    const prev = SEP_HEAD[cellIdx];
    if (prev === -1) {
      sepTouched[sepTouchedCount++] = cellIdx;
    }
    sepNext[i] = prev;
    SEP_HEAD[cellIdx] = i;
  }
}

export function stepSoldierMovement(ctx: SimContext, soldier: SoldierState, dt: number): void {
  if (!soldier.alive || soldier.downed) return;
  if (soldier.rescueState !== 'NONE') return;

  if (soldier.inBuildingId !== null) {
    soldier.vx = 0;
    soldier.vz = 0;
    soldier.speed = 0;
    const wb = ctx.world.getBuildingById(soldier.inBuildingId);
    const slot = wb?.windows.find((w) => w.occupantId === soldier.id);
    if (slot) {
      soldier.y = slot.worldY;
      soldier.floorIndex = slot.floor;
    }
    return;
  }

  let desVx = 0;
  let desVz = 0;
  let hasWaypoint = false;
  let wpDx = 0;
  let wpDz = 0;

  if (soldier.path.length > 0) {
    // Pop reached waypoints cleanly
    while (soldier.path.length > 0) {
      const wp = soldier.path[0];
      const dx = wp.x - soldier.x;
      const dz = wp.z - soldier.z;
      const d = Math.hypot(dx, dz);
      if (d <= 0.65) {
        soldier.path.shift();
        if (soldier.path.length === 0) {
          soldier.targetPos = null;
        }
      } else {
        // Slow/pin movement under heavy suppression unless retreating or fleeing drone
        const squad = ctx.getSquadById(soldier.squadId);
        const spec = UNIT_SPECS[squad?.kind ?? 'RIFLE_SQUAD'];
        let maxSpeed = spec.speed;
        if (soldier.posture === 'CROUCH') maxSpeed *= 0.72;
        else if (soldier.posture === 'PRONE') maxSpeed *= 0.36;
        if (soldier.suppression > 70 && squad?.order !== 'RETREAT') maxSpeed *= 0.25;
        if (ctx.world.isInsideBarbedWire(soldier.x, soldier.z)) maxSpeed *= 0.38;

        // Smooth deceleration approaching the final destination
        let targetSpeed = maxSpeed;
        if (soldier.path.length === 1 && d < 1.8) {
          targetSpeed = Math.min(maxSpeed, Math.max(0.85, (d / 1.8) * maxSpeed));
        }

        desVx = (dx / d) * targetSpeed;
        desVz = (dz / d) * targetSpeed;
        hasWaypoint = true;
        wpDx = dx;
        wpDz = dz;
        break;
      }
    }
  }

  // Soft separation steering via spatial cell grid (replaces O(N^2) sweep)
  if (activeSepGridCtx !== ctx) {
    buildSoldierSepGrid(ctx);
  }
  let sepX = 0;
  let sepZ = 0;
  const sepRadiusSq = SEP_RADIUS * SEP_RADIUS;
  const maxCoord = SEP_GRID_DIM - 1;
  const scx = clamp(Math.floor(soldier.x * SEP_INV_CELL), 0, maxCoord);
  const scz = clamp(Math.floor(soldier.z * SEP_INV_CELL), 0, maxCoord);
  const minCx = scx > 0 ? scx - 1 : 0;
  const maxCx = scx < maxCoord ? scx + 1 : maxCoord;
  const minCz = scz > 0 ? scz - 1 : 0;
  const maxCz = scz < maxCoord ? scz + 1 : maxCoord;
  const soldiers = ctx.soldiers;

  for (let cz = minCz; cz <= maxCz; cz++) {
    const row = cz * SEP_GRID_DIM;
    for (let cx = minCx; cx <= maxCx; cx++) {
      let idx = SEP_HEAD[row + cx];
      while (idx !== -1) {
        const other = soldiers[idx];
        idx = sepNext[idx];
        if (other.id === soldier.id || !other.alive || other.downed || other.inBuildingId !== null) continue;
        if (other.squadId !== soldier.squadId && oppositeFaction(other.faction) === soldier.faction) continue;
        const odx = soldier.x - other.x;
        if (odx > SEP_RADIUS || odx < -SEP_RADIUS) continue;
        const odz = soldier.z - other.z;
        if (odz > SEP_RADIUS || odz < -SEP_RADIUS) continue;
        const odSq = odx * odx + odz * odz;
        if (odSq >= sepRadiusSq) continue;
        if (odSq > 1e-4) {
          const od = Math.sqrt(odSq);
          const strength = ((SEP_RADIUS - od) / SEP_RADIUS) * 2.5;
          sepX += (odx / od) * strength;
          sepZ += (odz / od) * strength;
        } else {
          const angle = ((soldier.id * 2.39996) % (Math.PI * 2));
          sepX += Math.cos(angle) * 1.8;
          sepZ += Math.sin(angle) * 1.8;
        }
      }
    }
  }

  const sepLen = Math.hypot(sepX, sepZ);
  if (sepLen > 2.6) {
    const inv = 2.6 / sepLen;
    sepX *= inv;
    sepZ *= inv;
  }
  if (hasWaypoint || sepLen > 0.14) {
    desVx += sepX;
    desVz += sepZ;
  }

  // Smooth acceleration (14 m/s^2) & deceleration (18 m/s^2)
  const desSpeed = Math.hypot(desVx, desVz);
  const curSpeed = Math.hypot(soldier.vx, soldier.vz);
  const dvx = desVx - soldier.vx;
  const dvz = desVz - soldier.vz;
  const dv = Math.hypot(dvx, dvz);
  const accelRate = desSpeed < curSpeed ? SOLDIER_DECEL : SOLDIER_ACCEL;
  const maxDelta = accelRate * dt;

  if (dv <= maxDelta) {
    soldier.vx = desVx;
    soldier.vz = desVz;
  } else if (dv > 1e-6) {
    soldier.vx += (dvx / dv) * maxDelta;
    soldier.vz += (dvz / dv) * maxDelta;
  }

  let newSpeed = Math.hypot(soldier.vx, soldier.vz);
  if (desSpeed === 0 && newSpeed < 0.04) {
    soldier.vx = 0;
    soldier.vz = 0;
    newSpeed = 0;
  }
  soldier.speed = newSpeed;

  if (newSpeed > 0) {
    soldier.x = clamp(soldier.x + soldier.vx * dt, 3, ctx.world.mapSize - 3);
    soldier.z = clamp(soldier.z + soldier.vz * dt, 3, ctx.world.mapSize - 3);
  }

  // Always refresh terrain elevation & trench status via spatial bucket getTrenchAt
  soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);
  soldier.inTrenchId = ctx.world.getTrenchAt(soldier.x, soldier.z)?.id ?? null;

  // Smooth angular velocity toward travel heading
  if (hasWaypoint) {
    const prevFacing = soldier.facing;
    const desiredHeading = newSpeed > 0.35 ? Math.atan2(soldier.vx, soldier.vz) : Math.atan2(wpDx, wpDz);
    soldier.facing = stepAngleToward(soldier.facing, desiredHeading, SOLDIER_TURN_RATE * dt);
    soldier.turnVel = normalizeAngle(soldier.facing - prevFacing) / Math.max(dt, 1e-4);
  } else {
    soldier.turnVel *= Math.max(0, 1 - 12 * dt);
    if (Math.abs(soldier.turnVel) < 0.05) soldier.turnVel = 0;
  }
}

export function stepAllSoldierAI(ctx: SimContext, dt: number): void {
  // Tier 1: Squad Coordinator at ~2 Hz (staggered across 10 ticks at 20 Hz)
  for (const sq of ctx.squads) {
    if (sq.id % 10 === ctx.tick % 10) {
      stepSquadCoordinator(ctx, sq, dt * 10);
    } else {
      // Always keep basic alive/downed counts fresh if needed
      sq.smokeCooldown = Math.max(0, sq.smokeCooldown - dt);
      sq.grenadeCooldown = Math.max(0, sq.grenadeCooldown - dt);
    }
  }

  // Tier 2: Build soldier spatial separation grid once per tick for staggered AI + movement
  buildSoldierSepGrid(ctx);
  activeSepGridCtx = ctx;
  try {
    const bucket = ctx.tick % 5;
    for (const s of ctx.soldiers) {
      if (!s.alive) continue;
      if (s.downed) {
        // Keep grounded downed casualties aligned with deformed terrain (craters/trenches)
        if (s.posture !== 'CARRIED' && s.inBuildingId === null) {
          s.y = ctx.world.getHeightAt(s.x, s.z);
        }
        continue;
      }
      if (s.id % 5 === bucket) {
        stepSoldierUtilityBrain(ctx, s);
      }
      stepSoldierMovement(ctx, s, dt);
    }
  } finally {
    activeSepGridCtx = null;
  }
}
