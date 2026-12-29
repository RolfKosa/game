import {
  MEDIC_REACH,
  MEDIC_TENT_HEAL_RADIUS,
  REVIVE_TIME_ALLY,
  REVIVE_TIME_MEDIC,
  ROPE_PULL_RANGE,
  ROPE_REEL_SPEED,
} from '../constants';
import type { BuildingState, Faction, SoldierState, Vec2 } from '../types';
import { downOrKillSoldier } from '../combat/ballistics';
import {
  awardSoldierXp,
  clamp,
  dist2D,
  normalizeAngle,
  stepAngleToward,
  type SimContext,
} from '../combat/context';

// Per-rescuer stabilizing timer stored outside SoldierState for zero contract drift
const stabilizeTimers = new WeakMap<SoldierState, number>();

function getNearestMedicTent(ctx: SimContext, faction: Faction, x: number, z: number): BuildingState | null {
  const tents = ctx.getFactionBuildings(faction, 'MEDIC_TENT', true);
  let best: BuildingState | null = null;
  let bestD = Infinity;
  for (const t of tents) {
    const d = dist2D(x, z, t.x, t.z);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return best;
}

function getSafeCoverFallback(ctx: SimContext, faction: Faction, x: number, z: number): Vec2 {
  const hq = ctx.getFactionBuildings(faction, 'HQ', true)[0];
  if (hq) return { x: hq.x, z: hq.z };
  const depot = ctx.world.getDepots()[faction];
  return { x: (x + depot.x) * 0.5, z: (z + depot.z) * 0.5 };
}

function isInSafeCover(soldier: SoldierState): boolean {
  return soldier.inTrenchId !== null || soldier.inBuildingId !== null || soldier.coverSlotId !== null;
}

function resetRescuer(rescuer: SoldierState): void {
  rescuer.rescueState = 'NONE';
  rescuer.rescueTargetId = null;
  rescuer.rescuePartnerId = null;
  rescuer.ropeAnchor = null;
  rescuer.turnVel = 0;
  stabilizeTimers.delete(rescuer);
}

function completeRevive(ctx: SimContext, casualty: SoldierState, rescuer: SoldierState): void {
  casualty.downed = false;
  casualty.hp = Math.max(55, Math.round(casualty.maxHp * 0.65));
  casualty.bleedTimer = 0;
  casualty.suppression = Math.max(0, casualty.suppression - 40);
  casualty.morale = Math.min(100, casualty.morale + 25);
  casualty.posture = 'CROUCH';
  casualty.beingRescuedById = null;
  casualty.vx = 0;
  casualty.vz = 0;
  casualty.speed = 0;
  casualty.turnVel = 0;
  casualty.y = ctx.world.getHeightAt(casualty.x, casualty.z);

  rescuer.rescues += 1;
  awardSoldierXp(rescuer, 1.4);
  ctx.economy[rescuer.faction].rescues += 1;
  ctx.updateRosterEntry(casualty, 'RESCUED');
  ctx.emitAudio('MEDIC', casualty.x, casualty.y, casualty.z, 0.72);
  if (rescuer.faction === ctx.config.playerFaction) {
    ctx.pushFeed('Sanitäter: Kamerad geborgen!', 'Medic: Casualty rescued!', 'INFO', casualty.x, casualty.z);
  }
}

function moveSoldierDirect(
  ctx: SimContext,
  soldier: SoldierState,
  tx: number,
  tz: number,
  maxSpeed: number,
  dt: number
): number {
  const dx = tx - soldier.x;
  const dz = tz - soldier.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.05) {
    soldier.vx = 0;
    soldier.vz = 0;
    soldier.speed = 0;
    soldier.turnVel = 0;
    soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);
    return 0;
  }

  const desiredSpeed = d < 1.2 ? Math.max(0.75, maxSpeed * (d / 1.2)) : maxSpeed;
  const desVx = (dx / d) * desiredSpeed;
  const desVz = (dz / d) * desiredSpeed;
  const curSpeed = Math.hypot(soldier.vx, soldier.vz);
  const dvx = desVx - soldier.vx;
  const dvz = desVz - soldier.vz;
  const dv = Math.hypot(dvx, dvz);
  const accelRate = desiredSpeed < curSpeed ? 18.0 : 14.0;
  const maxDelta = accelRate * dt;

  if (dv <= maxDelta) {
    soldier.vx = desVx;
    soldier.vz = desVz;
  } else {
    soldier.vx += (dvx / dv) * maxDelta;
    soldier.vz += (dvz / dv) * maxDelta;
  }
  soldier.speed = Math.hypot(soldier.vx, soldier.vz);

  const step = Math.min(d, soldier.speed * dt);
  const moveDirX = soldier.speed > 0.05 ? soldier.vx / soldier.speed : dx / d;
  const moveDirZ = soldier.speed > 0.05 ? soldier.vz / soldier.speed : dz / d;
  soldier.x = clamp(soldier.x + moveDirX * step, 3, ctx.world.mapSize - 3);
  soldier.z = clamp(soldier.z + moveDirZ * step, 3, ctx.world.mapSize - 3);
  soldier.y = ctx.world.getHeightAt(soldier.x, soldier.z);

  const prevFacing = soldier.facing;
  const desiredHeading = Math.atan2(dx, dz);
  soldier.facing = stepAngleToward(soldier.facing, desiredHeading, 10.0 * dt);
  soldier.turnVel = normalizeAngle(soldier.facing - prevFacing) / Math.max(dt, 1e-4);
  soldier.inTrenchId = ctx.world.getTrenchAt(soldier.x, soldier.z)?.id ?? null;
  return Math.hypot(tx - soldier.x, tz - soldier.z);
}

