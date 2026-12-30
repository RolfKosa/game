import {
  ARMOR_MULT,
  BLAST_MULT,
  BLEEDOUT_SEC,
  UNIT_SPECS,
} from '../constants';
import type {
  BuildingState,
  ExplosionEvent,
  Faction,
  SoldierState,
  SquadState,
  VehicleState,
  Vec2,
} from '../types';
import {
  type SimContext,
  awardSoldierXp,
  clamp,
  dist2D,
  dist3D,
  getSoldierEyeHeight,
  isVehicleCombat,
  normalizeAngle,
  oppositeFaction,
  stepAngleToward,
} from './context';
import { recordImpactDecal } from '../world/index';

function deterministicDecalRotation(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * Math.PI * 2;
}

export type ArmorSide = 'FRONT' | 'SIDE' | 'REAR' | 'TOP';

export function getArmorSideAndMult(
  vehicle: VehicleState,
  attackerX: number,
  attackerZ: number,
  isTopAttack: boolean
): { side: ArmorSide; mult: number } {
  if (isTopAttack) {
    return { side: 'TOP', mult: ARMOR_MULT.TOP };
  }
  const dx = attackerX - vehicle.x;
  const dz = attackerZ - vehicle.z;
  const len = Math.hypot(dx, dz) || 1;
  const fx = Math.sin(vehicle.facing);
  const fz = Math.cos(vehicle.facing);
  const dot = (dx * fx + dz * fz) / len;
  if (dot > 0.5) return { side: 'FRONT', mult: ARMOR_MULT.FRONT };
  if (dot < -0.5) return { side: 'REAR', mult: ARMOR_MULT.REAR };
  return { side: 'SIDE', mult: ARMOR_MULT.SIDE };
}

export function getSoldierBlastMultiplier(ctx: SimContext, soldier: SoldierState): number {
  for (const f of ctx.world.getFortifications()) {
    if (!f.alive || !f.complete || f.kind !== 'BUNKER') continue;
    if (dist2D(soldier.x, soldier.z, f.x, f.z) <= f.radius + 0.8) {
      return BLAST_MULT.BUNKER;
    }
  }
  if (soldier.inBuildingId !== null) {
    const b = ctx.world.getBuildingById(soldier.inBuildingId);
    if (b && !b.collapsed) {
      return b.fortified ? BLAST_MULT.BUILDING_FORTIFIED : BLAST_MULT.BUILDING_BASE;
    }
  }
  if (soldier.inTrenchId !== null) {
    const t = ctx.world.getTrenchAt(soldier.x, soldier.z);
    if (t) {
      return t.collapsed ? BLAST_MULT.COLLAPSED_TRENCH : BLAST_MULT.TRENCH;
    }
    return BLAST_MULT.TRENCH;
  }
  if (soldier.posture === 'PRONE') return BLAST_MULT.PRONE;
  if (soldier.posture === 'CROUCH') return BLAST_MULT.CROUCH;
  return BLAST_MULT.STANDING;
}

export function addSuppression(ctx: SimContext, soldier: SoldierState, rawAmount: number): void {
  if (!soldier.alive || soldier.downed) return;
  let mult = 1.0;
  if (soldier.inTrenchId !== null) {
    const t = ctx.world.getTrenchAt(soldier.x, soldier.z);
    mult *= t && !t.collapsed ? 0.45 : 0.72;
  } else if (soldier.inBuildingId !== null) {
    const b = ctx.world.getBuildingById(soldier.inBuildingId);
    mult *= b?.fortified ? 0.35 : 0.55;
  } else if (soldier.posture === 'PRONE') {
    mult *= 0.6;
  } else if (soldier.posture === 'CROUCH') {
    mult *= 0.8;
  }
  const disciplineResist = 1.15 - soldier.traits.discipline * 0.4;
  const prevSuppression = soldier.suppression;
  soldier.suppression = clamp(soldier.suppression + rawAmount * mult * disciplineResist, 0, 100);
  soldier.morale = clamp(soldier.morale - rawAmount * mult * 0.16 * disciplineResist, 0, 100);
  soldier.inContact = true;
  soldier.lastHitTime = ctx.timeSec;
  if (prevSuppression < 55 && soldier.suppression >= 55) {
    ctx.emitRadio('SUPPRESSED', soldier.faction);
  }
}

export function downOrKillSoldier(
  ctx: SimContext,
  soldier: SoldierState,
  attackerFaction: Faction | null,
  killerSoldierId: number | null,
  killerVehicleId: number | null,
  lethalInstant = false
): void {
  if (!soldier.alive || (soldier.downed && !lethalInstant)) return;

  const wasRescuingId = soldier.rescueTargetId;
  const wasPartnerId = soldier.rescuePartnerId;

  // Release partner immediately for SOLO_DRAG transition (handled safely here & in medicRescue)
  if (wasPartnerId !== null) {
    const partner = ctx.getSoldierById(wasPartnerId);
    if (partner && partner.alive && partner.rescuePartnerId === soldier.id) {
      partner.rescuePartnerId = null;
      if (partner.rescueState === 'STRETCHER_2MAN' && partner.rescueTargetId !== null) {
        partner.rescueState = 'SOLO_DRAG';
        const cas = ctx.getSoldierById(partner.rescueTargetId);
        if (cas && cas.downed) {
          cas.beingRescuedById = partner.id;
          cas.posture = 'DRAGGED';
        }
      }
    }
  }
  soldier.rescuePartnerId = null;

  if (wasRescuingId !== null && soldier.rescueState !== 'NONE') {
    const cas = ctx.getSoldierById(wasRescuingId);
    if (cas && cas.beingRescuedById === soldier.id) {
      cas.beingRescuedById = null;
      if (cas.downed) cas.posture = 'DOWNED';
    }
  }
  soldier.rescueState = 'NONE';
  soldier.rescueTargetId = null;
  soldier.ropeAnchor = null;

  const killerSoldier = killerSoldierId !== null ? ctx.getSoldierById(killerSoldierId) : undefined;
  const killerVehicle = killerVehicleId !== null ? ctx.getVehicleById(killerVehicleId) : undefined;

  const syncSquadCounts = (squadId: number): void => {
    const sq = ctx.getSquadById(squadId);
    if (!sq) return;
    let aliveCount = 0;
    let downedCount = 0;
    for (const id of sq.soldierIds) {
      const member = ctx.getSoldierById(id);
      if (!member || !member.alive) continue;
      if (member.downed) downedCount++;
      else aliveCount++;
    }
    sq.aliveCount = aliveCount;
    sq.downedCount = downedCount;
  };

  if (lethalInstant || soldier.downCount >= 2) {
    soldier.hp = 0;
    soldier.alive = false;
    soldier.downed = false;
    soldier.bleedTimer = 0;
    soldier.posture = 'DOWNED';
    soldier.vx = 0;
    soldier.vz = 0;
    soldier.speed = 0;
    soldier.turnVel = 0;
    soldier.deathTimer = 14.0;
    soldier.path = [];
    soldier.targetPos = null;
    soldier.inTrenchId = null;
    ctx.releaseSoldierResources(soldier);
    soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);
    syncSquadCounts(soldier.squadId);
    ctx.economy[soldier.faction].losses += 1;
    ctx.economy[soldier.faction].tickets = Math.max(0, ctx.economy[soldier.faction].tickets - 1);
    ctx.updateRosterEntry(soldier, 'KIA');

    if (attackerFaction && attackerFaction !== soldier.faction) {
      ctx.economy[attackerFaction].kills += 1;
    }
    if (killerSoldier && killerSoldier.alive) {
      killerSoldier.kills += 1;
      awardSoldierXp(killerSoldier, 1.0);
    }
    if (killerVehicle && killerVehicle.alive) {
      killerVehicle.kills += 1;
    }
    ctx.world.addDangerHeat(soldier.x, soldier.z, 1.4);
  } else {
    soldier.hp = 1;
    soldier.downed = true;
    soldier.downCount += 1;
    soldier.bleedTimer = BLEEDOUT_SEC;
    soldier.posture = 'DOWNED';
    soldier.vx = 0;
    soldier.vz = 0;
    soldier.speed = 0;
    soldier.turnVel = 0;
    soldier.path = [];
    soldier.targetPos = null;
    soldier.jammed = false;
    syncSquadCounts(soldier.squadId);

    // Slight XP credit for incapacitating
    if (killerSoldier && killerSoldier.alive) {
      killerSoldier.kills += 1;
      awardSoldierXp(killerSoldier, 0.8);
    }
    if (killerVehicle && killerVehicle.alive) {
      killerVehicle.kills += 1;
    }
    if (attackerFaction && attackerFaction !== soldier.faction) {
      ctx.economy[attackerFaction].kills += 1;
    }
    ctx.world.addDangerHeat(soldier.x, soldier.z, 0.9);
  }
}

