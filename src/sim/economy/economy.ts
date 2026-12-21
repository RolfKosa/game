import {
  BUILDING_SPECS,
  DEFAULT_ARMY_CAP,
  DIFFICULTY_SUPPLY_MULT,
  FACTION_MANPOWER,
  FLAG_CAPTURE_SEC,
  FLAG_MANPOWER_PER_MIN,
  UNIT_SPECS,
} from '../constants';
import type { BuildingState, Faction, SoldierRole, UnitKind, VehicleState } from '../types';
import { clamp, dist2D, isVehicleCombat, oppositeFaction, stepAngleToward, type SimContext } from '../combat/context';

function getSupplyMultForFaction(ctx: SimContext, faction: Faction): number {
  if (faction !== ctx.config.playerFaction && ctx.config.mode === 'SKIRMISH') {
    return DIFFICULTY_SUPPLY_MULT[ctx.config.difficulty];
  }
  return 1.0;
}

function getBaseRoleForSquad(kind: UnitKind, idx: number): SoldierRole {
  if (kind === 'RIFLE_SQUAD') {
    if (idx === 0) return 'MG';
    if (idx === 1) return 'AT';
    if (idx === 2) return 'MARKSMAN';
    return 'RIFLE';
  }
  if (kind === 'MG_TEAM') return idx < 2 ? 'MG' : 'RIFLE';
  if (kind === 'AT_TEAM') return idx === 0 ? 'AT' : 'RIFLE';
  if (kind === 'RECON_TEAM') return idx === 0 ? 'FPV_OP' : idx === 1 ? 'MARKSMAN' : 'RIFLE';
  if (kind === 'ENGINEER_TEAM') return 'ENGINEER';
  if (kind === 'MEDEVAC_TEAM') return idx === 0 ? 'MEDIC' : 'STRETCHER';
  return 'RIFLE';
}

const buildingSupplyPathCache = new WeakMap<BuildingState, { x: number; z: number }[]>();

function checkRoadSupplyLineCutOff(ctx: SimContext, building: BuildingState): boolean {
  const depot = ctx.world.getDepots()[building.faction];
  const enemy = oppositeFaction(building.faction);

  let points = buildingSupplyPathCache.get(building);
  if (!points) {
    const raw = ctx.world.findPath(depot.x, depot.z, building.x, building.z, true, true);
    const poly = raw.length >= 2 ? raw : [{ x: depot.x, z: depot.z }, { x: building.x, z: building.z }];
    const dense: { x: number; z: number }[] = [{ x: depot.x, z: depot.z }];
    for (let i = 0; i < poly.length; i++) {
      const prev = dense[dense.length - 1];
      const next = poly[i];
      const segLen = dist2D(prev.x, prev.z, next.x, next.z);
      const steps = Math.max(1, Math.ceil(segLen / 10));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        dense.push({ x: prev.x + (next.x - prev.x) * t, z: prev.z + (next.z - prev.z) * t });
      }
    }
    points = dense;
    buildingSupplyPathCache.set(building, points);
  }

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    let enemyThreatScore = 0;
    for (const v of ctx.vehicles) {
      if (!v.alive || v.faction !== enemy || !isVehicleCombat(v.kind)) continue;
      if (dist2D(pt.x, pt.z, v.x, v.z) <= 22) {
        enemyThreatScore += 3;
      }
    }
    for (const s of ctx.soldiers) {
      if (!s.alive || s.downed || s.faction !== enemy) continue;
      if (dist2D(pt.x, pt.z, s.x, s.z) <= 18) {
        enemyThreatScore += 1;
      }
    }
    if (enemyThreatScore >= 3) return true;
  }
  return false;
}

