import {
  BUILDING_CRAM_DRONE_RANGE,
  FPV_BATTERY_SEC,
  FPV_BLAST_RADIUS,
  FPV_CRUISE_ALT,
  FPV_DAMAGE,
  FPV_LORRY_JAM_RADIUS,
  FPV_MAX_SPEED,
} from '../constants';
import type { DroneState, Faction, SoldierState, VehicleState } from '../types';
import { applyExplosion } from './ballistics';
import {
  type SimContext,
  clamp,
  dist2D,
  dist3D,
  isVehicleCombat,
  normalizeAngle,
  oppositeFaction,
} from './context';

export function launchFpvDrone(
  ctx: SimContext,
  faction: Faction,
  squadId: number,
  manual: boolean,
  targetX?: number,
  targetZ?: number
): DroneState | null {
  const squad = ctx.getSquadById(squadId);
  if (!squad || squad.faction !== faction) return null;

  let operator: SoldierState | undefined;
  for (const sid of squad.soldierIds) {
    const s = ctx.getSoldierById(sid);
    if (s && s.alive && !s.downed && s.role === 'FPV_OP' && s.fpvCharges > 0) {
      operator = s;
      break;
    }
  }
  if (!operator) {
    for (const sid of squad.soldierIds) {
      const s = ctx.getSoldierById(sid);
      if (s && s.alive && !s.downed && s.fpvCharges > 0) {
        operator = s;
        break;
      }
    }
  }
  if (!operator) return null;

  operator.fpvCharges -= 1;
  const startY = ctx.world.getHeightAt(operator.x, operator.z) + 3.2;
  const dirX = targetX !== undefined ? targetX - operator.x : faction === 'WEST' ? 1 : -1;
  const dirZ = targetZ !== undefined ? targetZ - operator.z : 0;
  const yaw = Math.atan2(dirX, dirZ);

  const drone: DroneState = {
    id: ctx.nextId(),
    faction,
    operatorSoldierId: operator.id,
    x: operator.x,
    y: startY,
    z: operator.z,
    vx: Math.sin(yaw) * 6,
    vy: 3.5,
    vz: Math.cos(yaw) * 6,
    yaw,
    pitch: 0.05,
    hp: 45,
    maxHp: 45,
    battery: FPV_BATTERY_SEC,
    maxBattery: FPV_BATTERY_SEC,
    signal: 100,
    jammed: false,
    playerControlled: manual,
    targetVehicleId: null,
    targetSoldierId: null,
    targetPos:
      targetX !== undefined && targetZ !== undefined
        ? { x: targetX, y: ctx.world.getHeightAt(targetX, targetZ) + 1.2, z: targetZ }
        : null,
    alive: true,
    detonated: false,
  };

  ctx.drones.push(drone);
  if (manual) {
    ctx.activeFpvDroneId = drone.id;
  }
  ctx.emitAudio('ORDER_ACK', operator.x, startY, operator.z, 0.7);
  ctx.emitRadio('FPV', faction);
  if (faction === ctx.config.playerFaction) {
    ctx.pushFeed('FPV-Drohne gestartet', 'FPV drone launched', 'INFO', operator.x, operator.z);
  } else {
    ctx.pushFeed('Warnung: Feindliche FPV-Drohne!', 'Warning: Enemy FPV drone inbound!', 'COMBAT', operator.x, operator.z);
  }
  return drone;
}

export function setFpvPilotInput(
  ctx: SimContext,
  droneId: number,
  throttle: number,
  yawInput: number,
  pitchInput: number,
  dive: boolean
): void {
  const drone = ctx.drones.find((d) => d.id === droneId && d.alive && !d.detonated);
  if (!drone) return;
  ctx.fpvInputs.set(droneId, {
    throttle: clamp(throttle, -1, 1),
    yawInput: clamp(yawInput, -1, 1),
    pitchInput: clamp(pitchInput, -1, 1),
    dive,
  });
}