export function damageVehicle(
  ctx: SimContext,
  vehicle: VehicleState,
  baseDamage: number,
  attackerX: number,
  attackerZ: number,
  attackerFaction: Faction | null,
  killerSoldierId: number | null,
  killerVehicleId: number | null,
  isTopAttack = false,
  isExplosive = false
): void {
  if (!vehicle.alive) return;
  const { side, mult } = getArmorSideAndMult(vehicle, attackerX, attackerZ, isTopAttack);
  const effectiveDamage = baseDamage * mult;
  vehicle.hp -= effectiveDamage;
  vehicle.suppression = clamp(vehicle.suppression + (isExplosive ? 22 : 12), 0, 100);
  ctx.addImpact(
    vehicle.x + ctx.rng.range(-1.1, 1.1),
    vehicle.y + 1.1 + ctx.rng.range(0, 0.7),
    vehicle.z + ctx.rng.range(-1.1, 1.1),
    'SPARK',
    0.36
  );

  // Side hit track-throw mobility kill on tracked combat vehicles
  if (
    side === 'SIDE' &&
    !vehicle.tracked &&
    isVehicleCombat(vehicle.kind) &&
    (effectiveDamage >= 45 || (isExplosive && ctx.rng.next() < 0.35))
  ) {
    if (ctx.rng.next() < 0.42) {
      vehicle.tracked = true;
      vehicle.trackRepairTimer = 14.0;
      vehicle.speed = 0;
    }
  }

  if (vehicle.hp <= 0) {
    vehicle.hp = 0;
    vehicle.alive = false;
    vehicle.speed = 0;
    vehicle.path = [];
    vehicle.targetPos = null;
    ctx.economy[vehicle.faction].vehiclesLost += 1;
    ctx.economy[vehicle.faction].tickets = Math.max(0, ctx.economy[vehicle.faction].tickets - 8);
    if (attackerFaction && attackerFaction !== vehicle.faction) {
      ctx.economy[attackerFaction].kills += 1;
    }
    if (killerSoldierId !== null) {
      const ks = ctx.getSoldierById(killerSoldierId);
      if (ks && ks.alive) {
        ks.kills += 1;
        awardSoldierXp(ks, 2.5);
      }
    }
    if (killerVehicleId !== null) {
      const kv = ctx.getVehicleById(killerVehicleId);
      if (kv && kv.alive) {
        kv.kills += 1;
      }
    }
    ctx.world.addWreck(vehicle.kind, vehicle.x, vehicle.z, vehicle.facing);
    ctx.addExplosion(vehicle.x, vehicle.y + 1.0, vehicle.z, 7.5, 'VEHICLE', 1.1);
    ctx.addImpact(vehicle.x + ctx.rng.range(-1.6, 1.6), vehicle.y + 1.4, vehicle.z + ctx.rng.range(-1.6, 1.6), 'SPARK', 0.5);
    ctx.addImpact(vehicle.x + ctx.rng.range(-2.0, 2.0), vehicle.y + 0.2, vehicle.z + ctx.rng.range(-2.0, 2.0), 'DIRT', 0.75);
    ctx.emitAudio('EXPLOSION', vehicle.x, vehicle.y, vehicle.z, 1.35);
    ctx.world.addCrater(vehicle.x, vehicle.z, 3.2, 0.55);
    recordImpactDecal(ctx.world, {
      x: vehicle.x,
      z: vehicle.z,
      kind: 'CRATER',
      radius: 3.2,
      rotation: deterministicDecalRotation(vehicle.x, vehicle.z),
    });
    ctx.world.knockDownTreesInRadius(vehicle.x, vehicle.z, 7.0);
    ctx.world.addDangerHeat(vehicle.x, vehicle.z, 5.0);

    if (vehicle.faction === ctx.config.playerFaction) {
      ctx.pushFeed(`Eigenes Fahrzeug zerstört: ${vehicle.label}`, `Friendly vehicle lost: ${vehicle.label}`, 'COMBAT', vehicle.x, vehicle.z);
    } else {
      ctx.pushFeed(`Feindliches Fahrzeug zerstört: ${vehicle.label}`, `Enemy vehicle destroyed: ${vehicle.label}`, 'COMBAT', vehicle.x, vehicle.z);
    }

    if (vehicle.kind === 'SUPPLY_LORRY') {
      ctx.pendingLorryRespawns.push({ faction: vehicle.faction, timer: 45 });
      ctx.logCommander(
        vehicle.faction,
        'Versorgungs-LKW zerstört! Ersatz trifft in 45s ein.',
        'Supply Lorry destroyed! Replacement arrives in 45s.'
      );
    }
  }
}

export function triggerAutoSmokeCountermeasure(
  ctx: SimContext,
  vehicle: VehicleState,
  threatX: number,
  threatZ: number
): boolean {
  if (!vehicle.alive || !isVehicleCombat(vehicle.kind)) return false;
  if (vehicle.smokeCharges <= 0 || vehicle.smokeCooldown > 0) return false;

  vehicle.smokeCharges -= 1;
  vehicle.smokeCooldown = 18.0;
  const dx = threatX - vehicle.x;
  const dz = threatZ - vehicle.z;
  const len = Math.hypot(dx, dz) || 1;
  const sx = vehicle.x + (dx / len) * 9.0;
  const sz = vehicle.z + (dz / len) * 9.0;
  const sy = ctx.world.getHeightAt(sx, sz);
  ctx.addSmoke(sx, sy, sz, 11.5, 16.0);
  ctx.emitAudio('SMOKE_POP', sx, sy, sz, 0.9);
  return true;
}

