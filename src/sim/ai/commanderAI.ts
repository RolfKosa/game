import { BUILDING_SPECS, UNIT_SPECS } from '../constants';
import type { BuildingKind, Difficulty, Faction, UnitKind, Vec2, VehicleUnitKind } from '../types';
import { launchFpvDrone } from '../combat/drones';
import { dist2D, isVehicleCombat, oppositeFaction, type SimContext } from '../combat/context';

const aiLastFpvLaunch = new WeakMap<SimContext, number>();

interface AiDifficultyTuning {
  thinkInterval: number;
  pushGraceSec: number;
  trenchGraceSec: number;
  allowMbt: boolean;
  allowFpv: boolean;
  fpvMinTimeSec: number;
  fpvCooldownOverride: number | null;
  maxCombatSquads: number;
  maxCombatVehSpearhead: number;
  maxCombatVehEchelon: number;
}

function getAiTuning(diff: Difficulty): AiDifficultyTuning {
  switch (diff) {
    case 'BEGINNER':
      return {
        thinkInterval: 11.5,
        pushGraceSec: 75,
        trenchGraceSec: 75,
        allowMbt: false,
        allowFpv: false,
        fpvMinTimeSec: Infinity,
        fpvCooldownOverride: null,
        maxCombatSquads: 4,
        maxCombatVehSpearhead: 1,
        maxCombatVehEchelon: 1,
      };
    case 'EASY':
      return {
        thinkInterval: 7.5,
        pushGraceSec: 35,
        trenchGraceSec: 0,
        allowMbt: true,
        allowFpv: true,
        fpvMinTimeSec: 60,
        fpvCooldownOverride: 45,
        maxCombatSquads: 5,
        maxCombatVehSpearhead: 3,
        maxCombatVehEchelon: 2,
      };
    case 'NORMAL':
      return {
        thinkInterval: 5.2,
        pushGraceSec: 20,
        trenchGraceSec: 0,
        allowMbt: true,
        allowFpv: true,
        fpvMinTimeSec: 40,
        fpvCooldownOverride: null,
        maxCombatSquads: 8,
        maxCombatVehSpearhead: 4,
        maxCombatVehEchelon: 3,
      };
    case 'HARD':
      return {
        thinkInterval: 3.8,
        pushGraceSec: 0,
        trenchGraceSec: 0,
        allowMbt: true,
        allowFpv: true,
        fpvMinTimeSec: 18,
        fpvCooldownOverride: null,
        maxCombatSquads: 8,
        maxCombatVehSpearhead: 4,
        maxCombatVehEchelon: 3,
      };
    case 'BRUTAL':
      return {
        thinkInterval: 2.8,
        pushGraceSec: 0,
        trenchGraceSec: 0,
        allowMbt: true,
        allowFpv: true,
        fpvMinTimeSec: 10,
        fpvCooldownOverride: null,
        maxCombatSquads: 8,
        maxCombatVehSpearhead: 4,
        maxCombatVehEchelon: 3,
      };
  }
}

function isCombatSquadKind(kind: UnitKind): boolean {
  return !UNIT_SPECS[kind].isVehicle && kind !== 'MEDEVAC_TEAM' && kind !== 'ENGINEER_TEAM';
}