export function refreshResearchAndConnectivity(ctx: SimContext): void {
  for (const b of ctx.buildings) {
    if (!b.alive) {
      b.connectedToDepot = false;
      continue;
    }
    if (b.kind === 'RESEARCH' || b.kind === 'HQ' || b.kind === 'FOB') {
      b.connectedToDepot = !checkRoadSupplyLineCutOff(ctx, b);
    } else {
      b.connectedToDepot = true;
    }
  }

  for (const faction of ['WEST', 'EAST'] as const) {
    const hasActiveResearch = ctx.buildings.some(
      (b) => b.alive && b.complete && b.faction === faction && b.kind === 'RESEARCH' && b.connectedToDepot
    );
    ctx.economy[faction].hasResearch = hasActiveResearch;
    ctx.economy[faction].hasLiveMinimap = hasActiveResearch;
  }
}

function moveVehicleAlongPath(ctx: SimContext, v: VehicleState, dt: number): number {
  if (v.tracked) {
    v.speed = 0;
    return 999;
  }
  if (!v.targetPos) {
    v.speed = 0;
    return 0;
  }
  if (v.path.length === 0) {
    v.path = [v.targetPos];
  }

  const wp = v.path[0];
  const dx = wp.x - v.x;
  const dz = wp.z - v.z;
  const d = Math.hypot(dx, dz);
  const spec = UNIT_SPECS[v.kind];
  let speed = spec.speed;
  if (ctx.world.isRoadAt(v.x, v.z)) speed *= 1.18;
  if (v.kind === 'SUPPLY_LORRY' || v.kind === 'AMMO_TRUCK') {
    if (!ctx.world.isPassableForVehicle(v.x, v.z)) speed *= 0.6;
  }

  if (d <= 2.4) {
    v.path.shift();
    if (v.path.length === 0) {
      v.speed = 0;
      return 0;
    }
    return dist2D(v.x, v.z, v.targetPos.x, v.targetPos.z);
  }

  const desiredHeading = Math.atan2(dx, dz);
  v.facing = stepAngleToward(v.facing, desiredHeading, 2.6 * dt);
  const step = Math.min(d, speed * dt);
  const nx = clamp(v.x + (dx / d) * step, 4, ctx.world.mapSize - 4);
  const nz = clamp(v.z + (dz / d) * step, 4, ctx.world.mapSize - 4);
  v.x = nx;
  v.z = nz;
  v.y = ctx.world.getHeightAt(nx, nz);
  v.speed = speed;
  v.inTrenchId = ctx.world.getTrenchAt(nx, nz)?.id ?? null;
  if (!isVehicleCombat(v.kind)) {
    v.turretFacing = v.facing;
  }
  return dist2D(v.x, v.z, v.targetPos.x, v.targetPos.z);
}

const supplyWaitTimers = new WeakMap<VehicleState, number>();