export function damageBuildingEntity(
  ctx: SimContext,
  building: BuildingState,
  damage: number,
  attackerFaction: Faction | null
): void {
  if (!building.alive) return;
  building.hp -= damage;
  if (building.hp <= 0) {
    building.hp = 0;
    building.alive = false;
    building.complete = false;
    ctx.addExplosion(building.x, building.y + 2.0, building.z, building.radius + 4, 'COLLAPSE', 1.2);
    ctx.emitAudio('EXPLOSION', building.x, building.y, building.z, 1.4);
    const craterR = building.radius * 0.85;
    ctx.world.addCrater(building.x, building.z, craterR, 0.9);
    recordImpactDecal(ctx.world, {
      x: building.x,
      z: building.z,
      kind: 'CRATER',
      radius: craterR,
      rotation: deterministicDecalRotation(building.x, building.z),
    });
    if (building.kind === 'HQ') {
      ctx.economy[building.faction].tickets = Math.max(0, ctx.economy[building.faction].tickets - 100);
      ctx.logCommander(
        building.faction,
        'HQ zerstört! Schwere Ticket-Einbuße.',
        'HQ destroyed! Severe ticket loss.'
      );
      if (attackerFaction) {
        ctx.logCommander(
          attackerFaction,
          'Feindliches HQ ausgeschaltet!',
          'Enemy HQ neutralized!'
        );
      }
    } else if (building.kind === 'RESEARCH') {
      ctx.logCommander(
        building.faction,
        'Forschungszentrum zerstört! Kampfpanzer & Minimap gesperrt.',
        'Research center destroyed! MBTs & Minimap locked.'
      );
    }
  }
}

export function applyExplosion(
  ctx: SimContext,
  x: number,
  z: number,
  radius: number,
  maxDamage: number,
  kind: ExplosionEvent['kind'],
  attackerFaction: Faction | null,
  killerSoldierId: number | null,
  killerVehicleId: number | null,
  isTopAttack = false,
  craterDepth = 0.75
): void {
  const y = ctx.world.getHeightAt(x, z);
  ctx.addExplosion(x, y, z, radius, kind, kind === 'FRAG' ? 0.55 : 0.9);
  ctx.emitAudio(kind === 'FPV' ? 'FPV_DETONATE' : 'EXPLOSION', x, y, z, clamp(radius / 7.5, 0.65, 1.5));

  if (kind !== 'NET_INTERCEPT') {
    const dirtCount = radius >= 7 ? 3 : 2;
    for (let i = 0; i < dirtCount; i++) {
      const a = ctx.rng.next() * Math.PI * 2;
      const d = ctx.rng.range(0, radius * 0.45);
      const dx = x + Math.cos(a) * d;
      const dz = z + Math.sin(a) * d;
      ctx.addImpact(dx, ctx.world.getHeightAt(dx, dz) + 0.1, dz, 'DIRT', 0.72);
    }
  }

  if (craterDepth > 0 && kind !== 'NET_INTERCEPT') {
    if (craterDepth <= 0.15) {
      // Light impacts (e.g. Bradley/BMP-3 autocannon): emit scorch decal without deforming heightmap/navgrid.
      recordImpactDecal(ctx.world, {
        x,
        z,
        kind: 'SCORCH',
        radius: Math.max(1.2, radius * 0.45),
        rotation: deterministicDecalRotation(x, z),
      });
      ctx.world.addDangerHeat(x, z, 1.2);
    } else {
      const craterRadius = Math.max(1.8, radius * 0.48);
      ctx.world.addCrater(x, z, craterRadius, craterDepth);
      recordImpactDecal(ctx.world, {
        x,
        z,
        kind: 'CRATER',
        radius: craterRadius,
        rotation: deterministicDecalRotation(x, z),
      });
      ctx.world.knockDownTreesInRadius(x, z, radius * 1.15);
      ctx.world.damageTrenchInRadius(x, z, radius * 0.95, maxDamage * 0.75);
      ctx.world.damageFortificationsInRadius(x, z, radius, maxDamage * 0.8);
      ctx.world.addDangerHeat(x, z, 3.2);
    }
  }

  // Damage world multi-story buildings & handle crushed occupants
  if (kind !== 'NET_INTERCEPT') {
    for (const wb of ctx.world.getWorldBuildings()) {
      if (wb.collapsed) continue;
      const d = dist2D(x, z, wb.x, wb.z) - Math.max(wb.width, wb.depth) * 0.45;
      if (d <= radius) {
        const falloff = clamp(1 - Math.max(0, d) / radius, 0.15, 1);
        const res = ctx.world.damageBuilding(wb.id, maxDamage * falloff * 1.1);
        if (res.collapsedFloor) {
          ctx.addExplosion(wb.x, wb.y + wb.intactFloors * 3.0, wb.z, 8.5, 'COLLAPSE', 1.0);
          for (const occId of res.crushedOccupantIds) {
            const occ = ctx.getSoldierById(occId);
            if (occ && occ.alive) {
              downOrKillSoldier(ctx, occ, attackerFaction, killerSoldierId, killerVehicleId, res.fullyCollapsed);
            }
          }
        }
      }
    }
  }

  // Damage base buildings
  for (const b of ctx.buildings) {
    if (!b.alive) continue;
    const d = dist2D(x, z, b.x, b.z) - b.radius * 0.65;
    if (d <= radius) {
      const falloff = clamp(1 - Math.max(0, d) / radius, 0.2, 1);
      damageBuildingEntity(ctx, b, maxDamage * falloff * 0.85, attackerFaction);
    }
  }

  // Damage infantry with BLAST_MULT cover scaling
  for (const s of ctx.soldiers) {
    if (!s.alive) continue;
    const d = dist2D(x, z, s.x, s.z);
    if (d <= radius) {
      const falloff = clamp(1 - d / radius, 0.15, 1);
      const blastMult = getSoldierBlastMultiplier(ctx, s);
      const dmg = maxDamage * falloff * blastMult;
      if (!s.downed && dmg > 0) {
        s.hp -= dmg;
        if (s.hp <= 0) {
          downOrKillSoldier(ctx, s, attackerFaction, killerSoldierId, killerVehicleId, dmg >= 140);
        }
      }
      if (!s.downed) {
        addSuppression(ctx, s, 45 * falloff * Math.max(0.25, blastMult));
      }
    } else if (d <= radius * 2.1 && !s.downed) {
      addSuppression(ctx, s, 18 * (1 - d / (radius * 2.1)));
    }
  }

  // Damage vehicles with directional armor
  for (const v of ctx.vehicles) {
    if (!v.alive) continue;
    const d = dist2D(x, z, v.x, v.z) - 2.2;
    if (d <= radius) {
      const falloff = clamp(1 - Math.max(0, d) / radius, 0.22, 1);
      damageVehicle(
        ctx,
        v,
        maxDamage * falloff * 0.72,
        x,
        z,
        attackerFaction,
        killerSoldierId,
        killerVehicleId,
        isTopAttack,
        true
      );
    }
  }
}