function selectAutoHuntTarget(ctx: SimContext, drone: DroneState): { x: number; y: number; z: number } | null {
  const enemy = oppositeFaction(drone.faction);

  // If player gave an explicit waypoint target and we haven't reached close proximity yet, fly there first
  if (drone.targetPos && drone.targetVehicleId === null && drone.targetSoldierId === null) {
    if (dist2D(drone.x, drone.z, drone.targetPos.x, drone.targetPos.z) > 26) {
      return drone.targetPos;
    }
  }

  // Priority 1: enemy combat vehicles
  let bestV: VehicleState | null = null;
  let bestVScore = Infinity;
  for (const v of ctx.vehicles) {
    if (!v.alive || v.faction !== enemy) continue;
    const d = dist2D(drone.x, drone.z, v.x, v.z);
    const weight = isVehicleCombat(v.kind) ? 0.55 : v.kind === 'SUPPLY_LORRY' ? 0.8 : 0.9;
    const score = d * weight;
    if (score < bestVScore) {
      bestVScore = score;
      bestV = v;
    }
  }
  if (bestV) {
    drone.targetVehicleId = bestV.id;
    drone.targetSoldierId = null;
    return { x: bestV.x, y: bestV.y + 1.4, z: bestV.z };
  }

  // Priority 2: enemy MG / AT / FPV operators or infantry clusters
  let bestS: SoldierState | null = null;
  let bestSScore = Infinity;
  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed || s.faction !== enemy) continue;
    const d = dist2D(drone.x, drone.z, s.x, s.z);
    const priorityBoost = s.role === 'MG' || s.role === 'AT' || s.role === 'FPV_OP' ? 0.72 : 1.0;
    const score = d * priorityBoost;
    if (score < bestSScore) {
      bestSScore = score;
      bestS = s;
    }
  }
  if (bestS) {
    drone.targetSoldierId = bestS.id;
    drone.targetVehicleId = null;
    return { x: bestS.x, y: bestS.y + 0.9, z: bestS.z };
  }

  return drone.targetPos;
}

function detonateDrone(ctx: SimContext, drone: DroneState, interceptedByNet: boolean): void {
  if (!drone.alive || drone.detonated) return;
  drone.alive = false;
  drone.detonated = true;
  ctx.fpvInputs.delete(drone.id);
  if (ctx.activeFpvDroneId === drone.id) {
    ctx.activeFpvDroneId = null;
  }

  if (interceptedByNet) {
    ctx.addExplosion(drone.x, drone.y, drone.z, 3.8, 'NET_INTERCEPT', 0.65);
    ctx.emitAudio('NET_SNAP', drone.x, drone.y, drone.z, 1.05);
    return;
  }

  applyExplosion(
    ctx,
    drone.x,
    drone.z,
    FPV_BLAST_RADIUS,
    FPV_DAMAGE,
    'FPV',
    drone.faction,
    drone.operatorSoldierId,
    null,
    true, // TOP armor attack!
    0.58
  );
}