function refreshFogOfWarMemory(ctx: SimContext, faction: Faction): void {
  const mem = ctx.aiMemory[faction];
  const enemy = oppositeFaction(faction);

  // Expire memory older than 12s
  for (const [key, rec] of mem.entries()) {
    if (ctx.timeSec - rec.lastSeenSec > 12) mem.delete(key);
  }

  const observers: { x: number; z: number; range: number }[] = [];
  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed || s.faction !== faction) continue;
    const sq = ctx.getSquadById(s.squadId);
    observers.push({ x: s.x, z: s.z, range: UNIT_SPECS[sq?.kind ?? 'RIFLE_SQUAD'].sightRange });
  }
  for (const v of ctx.vehicles) {
    if (!v.alive || v.faction !== faction) continue;
    observers.push({ x: v.x, z: v.z, range: UNIT_SPECS[v.kind].sightRange });
  }
  for (const b of ctx.buildings) {
    if (!b.alive || !b.complete || b.faction !== faction) continue;
    observers.push({ x: b.x, z: b.z, range: 95 });
  }

  const canSee = (tx: number, tz: number): boolean => {
    for (const o of observers) {
      if (dist2D(o.x, o.z, tx, tz) <= o.range) return true;
    }
    return false;
  };

  for (const s of ctx.soldiers) {
    if (!s.alive || s.downed || s.faction !== enemy) continue;
    if (canSee(s.x, s.z)) {
      mem.set(`S:${s.id}`, { x: s.x, y: s.y, z: s.z, kind: 'SOLDIER', entityId: s.id, lastSeenSec: ctx.timeSec });
    }
  }
  for (const v of ctx.vehicles) {
    if (!v.alive || v.faction !== enemy) continue;
    if (canSee(v.x, v.z)) {
      mem.set(`V:${v.id}`, { x: v.x, y: v.y, z: v.z, kind: 'VEHICLE', entityId: v.id, lastSeenSec: ctx.timeSec });
    }
  }
  for (const b of ctx.buildings) {
    if (!b.alive || b.faction !== enemy) continue;
    if (canSee(b.x, b.z)) {
      mem.set(`B:${b.id}`, { x: b.x, y: b.y, z: b.z, kind: 'BUILDING', entityId: b.id, lastSeenSec: ctx.timeSec });
    }
  }
}

function tryQueueUnit(ctx: SimContext, faction: Faction, unitKind: UnitKind): boolean {
  const spec = UNIT_SPECS[unitKind];
  const eco = ctx.economy[faction];
  if (spec.requiresResearch && !eco.hasResearch) return false;
  if (spec.factionOnly && spec.factionOnly !== faction) return false;
  if (eco.supply < spec.supplyCost || eco.manpower < spec.manpowerCost || eco.armyUsed + spec.armyCost > eco.armyCap) {
    return false;
  }
  const producers = ctx.getFactionBuildings(faction, spec.requiresBuilding, true);
  if (producers.length === 0) return false;
  const producer = producers.find((p) => p.productionQueue.length < 2);
  if (!producer) return false;

  eco.supply -= spec.supplyCost;
  eco.manpower -= spec.manpowerCost;
  producer.productionQueue.push({
    id: ctx.nextId(),
    unitKind,
    progress: 0,
    duration: spec.trainTimeSec,
    cost: spec.supplyCost,
  });
  return true;
}

function tryConstructBuilding(ctx: SimContext, faction: Faction, kind: BuildingKind, offsetX: number, offsetZ: number): boolean {
  const eco = ctx.economy[faction];
  const spec = BUILDING_SPECS[kind];
  if (eco.supply < spec.cost) return false;
  const anchor = ctx.getFactionBuildings(faction, 'HQ', true)[0];
  if (!anchor) return false;
  const pos = ctx.findSafeSpawnPos(anchor.x + offsetX, anchor.z + offsetZ, true);
  eco.supply -= spec.cost;
  ctx.buildings.push({
    id: ctx.nextId(),
    faction,
    kind,
    x: pos.x,
    y: ctx.world.getHeightAt(pos.x, pos.z),
    z: pos.z,
    radius: spec.radius,
    hp: spec.hp,
    maxHp: spec.hp,
    progress: 0.15,
    complete: false,
    alive: true,
    connectedToDepot: true,
    ammoCrates: kind === 'FOB' ? 4 : 0,
    maxAmmoCrates: kind === 'FOB' ? 10 : 0,
    productionQueue: [],
    cramCooldown: 0,
    healTimer: 0,
  });
  ctx.logCommander(
    faction,
    `Bauauftrag gestartet: ${kind}.`,
    `Construction started: ${kind}.`
  );
  return true;
}