export function throwFragGrenade(
  ctx: SimContext,
  soldier: SoldierState,
  targetX: number,
  targetZ: number
): boolean {
  if (!soldier.alive || soldier.downed || soldier.grenades <= 0) return false;
  const d = dist2D(soldier.x, soldier.z, targetX, targetZ);
  if (d > 28) return false;

  soldier.grenades -= 1;
  const scatter = d * 0.08 + soldier.suppression * 0.02;
  const gx = targetX + ctx.rng.range(-scatter, scatter);
  const gz = targetZ + ctx.rng.range(-scatter, scatter);
  const gy = ctx.world.getHeightAt(gx, gz);
  ctx.addProjectile(soldier.x, getSoldierEyeHeight(soldier), soldier.z, gx, gy + 0.3, gz, 'RPG', soldier.faction, 0.48);
  applyExplosion(ctx, gx, gz, 6.2, 118, 'FRAG', soldier.faction, soldier.id, null, false, 0.32);
  return true;
}

export function throwSmokeGrenade(
  ctx: SimContext,
  soldier: SoldierState,
  targetX: number,
  targetZ: number
): boolean {
  if (!soldier.alive || soldier.downed || soldier.smokeGrenades <= 0) return false;
  const d = dist2D(soldier.x, soldier.z, targetX, targetZ);
  if (d > 48) return false;

  soldier.smokeGrenades -= 1;
  const sy = ctx.world.getHeightAt(targetX, targetZ);
  ctx.addSmoke(targetX, sy, targetZ, 10.5, 18.0);
  ctx.emitAudio('SMOKE_POP', targetX, sy, targetZ, 0.85);
  return true;
}

export function computeShooterAccuracy(
  soldier: SoldierState,
  dist: number,
  weaponRange: number,
  losStatus: 'EXPOSED' | 'HULL_DOWN' | 'FULL_COVER'
): number {
  let acc = 0.56;
  const rangeRatio = clamp(dist / Math.max(10, weaponRange), 0, 1.2);
  acc *= 1.15 - rangeRatio * 0.62;

  if (soldier.role === 'MARKSMAN') acc *= 1.38;
  else if (soldier.role === 'MG') acc *= 0.88;
  else if (soldier.role === 'AT') acc *= 1.05;

  if (soldier.posture === 'PRONE') acc *= 1.24;
  else if (soldier.posture === 'CROUCH') acc *= 1.08;
  else acc *= 0.94;

  if (soldier.inTrenchId !== null) acc *= 1.12;
  if (soldier.inBuildingId !== null) acc *= 1.12;

  // Veterancy bonus (rank 0..4)
  acc *= 1.0 + soldier.rank * 0.1;

  // Suppression degrades accuracy heavily (blind fire when pinned!)
  acc *= clamp(1.0 - soldier.suppression / 130, 0.14, 1.0);

  if (losStatus === 'HULL_DOWN') acc *= 0.42;
  return clamp(acc, 0.04, 0.94);
}

function getPreferredTargetsForSoldier(
  ctx: SimContext,
  soldier: SoldierState,
  range: number
): { targetSoldier?: SoldierState; targetVehicle?: VehicleState; targetBuilding?: BuildingState; dist: number } | null {
  const enemy = oppositeFaction(soldier.faction);
  const eyeY = getSoldierEyeHeight(soldier);

  // AT soldiers strongly prioritize enemy vehicles first
  if (soldier.role === 'AT') {
    let bestV: VehicleState | undefined;
    let bestD = Infinity;
    for (const v of ctx.vehicles) {
      if (!v.alive || v.faction !== enemy) continue;
      const d = dist2D(soldier.x, soldier.z, v.x, v.z);
      if (d > range) continue;
      const los = ctx.world.checkLOS(soldier.x, eyeY, soldier.z, v.x, v.z, v.y + 0.9, 'STAND');
      if (los.status === 'FULL_COVER') continue;
      const score = d - (isVehicleCombat(v.kind) ? 35 : 0);
      if (score < bestD) {
        bestD = score;
        bestV = v;
      }
    }
    if (bestV) {
      return { targetVehicle: bestV, dist: dist2D(soldier.x, soldier.z, bestV.x, bestV.z) };
    }
  }

  const candidates: { s: SoldierState; d: number; score: number }[] = [];
  for (const e of ctx.soldiers) {
    if (!e.alive || e.downed || e.faction !== enemy) continue;
    const d = dist2D(soldier.x, soldier.z, e.x, e.z);
    if (d > range) continue;
    const score = d - (e.role === 'MG' || e.role === 'AT' ? 10 : 0) + (e.posture === 'PRONE' ? 6 : 0);
    candidates.push({ s: e, d, score });
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.score - b.score);
    const limit = Math.min(4, candidates.length);
    for (let i = 0; i < limit; i++) {
      const e = candidates[i].s;
      const los = ctx.world.checkLOS(soldier.x, eyeY, soldier.z, e.x, e.z, e.y, e.posture);
      if (los.status !== 'FULL_COVER') {
        return { targetSoldier: e, dist: candidates[i].d };
      }
    }
  }

  // Fallback: unarmored enemy vehicles or close buildings
  for (const v of ctx.vehicles) {
    if (!v.alive || v.faction !== enemy) continue;
    const d = dist2D(soldier.x, soldier.z, v.x, v.z);
    if (d > range) continue;
    if (soldier.role !== 'AT' && isVehicleCombat(v.kind) && d > 25) continue;
    const los = ctx.world.checkLOS(soldier.x, eyeY, soldier.z, v.x, v.z, v.y + 0.9, 'STAND');
    if (los.status !== 'FULL_COVER') {
      return { targetVehicle: v, dist: d };
    }
  }

  for (const b of ctx.buildings) {
    if (!b.alive || b.faction !== enemy) continue;
    const d = dist2D(soldier.x, soldier.z, b.x, b.z);
    if (d > range - 4) continue;
    return { targetBuilding: b, dist: d };
  }
  return null;
}

function applyNearMissSuppression(
  ctx: SimContext,
  targetX: number,
  targetZ: number,
  enemyFaction: Faction,
  amount: number
): void {
  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed || s.faction !== enemyFaction) continue;
    const d = dist2D(s.x, s.z, targetX, targetZ);
    if (d <= 5.5) {
      addSuppression(ctx, s, amount * (1 - d / 7.0));
    }
  }
}

const firstContactLogged = new WeakMap<SimContext, boolean>();
const lastContactFeedSec = new WeakMap<SimContext, number>();
const soldierAimTrack = new WeakMap<SoldierState, { heading: number; untilSec: number }>();

const SOLDIER_COMBAT_TURN_RATE = 10.0; // rad/s

function notifyContact(ctx: SimContext, shooterFaction: Faction, enemyFaction: Faction, x: number, z: number): void {
  ctx.emitRadio('CONTACT', shooterFaction);
  ctx.emitRadio('CONTACT', enemyFaction);
  const last = lastContactFeedSec.get(ctx) ?? -999;
  if (!firstContactLogged.get(ctx)) {
    firstContactLogged.set(ctx, true);
    lastContactFeedSec.set(ctx, ctx.timeSec);
    ctx.pushFeed('Erster Feindkontakt!', 'First enemy contact!', 'COMBAT', x, z);
  } else if (ctx.timeSec - last >= 22.0) {
    lastContactFeedSec.set(ctx, ctx.timeSec);
    ctx.pushFeed('Gefechtskontakt gemeldet', 'Enemy contact reported', 'COMBAT', x, z);
  }
}