export function stepDrones(ctx: SimContext, dt: number): void {
  // Update HQ C-RAM cooldowns
  for (const b of ctx.buildings) {
    if (b.alive && b.kind === 'HQ') {
      b.cramCooldown = Math.max(0, b.cramCooldown - dt);
    }
  }

  for (const drone of ctx.drones) {
    if (!drone.alive || drone.detonated) continue;

    // Battery drain
    drone.battery -= dt;
    if (drone.battery <= 0) {
      drone.battery = 0;
      detonateDrone(ctx, drone, false);
      continue;
    }

    // Signal jamming inside FPV_LORRY_JAM_RADIUS (150m) of enemy SUPPLY_LORRY
    const enemy = oppositeFaction(drone.faction);
    let minLorryDist = Infinity;
    for (const v of ctx.vehicles) {
      if (!v.alive || v.faction !== enemy || v.kind !== 'SUPPLY_LORRY') continue;
      const d = dist2D(drone.x, drone.z, v.x, v.z);
      if (d < minLorryDist) minLorryDist = d;
    }

    if (minLorryDist <= FPV_LORRY_JAM_RADIUS) {
      const targetSignal = clamp(((minLorryDist - 40) / (FPV_LORRY_JAM_RADIUS - 40)) * 100, 0, 100);
      const dropRate = minLorryDist <= 55 ? 115 : 52;
      if (drone.signal > targetSignal) {
        drone.signal = Math.max(targetSignal, drone.signal - dropRate * dt);
      } else {
        drone.signal = Math.min(targetSignal, drone.signal + 18 * dt);
      }
    } else {
      drone.signal = Math.min(100, drone.signal + 30 * dt);
    }

    if (drone.signal <= 0) {
      drone.signal = 0;
      drone.jammed = true;
    }

    // Motion
    const groundY = ctx.world.getHeightAt(drone.x, drone.z);
    if (drone.jammed) {
      // Drifts uncontrollably and falls to the ground
      drone.yaw = normalizeAngle(drone.yaw + ctx.rng.range(-1.8, 1.8) * dt);
      drone.vx = drone.vx * 0.96 + Math.sin(drone.yaw) * 3.5 * dt;
      drone.vz = drone.vz * 0.96 + Math.cos(drone.yaw) * 3.5 * dt;
      drone.vy = Math.max(-10, drone.vy - 6.8 * dt);
      drone.pitch = -0.55;
    } else if (drone.playerControlled) {
      const inp = ctx.fpvInputs.get(drone.id);
      const throttle = inp?.throttle ?? 0.65;
      const yawIn = inp?.yawInput ?? 0;
      const pitchIn = inp?.pitchInput ?? 0;
      const dive = inp?.dive ?? false;

      drone.yaw = normalizeAngle(drone.yaw - yawIn * 2.4 * dt);
      const targetPitch = dive ? -0.95 : clamp(pitchIn * 0.72, -0.78, 0.55);
      drone.pitch += (targetPitch - drone.pitch) * Math.min(1, dt * 8);

      const speed = dive ? FPV_MAX_SPEED * 1.18 : clamp(throttle, 0.15, 1.0) * FPV_MAX_SPEED;
      const cosP = Math.cos(drone.pitch);
      drone.vx = Math.sin(drone.yaw) * cosP * speed;
      drone.vz = Math.cos(drone.yaw) * cosP * speed;
      drone.vy = Math.sin(drone.pitch) * speed;
    } else {
      const tgt = selectAutoHuntTarget(ctx, drone);
      if (tgt) {
        const dx = tgt.x - drone.x;
        const dz = tgt.z - drone.z;
        const horiz = Math.hypot(dx, dz) || 0.001;
        drone.yaw = Math.atan2(dx, dz);

        const desiredAlt =
          horiz > 28
            ? Math.max(groundY + FPV_CRUISE_ALT, tgt.y + 8)
            : tgt.y;
        const dy = desiredAlt - drone.y;
        const total = Math.hypot(dx, dy, dz) || 0.001;
        const speed = horiz < 24 ? FPV_MAX_SPEED * 1.05 : FPV_MAX_SPEED * 0.92;
        drone.vx = (dx / total) * speed;
        drone.vy = (dy / total) * speed;
        drone.vz = (dz / total) * speed;
        drone.pitch = Math.atan2(dy, horiz);
      } else {
        // Gentle loiter circle
        drone.yaw = normalizeAngle(drone.yaw + 0.9 * dt);
        drone.vx = Math.sin(drone.yaw) * 11;
        drone.vz = Math.cos(drone.yaw) * 11;
        drone.vy = clamp(groundY + FPV_CRUISE_ALT - drone.y, -4, 4);
        drone.pitch = 0;
      }
    }

    drone.x = clamp(drone.x + drone.vx * dt, 4, ctx.world.mapSize - 4);
    drone.y = drone.y + drone.vy * dt;
    drone.z = clamp(drone.z + drone.vz * dt, 4, ctx.world.mapSize - 4);

    // Check HQ automated C-RAM BEFORE detonation
    for (const hq of ctx.buildings) {
      if (!hq.alive || !hq.complete || hq.kind !== 'HQ' || hq.faction !== enemy) continue;
      if (hq.cramCooldown > 0) continue;
      const d = dist2D(hq.x, hq.z, drone.x, drone.z);
      if (d <= BUILDING_CRAM_DRONE_RANGE) {
        hq.cramCooldown = 0.65;
        ctx.addProjectile(hq.x, hq.y + 5.0, hq.z, drone.x, drone.y, drone.z, 'CRAM', hq.faction, 0.22);
        ctx.emitAudio('CRAM', hq.x, hq.y + 5.0, hq.z, 1.0);
        if (ctx.rng.next() < 0.55) {
          drone.hp -= 30;
          if (drone.hp <= 0) {
            drone.alive = false;
            drone.detonated = true;
            if (ctx.activeFpvDroneId === drone.id) ctx.activeFpvDroneId = null;
            ctx.addExplosion(drone.x, drone.y, drone.z, 3.2, 'NET_INTERCEPT', 0.45);
            break;
          }
        }
      }
    }
    if (!drone.alive) continue;

    // Anti-FPV Net intercept check BEFORE target detonation!
    const netCheck = ctx.world.checkAntiFpvNetIntercept(drone.x, drone.y, drone.z);
    if (netCheck.intercepted) {
      detonateDrone(ctx, drone, true);
      continue;
    }

    // Impact with ground
    const newGroundY = ctx.world.getHeightAt(drone.x, drone.z);
    if (drone.y <= newGroundY + 0.35) {
      drone.y = newGroundY + 0.35;
      detonateDrone(ctx, drone, false);
      continue;
    }

    // Proximity hit against enemy vehicles or soldiers
    let hit = false;
    for (const v of ctx.vehicles) {
      if (!v.alive || v.faction !== enemy) continue;
      if (dist3D(drone.x, drone.y, drone.z, v.x, v.y + 1.2, v.z) <= 2.9) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const s of ctx.soldiers) {
        if (!s.alive || s.downed || s.faction !== enemy) continue;
        if (dist3D(drone.x, drone.y, drone.z, s.x, s.y + 0.9, s.z) <= 2.1) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      detonateDrone(ctx, drone, false);
    }
  }
}