export function stepCommanderAI(ctx: SimContext): void {
  // Tutorial uses passive training targets only (zero flag rushing, production, or FPV launches).
  if (ctx.config.mode === 'TUTORIAL' || ctx.config.mode !== 'SKIRMISH' || ctx.winner !== null) return;
  if (ctx.timeSec < ctx.aiNextThinkSec) return;

  const aiFaction = oppositeFaction(ctx.config.playerFaction);
  const diff = ctx.config.difficulty;
  const tuning = getAiTuning(diff);
  ctx.aiNextThinkSec = ctx.timeSec + tuning.thinkInterval;

  refreshFogOfWarMemory(ctx, aiFaction);
  const knownEnemies = Array.from(ctx.aiMemory[aiFaction].values());
  const personality = ctx.config.personality;
  const eco = ctx.economy[aiFaction];

  // 1) Rebuild critical structures if missing
  if (ctx.getFactionBuildings(aiFaction, 'BARRACKS', false).length === 0) {
    tryConstructBuilding(ctx, aiFaction, 'BARRACKS', aiFaction === 'EAST' ? -18 : 18, -14);
  } else if (ctx.getFactionBuildings(aiFaction, 'RESEARCH', false).length === 0 && eco.supply >= 260) {
    tryConstructBuilding(ctx, aiFaction, 'RESEARCH', aiFaction === 'EAST' ? -12 : 12, 18);
  } else if (ctx.getFactionBuildings(aiFaction, 'FACTORY', false).length === 0 && eco.supply >= 340) {
    tryConstructBuilding(ctx, aiFaction, 'FACTORY', aiFaction === 'EAST' ? -24 : 24, 14);
  } else if (ctx.getFactionBuildings(aiFaction, 'MEDIC_TENT', false).length === 0 && eco.supply >= 165) {
    tryConstructBuilding(ctx, aiFaction, 'MEDIC_TENT', aiFaction === 'EAST' ? -8 : 8, -20);
  } else if (ctx.getFactionBuildings(aiFaction, 'FOB', false).length === 0 && eco.supply >= 320 && ctx.timeSec > 75) {
    const midFlag = ctx.flags.find((f) => f.owner === aiFaction) ?? ctx.flags[1];
    if (midFlag) {
      const fx = midFlag.x + (aiFaction === 'EAST' ? 36 : -36);
      const pos = ctx.findSafeSpawnPos(fx, midFlag.z, true);
      if (eco.supply >= BUILDING_SPECS.FOB.cost) {
        eco.supply -= BUILDING_SPECS.FOB.cost;
        ctx.buildings.push({
          id: ctx.nextId(),
          faction: aiFaction,
          kind: 'FOB',
          x: pos.x,
          y: ctx.world.getHeightAt(pos.x, pos.z),
          z: pos.z,
          radius: BUILDING_SPECS.FOB.radius,
          hp: BUILDING_SPECS.FOB.hp,
          maxHp: BUILDING_SPECS.FOB.hp,
          progress: 0.1,
          complete: false,
          alive: true,
          connectedToDepot: true,
          ammoCrates: 4,
          maxAmmoCrates: 10,
          productionQueue: [],
          cramCooldown: 0,
          healTimer: 0,
        });
        ctx.logCommander(
          aiFaction,
          'Vorwärtsbasis (FOB) nahe Frontlinie im Bau.',
          'Forward Operating Base (FOB) under construction near frontline.'
        );
      }
    }
  }

  // 2) Dig defensive trench line near held flag if few trenches exist (respects BEGINNER grace)
  const aiTrenches = ctx.world.getTrenches().filter((t) => t.faction === aiFaction && !t.collapsed);
  if (ctx.timeSec >= tuning.trenchGraceSec && aiTrenches.length < 4 && eco.supply >= 50) {
    const targetFlag = ctx.flags.find((f) => f.owner === aiFaction) ?? ctx.flags[1];
    if (targetFlag) {
      const fx = aiFaction === 'EAST' ? -1 : 1;
      const baseX = targetFlag.x - fx * 18;
      ctx.world.planAndCarveTrench(
        aiFaction,
        [
          { x: baseX, z: targetFlag.z - 12 },
          { x: baseX, z: targetFlag.z + 12 },
        ],
        'ZIGZAG',
        'FIRE',
        fx,
        0,
        false
      );
      eco.supply -= 24;
    }
  }

  // 3) Produce units according to personality and difficulty caps
  const aiSquads = ctx.squads.filter((s) => s.faction === aiFaction && s.aliveCount > 0);
  const aiCombatSquads = aiSquads.filter((s) => isCombatSquadKind(s.kind));
  const aiCombatVeh = ctx.vehicles.filter((v) => v.faction === aiFaction && v.alive && isVehicleCombat(v.kind));

  let queuedCombatSquads = 0;
  let queuedCombatVeh = 0;
  for (const b of ctx.buildings) {
    if (!b.alive || b.faction !== aiFaction) continue;
    for (const q of b.productionQueue) {
      if (isCombatSquadKind(q.unitKind)) queuedCombatSquads++;
      else if (UNIT_SPECS[q.unitKind].isVehicle && isVehicleCombat(q.unitKind as VehicleUnitKind)) queuedCombatVeh++;
    }
  }

  const maxCombatVeh = personality === 'SPEARHEAD' ? tuning.maxCombatVehSpearhead : tuning.maxCombatVehEchelon;
  const ifvCap = Math.min(personality === 'SPEARHEAD' ? 3 : 2, maxCombatVeh);
  const canBuildCombatSquad = aiCombatSquads.length + queuedCombatSquads < tuning.maxCombatSquads;
  const canBuildCombatVeh = aiCombatVeh.length + queuedCombatVeh < maxCombatVeh;
  const canBuildIfv = aiCombatVeh.length + queuedCombatVeh < ifvCap;

  const mbtKind: UnitKind = aiFaction === 'WEST' ? 'LEOPARD_2A7V' : 'T90';
  const ifvKind: UnitKind = aiFaction === 'WEST' ? 'BRADLEY' : 'BMP3';

  if (personality === 'SPEARHEAD') {
    if (tuning.allowMbt && eco.hasResearch && canBuildCombatVeh && tryQueueUnit(ctx, aiFaction, mbtKind)) {
      ctx.logCommander(aiFaction, `SPEARHEAD: Fordert ${mbtKind}-Durchbruchspanzer an.`, `SPEARHEAD: Requisitioned ${mbtKind} breakthrough tank.`);
    } else if (canBuildIfv && tryQueueUnit(ctx, aiFaction, ifvKind)) {
      ctx.logCommander(aiFaction, `SPEARHEAD: Verstärkt Schützenpanzer-Keil (${ifvKind}).`, `SPEARHEAD: Reinforcing armored spearhead (${ifvKind}).`);
    } else if (canBuildCombatSquad && aiSquads.filter((s) => s.kind === 'RECON_TEAM').length < 2) {
      tryQueueUnit(ctx, aiFaction, 'RECON_TEAM');
    } else if (canBuildCombatSquad) {
      tryQueueUnit(ctx, aiFaction, ctx.rng.next() < 0.65 ? 'RIFLE_SQUAD' : 'AT_TEAM');
    }
  } else {
    // ECHELON: balanced combined arms
    if (canBuildCombatSquad && aiSquads.filter((s) => s.kind === 'RIFLE_SQUAD').length < 3) {
      tryQueueUnit(ctx, aiFaction, 'RIFLE_SQUAD');
    } else if (canBuildCombatSquad && aiSquads.filter((s) => s.kind === 'MG_TEAM').length < 2) {
      tryQueueUnit(ctx, aiFaction, 'MG_TEAM');
    } else if (canBuildCombatSquad && aiSquads.filter((s) => s.kind === 'AT_TEAM').length < 2) {
      tryQueueUnit(ctx, aiFaction, 'AT_TEAM');
    } else if (tuning.allowMbt && eco.hasResearch && canBuildCombatVeh && tryQueueUnit(ctx, aiFaction, mbtKind)) {
      ctx.logCommander(aiFaction, `ECHELON: Integriert ${mbtKind} in Kombinierte Waffen.`, `ECHELON: Integrating ${mbtKind} into combined arms.`);
    } else if (canBuildIfv) {
      tryQueueUnit(ctx, aiFaction, ifvKind);
    } else if (aiSquads.filter((s) => s.kind === 'MEDEVAC_TEAM').length < 1) {
      tryQueueUnit(ctx, aiFaction, 'MEDEVAC_TEAM');
    }
  }

  // 4) Launch FPV strike if recon team has charges and enemy is spotted (respecting Fog-of-War & difficulty gate!)
  const spottedArmor = knownEnemies.find((e) => e.kind === 'VEHICLE');
  const spottedAny = spottedArmor ?? knownEnemies[0];
  const activeAiDrones = ctx.drones.filter((d) => d.faction === aiFaction && d.alive && !d.detonated).length;
  const fpvCooldown = tuning.fpvCooldownOverride ?? (personality === 'SPEARHEAD' ? 14 : 22);
  const lastLaunch = aiLastFpvLaunch.get(ctx) ?? -999;
  if (
    tuning.allowFpv &&
    spottedAny &&
    ctx.timeSec >= Math.max(tuning.fpvMinTimeSec, lastLaunch + fpvCooldown) &&
    activeAiDrones < (personality === 'SPEARHEAD' ? 2 : 1)
  ) {
    for (const sq of aiSquads) {
      if (sq.kind !== 'RECON_TEAM') continue;
      const hasCharge = sq.soldierIds.some((id) => {
        const s = ctx.getSoldierById(id);
        return s && s.alive && !s.downed && s.fpvCharges > 0;
      });
      if (hasCharge) {
        const d = launchFpvDrone(ctx, aiFaction, sq.id, false, spottedAny.x, spottedAny.z);
        if (d) {
          aiLastFpvLaunch.set(ctx, ctx.timeSec);
          ctx.logCommander(
            aiFaction,
            `FPV-Drohne auf aufgeklärtes Ziel (${Math.round(spottedAny.x)}, ${Math.round(spottedAny.z)}) gestartet.`,
            `Launched FPV drone against spotted target (${Math.round(spottedAny.x)}, ${Math.round(spottedAny.z)}).`
          );
        }
        break;
      }
    }
  }

  // 5) Assign flags / objectives to idle or non-engaged squads & armor after grace period
  if (ctx.timeSec >= tuning.pushGraceSec) {
    const contestedFlags = ctx.flags.filter((f) => f.owner !== aiFaction);
    const priorityFlags =
      contestedFlags.length > 0
        ? contestedFlags.sort((a, b) => (personality === 'SPEARHEAD' && a.id === 'B' ? -1 : b.id === 'B' ? 1 : 0))
        : ctx.flags;

    let flagIdx = 0;
    for (const sq of aiSquads) {
      if (sq.kind === 'MEDEVAC_TEAM' || sq.kind === 'ENGINEER_TEAM') continue;
      if (sq.order === 'RETREAT' || sq.order === 'GARRISON') continue;
      if (sq.order === 'IDLE' || (sq.order === 'ATTACK_MOVE' && !sq.inContact)) {
        const f = priorityFlags[flagIdx % priorityFlags.length];
        flagIdx++;
        const jitterX = ctx.rng.range(-10, 10);
        const jitterZ = ctx.rng.range(-10, 10);
        sq.order = 'ATTACK_MOVE';
        sq.orderTarget = ctx.clampToMap(f.x + jitterX, f.z + jitterZ, 12);
        if (personality === 'SPEARHEAD' && sq.kind === 'RIFLE_SQUAD') {
          sq.drill = ctx.rng.next() < 0.5 ? 'SMOKE_ASSAULT' : 'SQUAD_ASSAULT';
        } else {
          sq.drill = 'AUTO';
        }
      }
    }

    for (const v of aiCombatVeh) {
      if (v.order === 'RETURN_BASE') continue;
      if (v.order === 'IDLE' || !v.targetPos) {
        const targetPos: Vec2 =
          personality === 'SPEARHEAD' && spottedArmor
            ? { x: spottedArmor.x, z: spottedArmor.z }
            : { x: priorityFlags[0].x + ctx.rng.range(-14, 14), z: priorityFlags[0].z + ctx.rng.range(-14, 14) };
        v.order = 'ATTACK_MOVE';
        v.targetPos = ctx.clampToMap(targetPos.x, targetPos.z, 12);
        v.path = ctx.world.findPath(v.x, v.z, v.targetPos.x, v.targetPos.z, true, true);
      }
    }
  }

  // 6) Minute-by-minute AAR General Log entry
  const curMin = Math.floor(ctx.timeSec / 60);
  if (curMin > ctx.aiLastLogMinute) {
    ctx.aiLastLogMinute = curMin;
    const held = ctx.flags.filter((f) => f.owner === aiFaction).map((f) => f.id).join(', ') || '-';
    const postureDe = diff === 'BEGINNER' && ctx.timeSec < tuning.pushGraceSec ? ' (Verteidigungshaltung)' : '';
    const postureEn = diff === 'BEGINNER' && ctx.timeSec < tuning.pushGraceSec ? ' (defensive stance)' : '';
    ctx.logCommander(
      aiFaction,
      `[Min ${curMin}] ${personality}${postureDe}: Halte Flaggen [${held}], ${knownEnemies.length} Feindkontakte, ${aiSquads.length} Trupps, ${aiCombatVeh.length} Gefechtsfahrzeuge.`,
      `[Min ${curMin}] ${personality}${postureEn}: Holding flags [${held}], ${knownEnemies.length} contacts, ${aiSquads.length} squads, ${aiCombatVeh.length} combat vehicles.`
    );
  }
}