export function stepSoldierCombat(ctx: SimContext, soldier: SoldierState, dt: number): void {
  if (!soldier.alive || soldier.downed) return;
  if (soldier.role === 'MEDIC' || soldier.role === 'STRETCHER') return;
  if (soldier.rescueState !== 'NONE') return;

  // Cooldowns & jam clearing
  soldier.fireCooldown = Math.max(0, soldier.fireCooldown - dt);
  if (soldier.jammed) {
    const inCover = soldier.inTrenchId !== null || soldier.inBuildingId !== null || soldier.coverSlotId !== null;
    soldier.jamClearTimer -= dt * (inCover ? 1.5 : 1.0);
    if (soldier.jamClearTimer <= 0) {
      soldier.jammed = false;
      soldier.jamClearTimer = 0;
    }
    return;
  }

  // Smoothly continue rotating toward the active combat heading between shots (no 1-frame snap)
  const trackedAim = soldierAimTrack.get(soldier);
  if (trackedAim && ctx.timeSec <= trackedAim.untilSec && soldier.path.length === 0) {
    const prevFacing = soldier.facing;
    soldier.facing = stepAngleToward(soldier.facing, trackedAim.heading, SOLDIER_COMBAT_TURN_RATE * dt);
    soldier.turnVel = normalizeAngle(soldier.facing - prevFacing) / Math.max(dt, 1e-4);
  }

  if (soldier.fireCooldown > 0 || soldier.ammo <= 0) return;

  const squad = ctx.getSquadById(soldier.squadId);
  const spec = UNIT_SPECS[squad?.kind ?? 'RIFLE_SQUAD'];
  const weaponRange =
    soldier.role === 'MARKSMAN'
      ? 92
      : soldier.role === 'MG'
        ? 80
        : soldier.role === 'AT'
          ? 74
          : spec.weaponRange;

  const target = getPreferredTargetsForSoldier(ctx, soldier, weaponRange);
  if (!target) {
    soldier.fireCooldown = 0.25;
    return;
  }

  // Smoothly turn toward target (~10 rad/s)
  const tx = target.targetSoldier?.x ?? target.targetVehicle?.x ?? target.targetBuilding!.x;
  const tz = target.targetSoldier?.z ?? target.targetVehicle?.z ?? target.targetBuilding!.z;
  const ty =
    target.targetSoldier !== undefined
      ? target.targetSoldier.y + 0.85
      : target.targetVehicle !== undefined
        ? target.targetVehicle.y + 1.0
        : target.targetBuilding!.y + 2.0;
  const desiredAim = Math.atan2(tx - soldier.x, tz - soldier.z);
  soldierAimTrack.set(soldier, { heading: desiredAim, untilSec: ctx.timeSec + 1.4 });
  const prevFacing = soldier.facing;
  soldier.facing = stepAngleToward(soldier.facing, desiredAim, SOLDIER_COMBAT_TURN_RATE * dt);
  soldier.turnVel = normalizeAngle(soldier.facing - prevFacing) / Math.max(dt, 1e-4);
  soldier.inContact = true;
  soldier.lastHitTime = ctx.timeSec;
  if (squad) squad.inContact = true;

  // Weapon jam check
  const jamChance = (soldier.role === 'MG' ? 0.011 : soldier.role === 'AT' ? 0.004 : 0.007) + soldier.suppression * 0.00012;
  if (ctx.rng.next() < jamChance) {
    soldier.jammed = true;
    soldier.jamClearTimer = ctx.rng.range(1.6, 2.9);
    soldier.fireCooldown = 0.6;
    return;
  }

  // Consume ammo & set cooldown scaled by veterancy
  soldier.ammo = Math.max(0, soldier.ammo - 1);
  const baseInterval =
    soldier.role === 'MG'
      ? 0.24
      : soldier.role === 'AT'
        ? 4.2
        : soldier.role === 'MARKSMAN'
          ? 1.55
          : spec.fireInterval;
  const fireRateMult = 1.0 + soldier.rank * 0.07;
  const supSlow = soldier.suppression > 65 ? 1.55 : soldier.suppression > 35 ? 1.2 : 1.0;
  soldier.fireCooldown = (baseInterval * supSlow) / fireRateMult;

  const eyeY = getSoldierEyeHeight(soldier);
  const enemy = oppositeFaction(soldier.faction);
  notifyContact(ctx, soldier.faction, enemy, tx, tz);

  if (soldier.role === 'AT' && (target.targetVehicle || target.targetBuilding)) {
    // Check vehicle auto-smoke countermeasures breaking AT/RPG lock!
    if (target.targetVehicle && triggerAutoSmokeCountermeasure(ctx, target.targetVehicle, soldier.x, soldier.z)) {
      const mx = tx + ctx.rng.range(-8, 8);
      const mz = tz + ctx.rng.range(-8, 8);
      ctx.addProjectile(soldier.x, eyeY, soldier.z, mx, ty + 1.5, mz, 'RPG', soldier.faction, 0.48);
      ctx.addImpact(mx, ctx.world.getHeightAt(mx, mz) + 0.1, mz, 'DIRT', 0.68);
      ctx.emitAudio('RPG', soldier.x, eyeY, soldier.z, 0.95);
      return;
    }
    const los = ctx.world.checkLOS(soldier.x, eyeY, soldier.z, tx, tz, ty - 0.9, 'STAND');
    const hitChance = computeShooterAccuracy(soldier, target.dist, weaponRange, los.status) * 1.15;
    ctx.emitAudio('RPG', soldier.x, eyeY, soldier.z, 1.0);
    if (ctx.rng.next() < hitChance) {
      ctx.addProjectile(soldier.x, eyeY, soldier.z, tx, ty, tz, 'RPG', soldier.faction, 0.48);
      if (target.targetVehicle) {
        damageVehicle(ctx, target.targetVehicle, 165, soldier.x, soldier.z, soldier.faction, soldier.id, null, false, true);
        ctx.addExplosion(tx, ty, tz, 4.5, 'RPG', 0.6);
      } else if (target.targetBuilding) {
        damageBuildingEntity(ctx, target.targetBuilding, 145, soldier.faction);
        ctx.addExplosion(tx, ty, tz, 5.0, 'RPG', 0.6);
        ctx.addImpact(tx, ty, tz, 'DIRT', 0.72);
      }
    } else {
      const mx = tx + ctx.rng.range(-7, 7);
      const mz = tz + ctx.rng.range(-7, 7);
      ctx.addProjectile(soldier.x, eyeY, soldier.z, mx, ctx.world.getHeightAt(mx, mz) + 0.3, mz, 'RPG', soldier.faction, 0.48);
      applyExplosion(ctx, mx, mz, 4.0, 55, 'RPG', soldier.faction, soldier.id, null, false, 0.28);
    }
    return;
  }

  // Ballistic small arms / MG / Marksman
  const projKind = soldier.role === 'MG' ? 'MG' : 'BULLET';
  const tracerTtl = projKind === 'MG' ? 0.29 : 0.25;
  ctx.emitAudio(soldier.role === 'MG' ? 'MG' : 'RIFLE', soldier.x, eyeY, soldier.z, soldier.role === 'MG' ? 0.72 : 0.48);

  if (target.targetSoldier) {
    const ts = target.targetSoldier;
    const los = ctx.world.checkLOS(soldier.x, eyeY, soldier.z, ts.x, ts.z, ts.y, ts.posture);
    const hitChance = computeShooterAccuracy(soldier, target.dist, weaponRange, los.status);
    const baseDmg =
      soldier.role === 'MARKSMAN'
        ? 34
        : soldier.role === 'MG'
          ? 12
          : spec.damage;

    if (ctx.rng.next() < hitChance) {
      ctx.addProjectile(soldier.x, eyeY, soldier.z, ts.x, ty, ts.z, projKind, soldier.faction, tracerTtl);
      const coverScale = ts.inBuildingId !== null ? 0.68 : ts.inTrenchId !== null ? 0.52 : ts.posture === 'PRONE' ? 0.75 : 1.0;
      ts.hp -= baseDmg * coverScale;
      addSuppression(ctx, ts, spec.suppressionPerShot * 1.15);
      if (ts.hp <= 0) {
        downOrKillSoldier(ctx, ts, soldier.faction, soldier.id, null, false);
      }
    } else {
      const mx = ts.x + ctx.rng.range(-2.6, 2.6);
      const mz = ts.z + ctx.rng.range(-2.6, 2.6);
      ctx.addProjectile(soldier.x, eyeY, soldier.z, mx, ty + ctx.rng.range(-0.6, 0.8), mz, projKind, soldier.faction, tracerTtl);
      ctx.addImpact(mx, ctx.world.getHeightAt(mx, mz) + 0.1, mz, 'DIRT', 0.58);
      applyNearMissSuppression(ctx, mx, mz, enemy, spec.suppressionPerShot);
    }
  } else if (target.targetVehicle) {
    ctx.addProjectile(soldier.x, eyeY, soldier.z, tx, ty, tz, projKind, soldier.faction, tracerTtl);
    const dmg = isVehicleCombat(target.targetVehicle.kind) ? 2.5 : spec.damage * 0.75;
    damageVehicle(ctx, target.targetVehicle, dmg, soldier.x, soldier.z, soldier.faction, soldier.id, null, false, false);
  } else if (target.targetBuilding) {
    ctx.addProjectile(soldier.x, eyeY, soldier.z, tx, ty, tz, projKind, soldier.faction, tracerTtl);
    ctx.addImpact(tx, ty, tz, 'DIRT', 0.55);
    damageBuildingEntity(ctx, target.targetBuilding, spec.damage * 0.4, soldier.faction);
  }
}