export function stepMedicRescue(ctx: SimContext, dt: number): void {
  // 1) Watchdog & bleedout timers (guarantees zero deadlock!)
  for (const s of ctx.soldiers) {
    if (!s.alive) {
      if (s.rescueState !== 'NONE') resetRescuer(s);
      continue;
    }

    if (s.downed) {
      s.bleedTimer -= dt;
      if (s.bleedTimer <= 0) {
        downOrKillSoldier(ctx, s, null, null, null, true);
        continue;
      }

      // Verify claimed rescuer is still alive & pointing to this casualty
      if (s.beingRescuedById !== null) {
        const r = ctx.getSoldierById(s.beingRescuedById);
        if (!r || !r.alive || r.downed || r.rescueTargetId !== s.id || r.rescueState === 'NONE') {
          s.beingRescuedById = null;
          s.posture = 'DOWNED';
        }
      }
      continue;
    }

    // Active rescuer validation
    if (s.rescueState !== 'NONE') {
      const target = s.rescueTargetId !== null ? ctx.getSoldierById(s.rescueTargetId) : undefined;
      if (!target || !target.alive || !target.downed) {
        resetRescuer(s);
        continue;
      }

      // Partner death/incapacitation triggers immediate SOLO_DRAG transition!
      if (s.rescuePartnerId !== null) {
        const partner = ctx.getSoldierById(s.rescuePartnerId);
        if (!partner || !partner.alive || partner.downed || partner.rescueTargetId !== target.id) {
          s.rescuePartnerId = null;
          if (s.rescueState === 'STRETCHER_2MAN') {
            s.rescueState = 'SOLO_DRAG';
            target.beingRescuedById = s.id;
            target.posture = 'DRAGGED';
            s.posture = 'CROUCH';
          }
        }
      }
    }
  }

  // 2) Medic Tent auto-heal aura for standing, crouching, prone, or carried allies
  for (const b of ctx.buildings) {
    if (!b.alive || !b.complete || b.kind !== 'MEDIC_TENT') continue;
    b.healTimer -= dt;
    if (b.healTimer > 0) continue;
    b.healTimer = 0.5;
    for (const s of ctx.soldiers) {
      if (!s.alive || s.faction !== b.faction) continue;
      if (dist2D(s.x, s.z, b.x, b.z) > MEDIC_TENT_HEAL_RADIUS) continue;
      if (s.downed) {
        const r = s.beingRescuedById !== null ? ctx.getSoldierById(s.beingRescuedById) : undefined;
        s.downed = false;
        s.hp = Math.max(70, Math.round(s.maxHp * 0.75));
        s.bleedTimer = 0;
        s.posture = 'CROUCH';
        s.beingRescuedById = null;
        if (r && r.rescueTargetId === s.id) {
          r.rescues += 1;
          awardSoldierXp(r, 1.4);
          ctx.economy[r.faction].rescues += 1;
          if (r.rescuePartnerId !== null) {
            const p = ctx.getSoldierById(r.rescuePartnerId);
            if (p) resetRescuer(p);
          }
          resetRescuer(r);
        }
        ctx.updateRosterEntry(s, 'RESCUED');
        ctx.emitAudio('MEDIC', b.x, b.y, b.z, 0.75);
      } else if (s.hp < s.maxHp) {
        s.hp = Math.min(s.maxHp, s.hp + 10);
        s.suppression = Math.max(0, s.suppression - 12);
      }
    }
  }

  // 3) Advance active rescues
  const processedPartners = new Set<number>();
  for (const r of ctx.soldiers) {
    if (!r.alive || r.downed || r.rescueState === 'NONE' || processedPartners.has(r.id)) continue;
    const cas = r.rescueTargetId !== null ? ctx.getSoldierById(r.rescueTargetId) : undefined;
    if (!cas || !cas.alive || !cas.downed) {
      resetRescuer(r);
      continue;
    }

    const isMedic = r.role === 'MEDIC' || r.role === 'STRETCHER';
    const partner = r.rescuePartnerId !== null ? ctx.getSoldierById(r.rescuePartnerId) : undefined;

    if (r.rescueState === 'ROPE_PULL') {
      const anchor = r.ropeAnchor ?? { x: r.x, y: r.y + 0.6, z: r.z };
      r.ropeAnchor = anchor;
      r.posture = r.inTrenchId !== null ? 'CROUCH' : 'PRONE';
      r.vx = 0;
      r.vz = 0;
      r.speed = 0;
      r.turnVel = 0;
      r.y = ctx.world.getHeightAt(r.x, r.z);
      cas.posture = 'DRAGGED';
      cas.beingRescuedById = r.id;

      const dx = anchor.x - cas.x;
      const dz = anchor.z - cas.z;
      const d = Math.hypot(dx, dz);
      if (d <= 1.9) {
        // Pulled safely into cover! Stabilize right here.
        r.ropeAnchor = null;
        r.rescueState = 'STABILIZING';
        cas.vx = 0;
        cas.vz = 0;
        cas.speed = 0;
        stabilizeTimers.set(r, isMedic ? REVIVE_TIME_MEDIC * 0.75 : REVIVE_TIME_ALLY * 0.7);
      } else {
        const step = Math.min(d, ROPE_REEL_SPEED * dt);
        cas.x += (dx / d) * step;
        cas.z += (dz / d) * step;
        cas.y = ctx.world.getHeightAt(cas.x, cas.z);
        cas.vx = (dx / d) * (step / Math.max(dt, 1e-4));
        cas.vz = (dz / d) * (step / Math.max(dt, 1e-4));
        cas.speed = Math.hypot(cas.vx, cas.vz);
        cas.inTrenchId = ctx.world.getTrenchAt(cas.x, cas.z)?.id ?? null;
      }
      continue;
    }

    if (r.rescueState === 'MOVING_TO_CASUALTY') {
      r.posture = 'STAND';
      const rem = moveSoldierDirect(ctx, r, cas.x, cas.z, isMedic ? 4.9 : 4.2, dt);
      if (partner && partner.alive && !partner.downed) {
        processedPartners.add(partner.id);
        partner.posture = 'STAND';
        moveSoldierDirect(ctx, partner, cas.x + 1.1, cas.z + 0.6, 4.9, dt);
      }
      if (rem <= 1.8) {
        r.rescueState = 'STABILIZING';
        r.vx = 0;
        r.vz = 0;
        r.speed = 0;
        r.turnVel = 0;
        const dur = partner && partner.alive && !partner.downed
          ? REVIVE_TIME_MEDIC * 0.55
          : isMedic
            ? REVIVE_TIME_MEDIC
            : REVIVE_TIME_ALLY;
        stabilizeTimers.set(r, dur);
        if (partner && partner.alive && !partner.downed) {
          partner.rescueState = 'STABILIZING';
          partner.vx = 0;
          partner.vz = 0;
          partner.speed = 0;
          partner.turnVel = 0;
        }
      }
      continue;
    }

    if (r.rescueState === 'STABILIZING') {
      r.posture = 'CROUCH';
      r.vx = 0;
      r.vz = 0;
      r.speed = 0;
      r.turnVel = 0;
      r.y = ctx.world.getHeightAt(r.x, r.z);
      const tLeft = (stabilizeTimers.get(r) ?? (isMedic ? REVIVE_TIME_MEDIC : REVIVE_TIME_ALLY)) - dt;
      stabilizeTimers.set(r, tLeft);
      if (partner && partner.alive && !partner.downed) {
        processedPartners.add(partner.id);
        partner.posture = 'CROUCH';
        partner.vx = 0;
        partner.vz = 0;
        partner.speed = 0;
        partner.turnVel = 0;
        partner.y = ctx.world.getHeightAt(partner.x, partner.z);
      }
      if (tLeft <= 0) {
        const tent = getNearestMedicTent(ctx, r.faction, r.x, r.z);
        if (partner && partner.alive && !partner.downed && tent && dist2D(r.x, r.z, tent.x, tent.z) > MEDIC_TENT_HEAL_RADIUS) {
          // 2-man stretcher carry back to Medic Tent!
          r.rescueState = 'STRETCHER_2MAN';
          partner.rescueState = 'STRETCHER_2MAN';
          cas.posture = 'CARRIED';
          cas.beingRescuedById = r.id;
        } else if (isMedic && !partner && tent && dist2D(r.x, r.z, tent.x, tent.z) > MEDIC_TENT_HEAL_RADIUS && dist2D(r.x, r.z, tent.x, tent.z) <= 45) {
          // Solo medic drags to nearby tent
          r.rescueState = 'SOLO_DRAG';
          cas.posture = 'DRAGGED';
          cas.beingRescuedById = r.id;
        } else {
          // Revive directly on-site (no tent or already safe in cover)
          completeRevive(ctx, cas, r);
          if (partner && partner.alive && !partner.downed) resetRescuer(partner);
          resetRescuer(r);
        }
      }
      continue;
    }

    if (r.rescueState === 'STRETCHER_2MAN') {
      if (!partner || !partner.alive || partner.downed) {
        // Immediate fallback!
        r.rescuePartnerId = null;
        r.rescueState = 'SOLO_DRAG';
        cas.posture = 'DRAGGED';
        cas.beingRescuedById = r.id;
        continue;
      }
      processedPartners.add(partner.id);
      const tent = getNearestMedicTent(ctx, r.faction, r.x, r.z);
      const goal = tent ? { x: tent.x, z: tent.z } : getSafeCoverFallback(ctx, r.faction, r.x, r.z);
      r.posture = 'STAND';
      partner.posture = 'STAND';
      const rem = moveSoldierDirect(ctx, r, goal.x, goal.z, 3.25, dt);

      // Partner walks slightly behind carrying rear stretcher handles
      const backX = clamp(r.x - Math.sin(r.facing) * 2.1, 3, ctx.world.mapSize - 3);
      const backZ = clamp(r.z - Math.cos(r.facing) * 2.1, 3, ctx.world.mapSize - 3);
      partner.x = backX;
      partner.z = backZ;
      partner.y = ctx.world.getHeightAt(backX, backZ);
      partner.facing = r.facing;
      partner.vx = r.vx;
      partner.vz = r.vz;
      partner.speed = r.speed;
      partner.turnVel = r.turnVel;

      // Casualty rests suspended on the stretcher between both bearers
      cas.x = (r.x + partner.x) * 0.5;
      cas.z = (r.z + partner.z) * 0.5;
      cas.y = ctx.world.getHeightAt(cas.x, cas.z) + 0.35;
      cas.posture = 'CARRIED';
      cas.facing = r.facing;
      cas.vx = 0;
      cas.vz = 0;
      cas.speed = 0;
      cas.turnVel = 0;

      if (!tent || rem <= MEDIC_TENT_HEAL_RADIUS * 0.72) {
        completeRevive(ctx, cas, r);
        if (tent) cas.hp = cas.maxHp;
        resetRescuer(partner);
        resetRescuer(r);
      }
      continue;
    }

    if (r.rescueState === 'SOLO_DRAG') {
      const tent = getNearestMedicTent(ctx, r.faction, r.x, r.z);
      const goal = tent ? { x: tent.x, z: tent.z } : getSafeCoverFallback(ctx, r.faction, r.x, r.z);
      r.posture = r.suppression > 30 ? 'PRONE' : 'CROUCH';
      const rem = moveSoldierDirect(ctx, r, goal.x, goal.z, 2.05, dt);

      // Casualty dragged directly behind surviving rescuer
      cas.x = clamp(r.x - Math.sin(r.facing) * 1.1, 3, ctx.world.mapSize - 3);
      cas.z = clamp(r.z - Math.cos(r.facing) * 1.1, 3, ctx.world.mapSize - 3);
      cas.y = ctx.world.getHeightAt(cas.x, cas.z);
      cas.posture = 'DRAGGED';
      cas.facing = r.facing;
      cas.vx = 0;
      cas.vz = 0;
      cas.speed = 0;
      cas.turnVel = 0;

      if (!tent || rem <= MEDIC_TENT_HEAL_RADIUS * 0.75) {
        completeRevive(ctx, cas, r);
        if (tent) cas.hp = cas.maxHp;
        resetRescuer(r);
      }
    }
  }

  // 4) Assign new rescues to unassigned downed soldiers
  for (const cas of ctx.soldiers) {
    if (!cas.alive || !cas.downed || cas.beingRescuedById !== null) continue;

    // Priority A: ROPE_PULL if casualty is under fire AND an ally/medic is in full cover/trench within ROPE_PULL_RANGE
    const underFire = cas.inContact || cas.suppression >= 40;
    if (underFire) {
      let bestRopeRescuer: SoldierState | null = null;
      let bestD = ROPE_PULL_RANGE;
      for (const a of ctx.soldiers) {
        if (!a.alive || a.downed || a.faction !== cas.faction || a.id === cas.id) continue;
        if (a.rescueState !== 'NONE') continue;
        if (!isInSafeCover(a)) continue;
        const d = dist2D(a.x, a.z, cas.x, cas.z);
        if (d <= bestD) {
          bestD = d;
          bestRopeRescuer = a;
        }
      }
      if (bestRopeRescuer) {
        bestRopeRescuer.rescueState = 'ROPE_PULL';
        bestRopeRescuer.rescueTargetId = cas.id;
        bestRopeRescuer.ropeAnchor = { x: bestRopeRescuer.x, y: bestRopeRescuer.y + 0.6, z: bestRopeRescuer.z };
        cas.beingRescuedById = bestRopeRescuer.id;
        cas.posture = 'DRAGGED';
        ctx.emitRadio('MEDIC', cas.faction);
        continue;
      }
    }

    // Priority B: Idle MEDEVAC_TEAM pair -> STRETCHER_2MAN
    let assigned = false;
    for (const sq of ctx.squads) {
      if (sq.faction !== cas.faction || sq.kind !== 'MEDEVAC_TEAM') continue;
      const available = sq.soldierIds
        .map((id) => ctx.getSoldierById(id))
        .filter((s): s is SoldierState => !!s && s.alive && !s.downed && s.rescueState === 'NONE');
      if (available.length >= 2) {
        const [a, b] = available;
        if (dist2D(a.x, a.z, cas.x, cas.z) <= MEDIC_REACH * 2.2) {
          a.rescueState = 'MOVING_TO_CASUALTY';
          b.rescueState = 'MOVING_TO_CASUALTY';
          a.rescueTargetId = cas.id;
          b.rescueTargetId = cas.id;
          a.rescuePartnerId = b.id;
          b.rescuePartnerId = a.id;
          cas.beingRescuedById = a.id;
          ctx.emitRadio('MEDIC', cas.faction);
          assigned = true;
          break;
        }
      } else if (available.length === 1) {
        const a = available[0];
        if (dist2D(a.x, a.z, cas.x, cas.z) <= MEDIC_REACH * 1.6) {
          a.rescueState = 'MOVING_TO_CASUALTY';
          a.rescueTargetId = cas.id;
          a.rescuePartnerId = null;
          cas.beingRescuedById = a.id;
          ctx.emitRadio('MEDIC', cas.faction);
          assigned = true;
          break;
        }
      }
    }
    if (assigned) continue;

    // Priority C: Close idle squadmate fallback when not pinned down
    let bestAlly: SoldierState | null = null;
    let bestAllyD = 22;
    for (const a of ctx.soldiers) {
      if (!a.alive || a.downed || a.faction !== cas.faction || a.id === cas.id) continue;
      if (a.rescueState !== 'NONE' || a.suppression > 60) continue;
      const d = dist2D(a.x, a.z, cas.x, cas.z);
      if (d < bestAllyD) {
        bestAllyD = d;
        bestAlly = a;
      }
    }
    if (bestAlly) {
      bestAlly.rescueState = 'MOVING_TO_CASUALTY';
      bestAlly.rescueTargetId = cas.id;
      bestAlly.rescuePartnerId = null;
      cas.beingRescuedById = bestAlly.id;
      ctx.emitRadio('MEDIC', cas.faction);
    }
  }
}