function stepSupplyLorry(ctx: SimContext, v: VehicleState, dt: number): void {
  const depot = ctx.world.getDepots()[v.faction];
  const bases = ctx.buildings.filter(
    (b) => b.alive && b.complete && b.faction === v.faction && (b.kind === 'HQ' || b.kind === 'FOB')
  );
  if (bases.length === 0) return;

  const waitLeft = supplyWaitTimers.get(v) ?? 0;
  if (waitLeft > 0) {
    v.speed = 0;
    supplyWaitTimers.set(v, waitLeft - dt);
    return;
  }

  let base = bases.find((b) => b.id === v.assignedBaseId) ?? bases[0];
  v.assignedBaseId = base.id;

  if (v.supplyPhase === 'TO_DEPOT') {
    if (!v.targetPos || dist2D(v.targetPos.x, v.targetPos.z, depot.x, depot.z) > 5) {
      v.targetPos = { x: depot.x, z: depot.z };
      v.path = ctx.world.findPath(v.x, v.z, depot.x, depot.z, true, true);
    }
    const rem = moveVehicleAlongPath(ctx, v, dt);
    if (rem <= 5.5 || dist2D(v.x, v.z, depot.x, depot.z) <= 7.5) {
      v.cargoCrates = v.maxCargoCrates;
      v.supplyPhase = 'TO_BASE';
      v.targetPos = { x: base.x, z: base.z };
      v.path = ctx.world.findPath(v.x, v.z, base.x, base.z, true, true);
      v.speed = 0;
      supplyWaitTimers.set(v, 3.5);
    }
  } else {
    if (!v.targetPos || dist2D(v.targetPos.x, v.targetPos.z, base.x, base.z) > 6) {
      v.targetPos = { x: base.x, z: base.z };
      v.path = ctx.world.findPath(v.x, v.z, base.x, base.z, true, true);
    }
    const rem = moveVehicleAlongPath(ctx, v, dt);
    if (rem <= 7.0 || dist2D(v.x, v.z, base.x, base.z) <= 9.5) {
      const supplyMult = getSupplyMultForFaction(ctx, v.faction);
      const deliveredSupply = Math.round(125 * supplyMult);
      ctx.economy[v.faction].supply += deliveredSupply;
      ctx.economy[v.faction].supplyDelivered += deliveredSupply;
      if (v.faction === ctx.config.playerFaction) {
        ctx.pushFeed(
          `Konvoi liefert +${deliveredSupply} Nachschub`,
          `Convoy delivered +${deliveredSupply} Supply`,
          'SUPPLY',
          base.x,
          base.z
        );
      }
      const crates = Math.max(2, v.cargoCrates);
      base.ammoCrates = Math.min(base.maxAmmoCrates, base.ammoCrates + crates);
      v.cargoCrates = 0;
      v.supplyPhase = 'TO_DEPOT';
      v.targetPos = { x: depot.x, z: depot.z };
      v.path = ctx.world.findPath(v.x, v.z, depot.x, depot.z, true, true);
      v.speed = 0;
      supplyWaitTimers.set(v, 3.5);
    }
  }
}

function stepAmmoTruck(ctx: SimContext, v: VehicleState, dt: number): void {
  const bases = ctx.buildings.filter(
    (b) => b.alive && b.complete && b.faction === v.faction && (b.kind === 'HQ' || b.kind === 'FOB')
  );
  if (bases.length === 0) return;

  if (v.cargoCrates <= 0) {
    const base = bases[0];
    v.targetPos = { x: base.x, z: base.z };
    const rem = moveVehicleAlongPath(ctx, v, dt);
    if (rem <= 12 || dist2D(v.x, v.z, base.x, base.z) <= 14) {
      const pull = Math.min(v.maxCargoCrates, Math.max(2, base.ammoCrates));
      base.ammoCrates = Math.max(0, base.ammoCrates - Math.min(base.ammoCrates, pull));
      v.cargoCrates = pull;
      v.order = 'IDLE';
    }
    return;
  }

  // Find low-ammo combat vehicle or squad / FPV op missing drones
  let targetPos: { x: number; z: number } | null = null;
  let needRefillVeh: VehicleState | null = null;
  let needRefillSqId: number | null = null;
  let lowestRatio = 0.65;

  for (const cv of ctx.vehicles) {
    if (!cv.alive || cv.faction !== v.faction || !isVehicleCombat(cv.kind) || cv.maxAmmo <= 0) continue;
    const ratio = cv.ammo / cv.maxAmmo;
    if (ratio < lowestRatio) {
      lowestRatio = ratio;
      needRefillVeh = cv;
      targetPos = { x: cv.x, z: cv.z };
    }
  }
  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed || s.faction !== v.faction) continue;
    const needsFpv = s.role === 'FPV_OP' && s.fpvCharges < 4;
    const ratio = s.maxAmmo > 0 ? s.ammo / s.maxAmmo : 1;
    if (needsFpv || ratio < lowestRatio) {
      lowestRatio = needsFpv ? 0.2 : ratio;
      needRefillSqId = s.squadId;
      needRefillVeh = null;
      targetPos = { x: s.x, z: s.z };
    }
  }

  if (targetPos) {
    v.order = 'REARM_UNIT';
    v.targetPos = targetPos;
    const rem = moveVehicleAlongPath(ctx, v, dt);
    if (rem <= 12 || dist2D(v.x, v.z, targetPos.x, targetPos.z) <= 13) {
      if (needRefillVeh) {
        needRefillVeh.ammo = needRefillVeh.maxAmmo;
        needRefillVeh.smokeCharges = Math.max(needRefillVeh.smokeCharges, 2);
      } else if (needRefillSqId !== null) {
        const sq = ctx.getSquadById(needRefillSqId);
        if (sq) {
          for (const sid of sq.soldierIds) {
            const s = ctx.getSoldierById(sid);
            if (!s || !s.alive) continue;
            s.ammo = s.maxAmmo;
            s.grenades = Math.max(s.grenades, 2);
            s.smokeGrenades = Math.max(s.smokeGrenades, 1);
            if (s.role === 'FPV_OP') s.fpvCharges = 4;
          }
        }
      }
      v.cargoCrates = Math.max(0, v.cargoCrates - 1);
      v.order = 'IDLE';
    }
  } else {
    // Stay parked slightly forward of HQ
    const hq = bases[0];
    const parkX = hq.x + (v.faction === 'WEST' ? 16 : -16);
    if (dist2D(v.x, v.z, parkX, hq.z) > 8) {
      v.targetPos = { x: parkX, z: hq.z };
      moveVehicleAlongPath(ctx, v, dt);
    } else {
      v.speed = 0;
    }
  }
}