interface VehicleCachedTarget {
  kind: 'NONE' | 'VEHICLE' | 'SOLDIER' | 'BUILDING';
  id: number;
}

interface VehiclePoseSnapshot {
  x: number;
  z: number;
  facing: number;
}

const vehicleTargetCache = new WeakMap<VehicleState, VehicleCachedTarget>();
const mobileCoverCache = new WeakMap<SimContext, Map<number, VehiclePoseSnapshot>>();
const smokeEmptyCache = new WeakMap<SimContext, boolean>();

const MOBILE_COVER_MOVE_EPS_SQ = 0.15 * 0.15;
const MOBILE_COVER_TURN_EPS = 0.05;

export function stepVehicleCombat(ctx: SimContext, vehicle: VehicleState, dt: number): void {
  if (!vehicle.alive || !isVehicleCombat(vehicle.kind)) return;

  vehicle.fireCooldown = Math.max(0, vehicle.fireCooldown - dt);
  vehicle.mgCooldown = Math.max(0, vehicle.mgCooldown - dt);
  vehicle.smokeCooldown = Math.max(0, vehicle.smokeCooldown - dt);
  vehicle.suppression = Math.max(0, vehicle.suppression - dt * 10);

  if (vehicle.tracked) {
    vehicle.trackRepairTimer -= dt;
    if (vehicle.trackRepairTimer <= 0) {
      vehicle.tracked = false;
      vehicle.trackRepairTimer = 0;
    }
  }

  const spec = UNIT_SPECS[vehicle.kind];
  const enemy = oppositeFaction(vehicle.faction);
  const muzzleY = vehicle.y + 1.85;
  const cached = vehicleTargetCache.get(vehicle);
  const canFireMain = vehicle.fireCooldown <= 0 && vehicle.ammo > 0;
  const canFireMg = vehicle.mgCooldown <= 0;

  // Skip full enemy checkLOS() sweeps while both main gun and coaxial MG are on cooldown.
  if (!canFireMain && !canFireMg) {
    if (cached && cached.kind !== 'NONE') {
      let cx: number | undefined;
      let cz: number | undefined;
      if (cached.kind === 'VEHICLE') {
        const cv = ctx.getVehicleById(cached.id);
        if (cv && cv.alive) {
          cx = cv.x;
          cz = cv.z;
        }
      } else if (cached.kind === 'SOLDIER') {
        const cs = ctx.getSoldierById(cached.id);
        if (cs && cs.alive && !cs.downed) {
          cx = cs.x;
          cz = cs.z;
        }
      } else {
        const cb = ctx.getBuildingById(cached.id);
        if (cb && cb.alive) {
          cx = cb.x;
          cz = cb.z;
        }
      }
      if (cx !== undefined && cz !== undefined) {
        const desiredTurret = Math.atan2(cx - vehicle.x, cz - vehicle.z);
        const turnRate = vehicle.kind === 'LEOPARD_2A7V' || vehicle.kind === 'T90' ? 1.55 : 2.3;
        vehicle.turretFacing = stepAngleToward(vehicle.turretFacing, desiredTurret, turnRate * dt);
      }
    }
    return;
  }

  // Pick best target (armor -> light vehicle -> infantry -> building)
  let targetV: VehicleState | undefined;
  let targetS: SoldierState | undefined;
  let targetB: BuildingState | undefined;

  const shouldScan = !cached || (ctx.tick + vehicle.id) % 4 === 0;

  if (!shouldScan && cached) {
    // Re-validate cached target only (at most 1 LOS check).
    if (cached.kind === 'VEHICLE') {
      const ev = ctx.getVehicleById(cached.id);
      if (ev && ev.alive && ev.faction === enemy && dist2D(vehicle.x, vehicle.z, ev.x, ev.z) <= spec.weaponRange) {
        const los = ctx.world.checkLOS(vehicle.x, muzzleY, vehicle.z, ev.x, ev.z, ev.y + 1.0, 'STAND');
        if (los.status !== 'FULL_COVER') targetV = ev;
      }
    } else if (cached.kind === 'SOLDIER') {
      const es = ctx.getSoldierById(cached.id);
      if (es && es.alive && !es.downed && es.faction === enemy && dist2D(vehicle.x, vehicle.z, es.x, es.z) <= spec.weaponRange * 0.92) {
        const los = ctx.world.checkLOS(vehicle.x, muzzleY, vehicle.z, es.x, es.z, es.y, es.posture);
        if (los.status !== 'FULL_COVER') targetS = es;
      }
    } else if (cached.kind === 'BUILDING') {
      const eb = ctx.getBuildingById(cached.id);
      if (eb && eb.alive && eb.faction === enemy && dist2D(vehicle.x, vehicle.z, eb.x, eb.z) <= spec.weaponRange) {
        targetB = eb;
      }
    }
    if (!targetV && !targetS && !targetB && cached.kind !== 'NONE') {
      vehicleTargetCache.set(vehicle, { kind: 'NONE', id: 0 });
    }
  } else {
    // Full staggered scan (5 Hz at 20 Hz tick rate)
    let bestScore = Infinity;

    for (const ev of ctx.vehicles) {
      if (!ev.alive || ev.faction !== enemy) continue;
      const d = dist2D(vehicle.x, vehicle.z, ev.x, ev.z);
      if (d > spec.weaponRange) continue;
      const los = ctx.world.checkLOS(vehicle.x, muzzleY, vehicle.z, ev.x, ev.z, ev.y + 1.0, 'STAND');
      if (los.status === 'FULL_COVER') continue;
      const score = d - (isVehicleCombat(ev.kind) ? 45 : 15);
      if (score < bestScore) {
        bestScore = score;
        targetV = ev;
      }
    }

    if (!targetV) {
      for (const es of ctx.soldiers) {
        if (!es.alive || es.downed || es.faction !== enemy) continue;
        const d = dist2D(vehicle.x, vehicle.z, es.x, es.z);
        if (d > spec.weaponRange * 0.92) continue;
        const los = ctx.world.checkLOS(vehicle.x, muzzleY, vehicle.z, es.x, es.z, es.y, es.posture);
        if (los.status === 'FULL_COVER') continue;
        if (d < bestScore) {
          bestScore = d;
          targetS = es;
        }
      }
    }

    if (!targetV && !targetS) {
      for (const eb of ctx.buildings) {
        if (!eb.alive || eb.faction !== enemy) continue;
        const d = dist2D(vehicle.x, vehicle.z, eb.x, eb.z);
        if (d <= spec.weaponRange) {
          targetB = eb;
          break;
        }
      }
    }

    if (targetV) {
      vehicleTargetCache.set(vehicle, { kind: 'VEHICLE', id: targetV.id });
    } else if (targetS) {
      vehicleTargetCache.set(vehicle, { kind: 'SOLDIER', id: targetS.id });
    } else if (targetB) {
      vehicleTargetCache.set(vehicle, { kind: 'BUILDING', id: targetB.id });
    } else {
      vehicleTargetCache.set(vehicle, { kind: 'NONE', id: 0 });
    }
  }

  if (!targetV && !targetS && !targetB) return;

  const tx = targetV?.x ?? targetS?.x ?? targetB!.x;
  const tz = targetV?.z ?? targetS?.z ?? targetB!.z;
  const ty =
    targetV !== undefined
      ? targetV.y + 1.0
      : targetS !== undefined
        ? targetS.y + 0.8
        : targetB!.y + 2.0;

  const desiredTurret = Math.atan2(tx - vehicle.x, tz - vehicle.z);
  const turnRate = vehicle.kind === 'LEOPARD_2A7V' || vehicle.kind === 'T90' ? 1.55 : 2.3;
  vehicle.turretFacing = stepAngleToward(vehicle.turretFacing, desiredTurret, turnRate * dt);
  if (Math.abs(normalizeAngle(desiredTurret - vehicle.turretFacing)) > 0.35) return;

  const isTank = vehicle.kind === 'LEOPARD_2A7V' || vehicle.kind === 'T90';

  if (canFireMain) {
    vehicle.ammo -= 1;
    vehicle.fireCooldown = spec.fireInterval;
    notifyContact(ctx, vehicle.faction, enemy, tx, tz);
    if (isTank) {
      ctx.emitAudio('TANK_SHELL', vehicle.x, muzzleY, vehicle.z, 1.35);
      ctx.addProjectile(vehicle.x, muzzleY, vehicle.z, tx, ty, tz, 'SHELL', vehicle.faction, 0.42);
      if (targetV) {
        damageVehicle(ctx, targetV, spec.damage, vehicle.x, vehicle.z, vehicle.faction, null, vehicle.id, false, true);
        applyExplosion(ctx, tx, tz, 4.8, 70, 'SHELL', vehicle.faction, null, vehicle.id, false, 0.48);
      } else if (targetS) {
        applyExplosion(ctx, tx, tz, 6.2, 130, 'SHELL', vehicle.faction, null, vehicle.id, false, 0.52);
      } else if (targetB) {
        damageBuildingEntity(ctx, targetB, spec.damage * 0.9, vehicle.faction);
        applyExplosion(ctx, tx, tz, 5.5, 65, 'SHELL', vehicle.faction, null, vehicle.id, false, 0.45);
      }
    } else {
      // IFV autocannon
      ctx.emitAudio('AUTOCANNON', vehicle.x, muzzleY, vehicle.z, 0.92);
      ctx.addProjectile(vehicle.x, muzzleY, vehicle.z, tx, ty, tz, 'AUTOCANNON', vehicle.faction, 0.34);
      if (targetV) {
        damageVehicle(ctx, targetV, spec.damage, vehicle.x, vehicle.z, vehicle.faction, null, vehicle.id, false, false);
      } else if (targetS) {
        applyExplosion(ctx, tx, tz, 2.8, spec.damage * 0.95, 'FRAG', vehicle.faction, null, vehicle.id, false, 0.12);
      } else if (targetB) {
        ctx.addImpact(tx, ty, tz, 'DIRT', 0.65);
        damageBuildingEntity(ctx, targetB, spec.damage * 0.7, vehicle.faction);
      }
    }
  } else if (canFireMg && targetS) {
    // Coaxial MG fallback
    vehicle.mgCooldown = 0.28;
    ctx.emitAudio('MG', vehicle.x, muzzleY, vehicle.z, 0.55);
    const hit = ctx.rng.next() < 0.36;
    const mx = hit ? tx : tx + ctx.rng.range(-2.5, 2.5);
    const mz = hit ? tz : tz + ctx.rng.range(-2.5, 2.5);
    ctx.addProjectile(vehicle.x, muzzleY, vehicle.z, mx, ty, mz, 'MG', vehicle.faction, 0.29);
    if (hit) {
      targetS.hp -= 12;
      addSuppression(ctx, targetS, 14);
      if (targetS.hp <= 0) downOrKillSoldier(ctx, targetS, vehicle.faction, null, vehicle.id, false);
    } else {
      ctx.addImpact(mx, ctx.world.getHeightAt(mx, mz) + 0.1, mz, 'DIRT', 0.58);
      applyNearMissSuppression(ctx, mx, mz, enemy, 12);
    }
  }
}