function stepDigger(ctx: SimContext, v: VehicleState, dt: number): void {
  // Finds nearest unfinished friendly trench, fortification, or building and speeds it up 7x!
  let target: { kind: 'TRENCH' | 'BUILDING' | 'FORT'; id: number; x: number; z: number } | null = null;
  let bestD = Infinity;

  for (const t of ctx.world.getTrenches()) {
    if (t.faction !== v.faction || t.complete || t.collapsed) continue;
    const mx = (t.x1 + t.x2) * 0.5;
    const mz = (t.z1 + t.z2) * 0.5;
    const d = dist2D(v.x, v.z, mx, mz);
    if (d < bestD) {
      bestD = d;
      target = { kind: 'TRENCH', id: t.id, x: mx, z: mz };
    }
  }
  for (const b of ctx.buildings) {
    if (!b.alive || b.faction !== v.faction || b.complete) continue;
    const d = dist2D(v.x, v.z, b.x, b.z);
    if (d < bestD) {
      bestD = d;
      target = { kind: 'BUILDING', id: b.id, x: b.x, z: b.z };
    }
  }
  for (const f of ctx.world.getFortifications()) {
    if (!f.alive || f.faction !== v.faction || f.complete) continue;
    const d = dist2D(v.x, v.z, f.x, f.z);
    if (d < bestD) {
      bestD = d;
      target = { kind: 'FORT', id: f.id, x: f.x, z: f.z };
    }
  }

  if (!target) {
    v.order = v.targetPos ? 'MOVE' : 'IDLE';
    v.digTargetId = null;
    if (v.targetPos) moveVehicleAlongPath(ctx, v, dt);
    return;
  }

  v.order = 'DIG';
  v.digTargetId = target.id;
  v.targetPos = { x: target.x, z: target.z };
  const d = dist2D(v.x, v.z, target.x, target.z);
  if (d <= 9.5) {
    v.speed = 0;
    // 7x engineer build speed!
    if (target.kind === 'TRENCH') {
      ctx.world.advanceTrenchProgress(target.id, 0.28 * 7 * dt);
    } else if (target.kind === 'BUILDING') {
      const b = ctx.getBuildingById(target.id);
      if (b && !b.complete) {
        b.progress = Math.min(1, b.progress + 0.09 * 7 * dt * 0.25);
        if (b.progress >= 1) b.complete = true;
      }
    } else {
      const f = ctx.world.getFortifications().find((ft) => ft.id === target.id);
      if (f && !f.complete) {
        f.progress = Math.min(1, f.progress + 0.16 * 7 * dt * 0.25);
        if (f.progress >= 1) f.complete = true;
      }
    }
    if (ctx.rng.next() < 0.08) {
      ctx.emitAudio('DIG', v.x, v.y, v.z, 0.65);
    }
  } else {
    moveVehicleAlongPath(ctx, v, dt);
  }
}