export function stepFortificationCombat(ctx: SimContext, dt: number): void {
  for (const f of ctx.world.getFortifications()) {
    if (!f.alive || !f.complete || f.kind !== 'MG_NEST') continue;
    f.fireCooldown = Math.max(0, f.fireCooldown - dt);
    if (f.fireCooldown > 0) continue;

    // MG nest shoots automatically if a friendly soldier is near (within 10m) or garrisoned
    let hasCrew = false;
    for (const s of ctx.soldiers) {
      if (s.alive && !s.downed && s.faction === f.faction && dist2D(s.x, s.z, f.x, f.z) <= 10) {
        hasCrew = true;
        f.crewSoldierId = s.id;
        break;
      }
    }
    if (!hasCrew) {
      f.crewSoldierId = null;
      continue;
    }

    const enemy = oppositeFaction(f.faction);
    let target: SoldierState | undefined;
    let bestD = 72;
    for (const e of ctx.soldiers) {
      if (!e.alive || e.downed || e.faction !== enemy) continue;
      const d = dist2D(f.x, f.z, e.x, e.z);
      if (d >= bestD) continue;
      const los = ctx.world.checkLOS(f.x, f.y + 1.15, f.z, e.x, e.z, e.y, e.posture);
      if (los.status !== 'FULL_COVER') {
        bestD = d;
        target = e;
      }
    }
    if (!target) continue;

    f.fireCooldown = 0.28;
    ctx.emitAudio('MG', f.x, f.y + 1.15, f.z, 0.65);
    const hit = ctx.rng.next() < 0.34;
    const tx = hit ? target.x : target.x + ctx.rng.range(-2.4, 2.4);
    const tz = hit ? target.z : target.z + ctx.rng.range(-2.4, 2.4);
    ctx.addProjectile(f.x, f.y + 1.15, f.z, tx, target.y + 0.8, tz, 'MG', f.faction, 0.29);
    if (hit) {
      target.hp -= 10;
      addSuppression(ctx, target, 15);
      if (target.hp <= 0) {
        downOrKillSoldier(ctx, target, f.faction, f.crewSoldierId, null, false);
      }
    } else {
      ctx.addImpact(tx, ctx.world.getHeightAt(tx, tz) + 0.1, tz, 'DIRT', 0.58);
      applyNearMissSuppression(ctx, tx, tz, enemy, 12);
    }
  }
}

export function stepBallistics(ctx: SimContext, dt: number): void {
  // Update visual lifetimes
  for (let i = ctx.projectiles.length - 1; i >= 0; i--) {
    ctx.projectiles[i].ttl -= dt;
    if (ctx.projectiles[i].ttl <= 0) ctx.projectiles.splice(i, 1);
  }
  for (let i = ctx.smokes.length - 1; i >= 0; i--) {
    ctx.smokes[i].ttl -= dt;
    if (ctx.smokes[i].ttl <= 0) ctx.smokes.splice(i, 1);
  }
  for (let i = ctx.explosions.length - 1; i >= 0; i--) {
    ctx.explosions[i].ttl -= dt;
    if (ctx.explosions[i].ttl <= 0) ctx.explosions.splice(i, 1);
  }
  for (let i = ctx.impacts.length - 1; i >= 0; i--) {
    ctx.impacts[i].ttl -= dt;
    if (ctx.impacts[i].ttl <= 0) ctx.impacts.splice(i, 1);
  }

  // Sync active smoke clouds into world engine before LOS checks
  if (ctx.smokes.length === 0) {
    if (!smokeEmptyCache.get(ctx)) {
      ctx.world.setActiveSmokes([]);
      smokeEmptyCache.set(ctx, true);
    }
  } else {
    smokeEmptyCache.set(ctx, false);
    ctx.world.setActiveSmokes(ctx.smokes.map((sm) => ({ x: sm.x, z: sm.z, radius: sm.radius })));
  }

  // Rebuild mobile vehicle cover slots only when roster changes or any vehicle moved >0.15m / turned >0.05 rad.
  let poseCache = mobileCoverCache.get(ctx);
  let mobileDirty = poseCache === undefined;
  let aliveVehCount = 0;
  for (let i = 0; i < ctx.vehicles.length; i++) {
    const v = ctx.vehicles[i];
    if (!v.alive) continue;
    aliveVehCount++;
    if (mobileDirty || !poseCache) continue;
    const prev = poseCache.get(v.id);
    if (!prev) {
      mobileDirty = true;
      continue;
    }
    const dx = v.x - prev.x;
    const dz = v.z - prev.z;
    if (dx * dx + dz * dz > MOBILE_COVER_MOVE_EPS_SQ || Math.abs(normalizeAngle(v.facing - prev.facing)) > MOBILE_COVER_TURN_EPS) {
      mobileDirty = true;
    }
  }
  if (!mobileDirty && poseCache && aliveVehCount !== poseCache.size) {
    mobileDirty = true;
  }

  if (mobileDirty) {
    const nextCache = new Map<number, VehiclePoseSnapshot>();
    const covers: {
      id: number;
      x: number;
      y: number;
      z: number;
      facing: number;
      halfLength: number;
      halfWidth: number;
      height: number;
    }[] = [];
    for (let i = 0; i < ctx.vehicles.length; i++) {
      const v = ctx.vehicles[i];
      if (!v.alive) continue;
      nextCache.set(v.id, { x: v.x, z: v.z, facing: v.facing });
      covers.push({
        id: v.id,
        x: v.x,
        y: v.y,
        z: v.z,
        facing: v.facing,
        halfLength: isVehicleCombat(v.kind) ? 3.2 : 2.8,
        halfWidth: 1.5,
        height: 2.1,
      });
    }
    mobileCoverCache.set(ctx, nextCache);
    ctx.world.setMobileCovers(covers);
  }

  for (const s of ctx.soldiers) {
    stepSoldierCombat(ctx, s, dt);
  }
  for (const v of ctx.vehicles) {
    stepVehicleCombat(ctx, v, dt);
  }
  stepFortificationCombat(ctx, dt);

  // Decay suppression slowly for idle units
  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed) continue;
    const decayRate =
      s.inTrenchId !== null ? 11.5 : s.inBuildingId !== null ? 10.5 : s.posture === 'PRONE' ? 8.5 : 6.2;
    s.suppression = Math.max(0, s.suppression - decayRate * dt);
    if (ctx.timeSec - s.lastHitTime > 7.0) {
      s.inContact = false;
      s.morale = Math.min(100, s.morale + 2.8 * dt);
    }
  }
}

export function findNearestHostileSquadCenter(ctx: SimContext, faction: Faction, x: number, z: number, maxRange: number): Vec2 | null {
  let best: SquadState | null = null;
  let bestD = maxRange;
  const enemy = oppositeFaction(faction);
  for (const sq of ctx.squads) {
    if (sq.faction !== enemy || sq.aliveCount === 0) continue;
    const d = dist2D(x, z, sq.center.x, sq.center.z);
    if (d < bestD) {
      bestD = d;
      best = sq;
    }
  }
  return best ? { x: best.center.x, z: best.center.z } : null;
}

export function findNearbyEnemyDroneThreat(ctx: SimContext, faction: Faction, x: number, z: number, radius: number): Vec2 | null {
  const enemy = oppositeFaction(faction);
  let bestD = radius;
  let best: Vec2 | null = null;
  for (const d of ctx.drones) {
    if (!d.alive || d.detonated || d.faction !== enemy) continue;
    const dist = dist2D(x, z, d.x, d.z);
    if (dist < bestD) {
      bestD = dist;
      best = { x: d.x, z: d.z };
    }
  }
  return best;
}

export function checkDroneTarget3DDist(droneX: number, droneY: number, droneZ: number, x: number, y: number, z: number): number {
  return dist3D(droneX, droneY, droneZ, x, y, z);
}