export function stepEconomy(ctx: SimContext, dt: number): void {
  // Periodic road supply line & Research connectivity check
  ctx.supplyConnectivityTimer -= dt;
  if (ctx.supplyConnectivityTimer <= 0) {
    ctx.supplyConnectivityTimer = 2.0;
    refreshResearchAndConnectivity(ctx);
  }

  // Advance building passive self-construction & production queues
  for (const b of ctx.buildings) {
    if (!b.alive) continue;
    if (!b.complete) {
      const spec = BUILDING_SPECS[b.kind];
      b.progress = Math.min(1, b.progress + dt / Math.max(1, spec.buildTimeSec));
      if (b.progress >= 1) {
        b.complete = true;
        refreshResearchAndConnectivity(ctx);
      }
      continue;
    }

    if (b.productionQueue.length > 0) {
      const item = b.productionQueue[0];
      item.progress += dt / Math.max(1, item.duration);
      if (item.progress >= 1) {
        b.productionQueue.shift();
        const dir = b.faction === 'WEST' ? 1 : -1;
        const spawnPos = ctx.findSafeSpawnPos(b.x + dir * (b.radius + 5), b.z + ctx.rng.range(-5, 5), UNIT_SPECS[item.unitKind].isVehicle);
        ctx.createUnitAt(b.faction, item.unitKind, spawnPos.x, spawnPos.z);
        ctx.emitAudio('ORDER_ACK', spawnPos.x, b.y, spawnPos.z, 0.6);
      }
    }
  }

  // Respawn destroyed Supply Lorries after 45s
  for (let i = ctx.pendingLorryRespawns.length - 1; i >= 0; i--) {
    const r = ctx.pendingLorryRespawns[i];
    r.timer -= dt;
    if (r.timer <= 0) {
      ctx.pendingLorryRespawns.splice(i, 1);
      const depot = ctx.world.getDepots()[r.faction];
      const spawnPos = ctx.findSafeSpawnPos(depot.x, depot.z, true);
      ctx.createUnitAt(r.faction, 'SUPPLY_LORRY', spawnPos.x, spawnPos.z);
      ctx.logCommander(r.faction, 'Ersatz-Versorgungs-LKW ist eingetroffen.', 'Replacement Supply Lorry has arrived.');
    }
  }

  // Step logistics & combat vehicle movement + auto-rearm
  for (const v of ctx.vehicles) {
    if (!v.alive) continue;
    if (v.kind === 'SUPPLY_LORRY') {
      stepSupplyLorry(ctx, v, dt);
      continue;
    }
    if (v.kind === 'AMMO_TRUCK') {
      stepAmmoTruck(ctx, v, dt);
      continue;
    }
    if (v.kind === 'DIGGER') {
      stepDigger(ctx, v, dt);
      continue;
    }

    // Combat vehicle auto-rearm
    if (v.autoRearm && v.maxAmmo > 0 && v.ammo <= Math.max(1, Math.floor(v.maxAmmo * 0.15))) {
      const base = ctx.buildings.find(
        (b) => b.alive && b.complete && b.faction === v.faction && (b.kind === 'HQ' || b.kind === 'FOB')
      );
      if (base) {
        v.order = 'RETURN_BASE';
        v.targetPos = { x: base.x, z: base.z };
        if (dist2D(v.x, v.z, base.x, base.z) <= 18) {
          v.ammo = v.maxAmmo;
          v.smokeCharges = Math.max(v.smokeCharges, 2);
          v.order = 'IDLE';
          v.targetPos = null;
          v.path = [];
        }
      }
    }

    if (v.targetPos && (v.order === 'MOVE' || v.order === 'ATTACK_MOVE' || v.order === 'RETURN_BASE')) {
      const rem = moveVehicleAlongPath(ctx, v, dt);
      if (rem <= 2.5 && v.order !== 'RETURN_BASE') {
        v.order = 'IDLE';
        v.targetPos = null;
      }
    }
  }

  // Squad top-up near Barracks / HQ / FOB when out of contact
  for (const sq of ctx.squads) {
    const spec = UNIT_SPECS[sq.kind];
    if (sq.aliveCount === 0 || sq.inContact || sq.aliveCount + sq.downedCount >= spec.squadSize) {
      sq.topUpTimer = Math.max(0, sq.topUpTimer - dt);
      continue;
    }
    const nearBase = ctx.buildings.some(
      (b) =>
        b.alive &&
        b.complete &&
        b.faction === sq.faction &&
        (b.kind === 'BARRACKS' || b.kind === 'HQ' || b.kind === 'FOB') &&
        dist2D(sq.center.x, sq.center.z, b.x, b.z) <= 24
    );
    if (!nearBase) continue;
    sq.topUpTimer -= dt;
    if (sq.topUpTimer <= 0) {
      const eco = ctx.economy[sq.faction];
      if (eco.manpower >= 1 && eco.supply >= 20 && eco.armyUsed < eco.armyCap) {
        eco.manpower -= 1;
        eco.supply -= 20;
        const idx = sq.soldierIds.length;
        const role = getBaseRoleForSquad(sq.kind, idx);
        const s = ctx.createSoldierForSquad(sq, role, sq.center.x + ctx.rng.range(-2, 2), sq.center.z + ctx.rng.range(-2, 2), idx);
        sq.soldierIds.push(s.id);
        sq.topUpTimer = 10;
      }
    }
  }

  // Conquest Flags A / B / C capture logic
  let westFlags = 0;
  let eastFlags = 0;
  for (const flag of ctx.flags) {
    let westPower = 0;
    let eastPower = 0;
    for (const s of ctx.soldiers) {
      if (!s.alive || s.downed) continue;
      if (dist2D(s.x, s.z, flag.x, flag.z) <= flag.radius) {
        if (s.faction === 'WEST') westPower += 1;
        else eastPower += 1;
      }
    }
    for (const v of ctx.vehicles) {
      if (!v.alive || !isVehicleCombat(v.kind)) continue;
      if (dist2D(v.x, v.z, flag.x, flag.z) <= flag.radius) {
        if (v.faction === 'WEST') westPower += 2;
        else eastPower += 2;
      }
    }

    const net = westPower - eastPower;
    if (net > 0) {
      flag.capturingFaction = 'WEST';
      flag.captureProgress = clamp(flag.captureProgress + (Math.min(4, net) * 0.5 + 0.5) * (dt / FLAG_CAPTURE_SEC), -1, 1);
      if (flag.captureProgress >= 1 && flag.owner !== 'WEST') {
        flag.owner = 'WEST';
        ctx.emitAudio('FLAG_CAPTURE', flag.x, flag.y, flag.z, 1.1);
        ctx.emitRadio('FLAG', 'WEST');
        ctx.logCommander('WEST', `Flagge ${flag.id} (${flag.name}) erobert!`, `Flag ${flag.id} (${flag.name}) captured!`);
        if (ctx.config.playerFaction === 'WEST') {
          ctx.pushFeed(`Flagge ${flag.id} (${flag.name}) erobert!`, `Flag ${flag.id} (${flag.name}) captured!`, 'OBJECTIVE', flag.x, flag.z);
        } else {
          ctx.pushFeed(`Feind erobert Flagge ${flag.id} (${flag.name})!`, `Enemy captured Flag ${flag.id} (${flag.name})!`, 'OBJECTIVE', flag.x, flag.z);
        }
      }
    } else if (net < 0) {
      flag.capturingFaction = 'EAST';
      flag.captureProgress = clamp(flag.captureProgress - (Math.min(4, -net) * 0.5 + 0.5) * (dt / FLAG_CAPTURE_SEC), -1, 1);
      if (flag.captureProgress <= -1 && flag.owner !== 'EAST') {
        flag.owner = 'EAST';
        ctx.emitAudio('FLAG_CAPTURE', flag.x, flag.y, flag.z, 1.1);
        ctx.emitRadio('FLAG', 'EAST');
        ctx.logCommander('EAST', `Flagge ${flag.id} (${flag.name}) erobert!`, `Flag ${flag.id} (${flag.name}) captured!`);
        if (ctx.config.playerFaction === 'EAST') {
          ctx.pushFeed(`Flagge ${flag.id} (${flag.name}) erobert!`, `Flag ${flag.id} (${flag.name}) captured!`, 'OBJECTIVE', flag.x, flag.z);
        } else {
          ctx.pushFeed(`Feind erobert Flagge ${flag.id} (${flag.name})!`, `Enemy captured Flag ${flag.id} (${flag.name})!`, 'OBJECTIVE', flag.x, flag.z);
        }
      }
    } else {
      flag.capturingFaction = null;
    }

    if (flag.owner === 'WEST') westFlags++;
    else if (flag.owner === 'EAST') eastFlags++;
  }

  // Update faction economy pools, ammo crate totals, armyUsed, manpower regen
  for (const faction of ['WEST', 'EAST'] as const) {
    const eco = ctx.economy[faction];
    eco.flagsHeld = faction === 'WEST' ? westFlags : eastFlags;
    const mpSpec = FACTION_MANPOWER[faction];
    eco.manpowerCap = Math.max(mpSpec.cap, mpSpec.cap + eco.flagsHeld * 4);
    eco.manpower = Math.min(eco.manpowerCap, eco.manpower + ((mpSpec.basePerMin + eco.flagsHeld * FLAG_MANPOWER_PER_MIN) / 60) * dt);

    // Passive modest supply drip scaled by difficulty (in addition to physical Supply Lorries!)
    const mult = getSupplyMultForFaction(ctx, faction);
    eco.supply += (4.2 + eco.flagsHeld * 2.0) * mult * dt;

    let crates = 0;
    let queuedArmy = 0;
    for (const b of ctx.buildings) {
      if (!b.alive || b.faction !== faction) continue;
      crates += b.ammoCrates;
      for (const q of b.productionQueue) queuedArmy += UNIT_SPECS[q.unitKind].armyCost;
    }
    eco.ammoCratesTotal = Math.round(crates);

    let used = queuedArmy;
    for (const s of ctx.soldiers) {
      if (s.alive && s.faction === faction) used += 1;
    }
    for (const v of ctx.vehicles) {
      if (v.alive && v.faction === faction) used += UNIT_SPECS[v.kind].armyCost;
    }
    eco.armyUsed = used;
    eco.armyCap = DEFAULT_ARMY_CAP;
  }

  // Ticket bleed & victory check (every 1.0s)
  ctx.ticketBleedTimer -= dt;
  if (ctx.ticketBleedTimer <= 0 && ctx.winner === null) {
    ctx.ticketBleedTimer = 1.0;
    // Learners cannot lose via conquest ticket bleed during TUTORIAL bootcamp.
    if (ctx.config.mode !== 'TUTORIAL' && ctx.config.mode === 'SKIRMISH') {
      if (westFlags > eastFlags) {
        ctx.economy.EAST.tickets = Math.max(0, ctx.economy.EAST.tickets - (westFlags - eastFlags) * 0.9);
      } else if (eastFlags > westFlags) {
        ctx.economy.WEST.tickets = Math.max(0, ctx.economy.WEST.tickets - (eastFlags - westFlags) * 0.9);
      }

      if (ctx.economy.EAST.tickets <= 0) {
        ctx.winner = 'WEST';
        ctx.winReasonDe = 'Sieg! Die gegnerischen Tickets wurden aufgebraucht.';
        ctx.winReasonEn = 'Victory! Enemy conquest tickets depleted.';
      } else if (ctx.economy.WEST.tickets <= 0) {
        ctx.winner = 'EAST';
        ctx.winReasonDe = 'Niederlage! Die eigenen Tickets wurden aufgebraucht.';
        ctx.winReasonEn = 'Defeat! Friendly conquest tickets depleted.';
      }
    }
  }
}
