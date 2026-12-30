import { describe, expect, it } from 'vitest';
import { createSimulation, Simulation } from '../src/sim/simulation';
import { BUILDING_FLOOR_HEIGHT, createWorldEngine, WorldEngine } from '../src/sim/world/index';
import { ROAD_HALF_WIDTH } from '../src/sim/world/heightmap';
import {
  ARMOR_MULT,
  ARTILLERY_COOLDOWN_SEC,
  ARTILLERY_COST,
  ARTILLERY_RADIUS,
  ARTILLERY_SHELLS,
  BLAST_MULT,
  BLEEDOUT_SEC,
  CELL_SIZE,
  DIFFICULTY_SUPPLY_MULT,
  FPV_LORRY_JAM_RADIUS,
  GRID_SIZE,
  ROPE_PULL_RANGE,
  TRENCH_DEPTH,
  UNIT_SPECS,
} from '../src/sim/constants';
import {
  applyExplosion,
  downOrKillSoldier,
  getArmorSideAndMult,
  getSoldierBlastMultiplier,
  stepSoldierCombat,
  stepVehicleCombat,
} from '../src/sim/combat/ballistics';
import { stepMedicRescue } from '../src/sim/ai/medicRescue';
import { stepSoldierMovement } from '../src/sim/ai/soldierAI';
import { launchFpvDrone, stepDrones } from '../src/sim/combat/drones';
import { refreshResearchAndConnectivity } from '../src/sim/economy/economy';
import type { MatchConfig, SoldierState } from '../src/sim/types';
import type { SimContext } from '../src/sim/combat/context';

function baseConfig(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    mode: 'SKIRMISH',
    difficulty: 'NORMAL',
    personality: 'ECHELON',
    playerFaction: 'WEST',
    seed: 20261215,
    maxTickets: 400,
    ...overrides,
  };
}

function getCtx(sim: Simulation): SimContext {
  return (sim as unknown as { ctx: SimContext }).ctx;
}

describe('1. 2.5D DDA Cover & Cover Lens', () => {
  it('distinguishes FULL_COVER behind ridge/trench vs HULL_DOWN vs EXPOSED', () => {
    const world = createWorldEngine(42);

    // Clear flat open LOS on west approach valley away from buildings/trees
    const clearZ = 240;
    const clearX1 = 80;
    const clearX2 = 94;
    const clearH1 = world.getHeightAt(clearX1, clearZ);
    const clearH2 = world.getHeightAt(clearX2, clearZ);
    const openRes = world.checkLOS(clearX1, clearH1 + 1.55, clearZ, clearX2, clearZ, clearH2, 'STAND');
    expect(openRes.status).toBe('EXPOSED');

    // Cross-ridge sightline from West base valley (x=110) to East reverse slope (x=270) at mid-map
    const wx = 110;
    const ex = 270;
    const z = 140;
    const wh = world.getHeightAt(wx, z);
    const eh = world.getHeightAt(ex, z);
    const ridgeRes = world.checkLOS(wx, wh + 1.55, z, ex, z, eh, 'STAND');
    expect(ridgeRes.status).toBe('FULL_COVER');
    expect(['TERRAIN', 'BUILDING', 'TREE']).toContain(ridgeRes.occludedBy);

    // Trench parapet cover check: carve trench directly between shooter and target
    world.planAndCarveTrench(
      'WEST',
      [
        { x: 84, z: 248 },
        { x: 96, z: 248 },
      ],
      'STRAIGHT',
      'FIRE',
      0,
      1,
      true
    );
    const tGround = world.getHeightAt(90, 248);
    const shooterH = world.getHeightAt(90, 270);
    // Prone soldier deep inside trench is occluded by parapet/rim
    const trenchProne = world.checkLOS(90, shooterH + 1.55, 270, 90, 248, tGround, 'PRONE');
    expect(trenchProne.status).not.toBe('EXPOSED');

    // Construct an exact torso-height berm directly between shooter and standing target -> HULL_DOWN
    const heights = world.getHeightsArray();
    const gx = Math.floor(87 / world.cellSize);
    const gz = Math.floor(240 / world.cellSize);
    const midRayGround = (clearH1 + clearH2) * 0.5;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        heights[(gz + dz) * world.gridSize + (gx + dx)] = midRayGround + 1.42;
      }
    }
    const hullDownRes = world.checkLOS(
      clearX1,
      clearH1 + 1.55,
      clearZ,
      clearX2,
      clearZ,
      clearH2,
      'STAND'
    );
    expect(hullDownRes.status).toBe('HULL_DOWN');
    expect(world.getRaycastCount()).toBeGreaterThan(0);
  });

  it('computeCoverLens returns blue (1), orange (2), and red (3) cells', () => {
    const world = createWorldEngine(42);
    const obs1 = { x: 100, y: world.getHeightAt(100, 240) + 1.6, z: 240, range: 110 };
    const obs2 = { x: 120, y: world.getHeightAt(120, 240) + 1.6, z: 240, range: 110 };
    const lens = world.computeCoverLens(170, 210, 220, 64, [obs1, obs2]);
    let c0 = 0;
    let c1 = 0;
    let c2 = 0;
    let c3 = 0;
    for (let i = 0; i < lens.cells.length; i++) {
      const v = lens.cells[i];
      if (v === 0) c0++;
      else if (v === 1) c1++;
      else if (v === 2) c2++;
      else if (v === 3) c3++;
    }
    expect(lens.cells.length).toBe(64 * 64);
    expect(c1).toBeGreaterThan(0); // blue FULL_COVER behind ridge
    expect(c2).toBeGreaterThan(0); // orange single LOS
    expect(c3).toBeGreaterThan(0); // red overlapping crossfire
    expect(c0 + c1 + c2 + c3).toBe(64 * 64);
  });
});

describe('2. Freeform Trench Carving & Collapse', () => {
  it('carves ZIGZAG FIRE trench (-1.4m), creates firing-step cover slots, and raises exposure on collapse', () => {
    const sim = createSimulation(baseConfig());
    const world = sim.getWorldEngine();
    const ctx = getCtx(sim);

    const tx = 115;
    const tz1 = 150;
    const tz2 = 176;
    const beforeH = world.getHeightAt(tx, 163);
    const segs = world.planAndCarveTrench(
      'WEST',
      [
        { x: tx, z: tz1 },
        { x: tx, z: tz2 },
      ],
      'ZIGZAG',
      'FIRE',
      1,
      0,
      true
    );

    expect(segs.length).toBeGreaterThanOrEqual(2);
    expect(segs.every((s) => s.type === 'FIRE' && s.shape === 'ZIGZAG' && s.complete)).toBe(true);

    // Check height carved downward ~TRENCH_DEPTH (-1.4m) along segment midpoint
    const midSeg = segs[Math.floor(segs.length / 2)];
    const mx = (midSeg.x1 + midSeg.x2) * 0.5;
    const mz = (midSeg.z1 + midSeg.z2) * 0.5;
    const afterH = world.getHeightAt(mx, mz);
    expect(beforeH - afterH).toBeGreaterThanOrEqual(TRENCH_DEPTH * 0.75);
    expect(world.getSurfaceAt(mx, mz)).toBe('TRENCH');

    // Firing-step cover slots exist for the carved trench
    const trenchSlots = world.getAllCoverSlots().filter((c) => c.source === 'TRENCH' && segs.some((s) => s.id === c.sourceId));
    expect(trenchSlots.length).toBeGreaterThan(0);

    // Place a soldier inside the intact trench -> BLAST_MULT.TRENCH (0.1)
    const soldier = ctx.soldiers.find((s) => s.faction === 'WEST' && s.alive)!;
    soldier.x = mx;
    soldier.z = mz;
    soldier.y = world.getHeightAt(mx, mz);
    soldier.inTrenchId = midSeg.id;
    expect(getSoldierBlastMultiplier(ctx, soldier)).toBe(BLAST_MULT.TRENCH);

    // Blast damage collapses the trench segment -> BLAST_MULT.COLLAPSED_TRENCH (0.46)
    const collapsedCount = world.damageTrenchInRadius(mx, mz, 8, 9999);
    expect(collapsedCount).toBeGreaterThanOrEqual(1);
    expect(midSeg.collapsed).toBe(true);
    expect(getSoldierBlastMultiplier(ctx, soldier)).toBe(BLAST_MULT.COLLAPSED_TRENCH);
    expect(BLAST_MULT.COLLAPSED_TRENCH).toBeGreaterThan(BLAST_MULT.TRENCH);
  });
});

describe('3. Smart-AI Cover Seeking, Suppression & Drill Transitions', () => {
  it('seeks cover, responds to suppression, and executes SQUAD_ASSAULT, SMOKE_ASSAULT, and TACTICAL_RETREAT', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);

    const westRifle = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RIFLE_SQUAD')!;
    const eastTarget = ctx.squads.find((sq) => sq.faction === 'EAST' && sq.kind === 'RIFLE_SQUAD')!;
    const westSoldiers = westRifle.soldierIds.map((id) => ctx.getSoldierById(id)!);
    const eastSoldiers = eastTarget.soldierIds.map((id) => ctx.getSoldierById(id)!);

    // Position squads ~38m apart in clear west/center valley so drills fire deterministically
    westSoldiers.forEach((s, i) => {
      s.x = 120 + (i % 3) * 1.5;
      s.z = 228 + Math.floor(i / 3) * 1.5;
      s.y = ctx.world.getHeightAt(s.x, s.z);
      s.inContact = true;
      s.suppression = 45;
      s.smokeGrenades = 2;
      s.morale = 85;
    });
    eastSoldiers.forEach((s, i) => {
      s.x = 158 + (i % 3) * 1.5;
      s.z = 228 + Math.floor(i / 3) * 1.5;
      s.y = ctx.world.getHeightAt(s.x, s.z);
    });
    eastTarget.center = { x: 159.5, z: 229.5 };
    westRifle.center = { x: 121.5, z: 229.5 };

    // Cover-seeking verification near carved ridge trenches/trees
    const slot = ctx.world.findBestCover(westSoldiers[0].x, westSoldiers[0].z, 158, 228, 35, westSoldiers[0].id);
    expect(slot).not.toBeNull();

    // SQUAD_ASSAULT transition
    sim.enqueueCommand({ type: 'SET_DRILL', squadIds: [westRifle.id], drill: 'SQUAD_ASSAULT' });
    for (let i = 0; i < 25; i++) sim.stepFixedTick();
    expect(westRifle.activeDrill).toBe('SQUAD_ASSAULT');
    expect(['WIN_FIREFIGHT', 'FLANKING', 'BOUNDING', 'ASSAULT_THROUGH']).toContain(westRifle.drillStage);
    expect(westRifle.fireTeamA.length).toBeGreaterThan(0);
    expect(westRifle.fireTeamB.length).toBeGreaterThan(0);

    // SMOKE_ASSAULT throws smoke & transitions stage
    westRifle.smokeCooldown = 0;
    const smokeBefore = ctx.smokes.length;
    sim.enqueueCommand({ type: 'SET_DRILL', squadIds: [westRifle.id], drill: 'SMOKE_ASSAULT' });
    for (let i = 0; i < 15; i++) sim.stepFixedTick();
    expect(westRifle.activeDrill).toBe('SMOKE_ASSAULT');
    expect(westRifle.drillStage).toBe('SMOKE_OUT');
    expect(ctx.smokes.length).toBeGreaterThan(smokeBefore);

    // TACTICAL_RETREAT triggers on command/low morale and enters FALLING_BACK / SMOKE_OUT
    westSoldiers.forEach((s) => {
      s.morale = 20;
      s.suppression = 85;
      s.inContact = true;
    });
    sim.enqueueCommand({ type: 'SET_DRILL', squadIds: [westRifle.id], drill: 'AUTO' });
    westRifle.smokeCooldown = 99;
    for (let i = 0; i < 15; i++) sim.stepFixedTick();
    expect(westRifle.activeDrill).toBe('TACTICAL_RETREAT');
    expect(westRifle.drillStage).toBe('FALLING_BACK');
    expect(westRifle.order).toBe('RETREAT');
  });
});

describe('4. 3-Stage Medic Rescue FSM (Zero-Deadlock)', () => {
  it('transitions 2-man STRETCHER_2MAN -> SOLO_DRAG immediately when 1 bearer dies', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);

    const medSq = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'MEDEVAC_TEAM')!;
    const [bearerA, bearerB] = medSq.soldierIds.map((id) => ctx.getSoldierById(id)!);
    const cas = ctx.soldiers.find((s) => s.faction === 'WEST' && s.squadId !== medSq.id && s.alive)!;

    // Position casualty far from Medic Tent so bearers must carry on stretcher
    cas.x = 160;
    cas.z = 210;
    cas.y = ctx.world.getHeightAt(cas.x, cas.z);
    cas.inContact = false;
    cas.suppression = 0;
    downOrKillSoldier(ctx, cas, 'EAST', null, null, false);
    expect(cas.downed).toBe(true);
    expect(cas.bleedTimer).toBe(BLEEDOUT_SEC);

    // Place both medics next to casualty, clear other idle rescuers
    for (const s of ctx.soldiers) {
      if (s.faction === 'WEST' && s.id !== bearerA.id && s.id !== bearerB.id && s.id !== cas.id) {
        s.rescueState = 'NONE';
        s.rescueTargetId = null;
        s.rescuePartnerId = null;
        s.x = 20;
        s.z = 20;
      }
    }
    bearerA.x = cas.x + 1.0;
    bearerA.z = cas.z;
    bearerB.x = cas.x - 1.0;
    bearerB.z = cas.z;

    // Step until bearers stabilize and lift casualty onto STRETCHER_2MAN
    let sawStretcher = false;
    for (let i = 0; i < 160; i++) {
      stepMedicRescue(ctx, 0.05);
      if (bearerA.rescueState === 'STRETCHER_2MAN' && bearerB.rescueState === 'STRETCHER_2MAN') {
        sawStretcher = true;
        break;
      }
    }
    expect(sawStretcher).toBe(true);
    expect(cas.posture).toBe('CARRIED');

    // Kill bearer B mid-carry -> bearer A must IMMEDIATELY switch to SOLO_DRAG without deadlock!
    downOrKillSoldier(ctx, bearerB, 'EAST', null, null, true);
    expect(bearerB.alive).toBe(false);
    expect(bearerA.rescueState).toBe('SOLO_DRAG');
    expect(bearerA.rescuePartnerId).toBeNull();
    expect(bearerA.rescueTargetId).toBe(cas.id);
    expect(cas.posture).toBe('DRAGGED');
    expect(cas.beingRescuedById).toBe(bearerA.id);

    // Verify bearer A keeps moving casualty toward Medic Tent until revived (no deadlock)
    const startCasX = cas.x;
    for (let i = 0; i < 40; i++) stepMedicRescue(ctx, 0.05);
    expect(cas.x).toBeLessThan(startCasX); // dragged west toward Medic Tent
    let revived = false;
    for (let i = 0; i < 1500; i++) {
      stepMedicRescue(ctx, 0.05);
      if (!cas.downed && cas.alive) {
        revived = true;
        break;
      }
    }
    expect(revived).toBe(true);
    expect(bearerA.rescueState).toBe('NONE');
  });

  it('triggers ROPE_PULL when casualty is under fire and ally is in cover within 14m', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);

    const westTrench = ctx.world.getTrenches().find((t) => t.faction === 'WEST')!;
    const anchorX = (westTrench.x1 + westTrench.x2) * 0.5;
    const anchorZ = (westTrench.z1 + westTrench.z2) * 0.5;

    const candidates = ctx.soldiers.filter((s) => s.faction === 'WEST' && s.alive);
    const rescuer = candidates[0] as SoldierState;
    const cas = candidates[1] as SoldierState;

    // Reset everyone else away
    for (const s of candidates) {
      s.rescueState = 'NONE';
      s.rescueTargetId = null;
      s.rescuePartnerId = null;
      s.beingRescuedById = null;
      if (s.id !== rescuer.id && s.id !== cas.id) {
        s.x = 18;
        s.z = 18;
      }
    }

    rescuer.x = anchorX;
    rescuer.z = anchorZ;
    rescuer.y = ctx.world.getHeightAt(anchorX, anchorZ);
    rescuer.inTrenchId = westTrench.id;

    // Place casualty within ROPE_PULL_RANGE (10m <= 14m) and under fire
    cas.x = anchorX + Math.min(10, ROPE_PULL_RANGE - 4);
    cas.z = anchorZ;
    cas.y = ctx.world.getHeightAt(cas.x, cas.z);
    cas.inTrenchId = null;
    cas.inContact = true;
    cas.suppression = 65;
    downOrKillSoldier(ctx, cas, 'EAST', null, null, false);

    stepMedicRescue(ctx, 0.05);
    expect(rescuer.rescueState).toBe('ROPE_PULL');
    expect(rescuer.ropeAnchor).not.toBeNull();
    expect(cas.posture).toBe('DRAGGED');

    const distBefore = Math.hypot(cas.x - anchorX, cas.z - anchorZ);
    for (let i = 0; i < 30; i++) stepMedicRescue(ctx, 0.05);
    const distAfter = Math.hypot(cas.x - anchorX, cas.z - anchorZ);
    expect(distAfter).toBeLessThan(distBefore);
  });
});

describe('5. FPV Drone Mechanics', () => {
  it('intercepts drone with ANTI_FPV_NET before target detonation', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);
    const recon = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RECON_TEAM')!;
    const netFort = ctx.world.placeFortification('EAST', 'ANTI_FPV_NET', 200, 200, 0, true);
    const chargesBefore = netFort.charges;

    const drone = launchFpvDrone(ctx, 'WEST', recon.id, false, 200, 200)!;
    expect(drone).not.toBeNull();
    drone.x = netFort.x;
    drone.z = netFort.z;
    drone.y = ctx.world.getHeightAt(netFort.x, netFort.z) + 2.2;
    drone.vx = 0;
    drone.vz = 0;
    drone.vy = -1;

    stepDrones(ctx, 0.05);
    expect(drone.alive).toBe(false);
    expect(drone.detonated).toBe(true);
    expect(netFort.charges).toBe(chargesBefore - 1);
    expect(ctx.explosions.some((e) => e.kind === 'NET_INTERCEPT')).toBe(true);
  });

  it('jams drone signal inside 150m of enemy SUPPLY_LORRY', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);
    const recon = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RECON_TEAM')!;
    const eastLorry = ctx.vehicles.find((v) => v.faction === 'EAST' && v.kind === 'SUPPLY_LORRY')!;

    // Test at ~35m (< 55m accelerated jam zone, inside 150m radius)
    const drone = launchFpvDrone(ctx, 'WEST', recon.id, true, eastLorry.x, eastLorry.z)!;
    drone.x = eastLorry.x - 35;
    drone.z = eastLorry.z;
    drone.y = eastLorry.y + 18;
    expect(Math.hypot(drone.x - eastLorry.x, drone.z - eastLorry.z)).toBeLessThan(FPV_LORRY_JAM_RADIUS);

    for (let i = 0; i < 40; i++) stepDrones(ctx, 0.05);
    expect(drone.signal).toBe(0);
    expect(drone.jammed).toBe(true);
  });

  it('applies 2.5x TOP armor multiplier on direct top-attack FPV hit', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);
    const eastIfv = ctx.vehicles.find((v) => v.faction === 'EAST' && v.kind === 'BMP3')!;
    const topArmor = getArmorSideAndMult(eastIfv, eastIfv.x, eastIfv.z, true);
    expect(topArmor.side).toBe('TOP');
    expect(topArmor.mult).toBe(ARMOR_MULT.TOP);
    expect(ARMOR_MULT.TOP).toBe(2.5);

    const recon = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RECON_TEAM')!;
    const drone = launchFpvDrone(ctx, 'WEST', recon.id, false, eastIfv.x, eastIfv.z)!;
    // Remove nearby net if any, place drone directly atop IFV
    for (const f of ctx.world.getFortifications()) {
      if (f.kind === 'ANTI_FPV_NET') f.alive = false;
    }
    eastIfv.hp = 1000;
    eastIfv.maxHp = 1000;
    drone.x = eastIfv.x;
    drone.z = eastIfv.z;
    drone.y = eastIfv.y + 1.5;
    drone.vx = 0;
    drone.vz = 0;
    drone.vy = -8;
    drone.targetVehicleId = eastIfv.id;

    stepDrones(ctx, 0.05);
    expect(drone.detonated).toBe(true);
    // Base FPV damage is 320, vehicle explosion factor 0.72, TOP armor mult 2.5 => 576 exact!
    const dealt = 1000 - eastIfv.hp;
    expect(dealt).toBeCloseTo(320 * 0.72 * 2.5, 1);
  });
});

describe('6. Economy, Supply Convoys & Research Lockout', () => {
  it('delivers supply via road SUPPLY_LORRY, detects cut-off Research, and re-locks MBTs + Minimap', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);

    const westLorry = ctx.vehicles.find((v) => v.faction === 'WEST' && v.kind === 'SUPPLY_LORRY')!;
    const westHq = ctx.buildings.find((b) => b.faction === 'WEST' && b.kind === 'HQ')!;
    const westFactory = ctx.buildings.find((b) => b.faction === 'WEST' && b.kind === 'FACTORY')!;
    const westResearch = ctx.buildings.find((b) => b.faction === 'WEST' && b.kind === 'RESEARCH')!;

    expect(ctx.economy.WEST.hasResearch).toBe(true);
    expect(ctx.economy.WEST.hasLiveMinimap).toBe(true);

    // Let Supply Lorry run along road depot -> HQ and verify delivery
    const deliveredBefore = ctx.economy.WEST.supplyDelivered;
    const roadDistToHq = Math.hypot(westLorry.x - westHq.x, westLorry.z - westHq.z);
    expect(roadDistToHq).toBeGreaterThan(10);
    for (let i = 0; i < 400; i++) {
      sim.stepFixedTick();
      if (ctx.economy.WEST.supplyDelivered > deliveredBefore) break;
    }
    expect(ctx.economy.WEST.supplyDelivered).toBeGreaterThan(deliveredBefore);

    // Place enemy combat vehicle blocking road supply line between WEST Depot and Research -> cut-off!
    const depot = ctx.world.getDepots().WEST;
    const eastTank = ctx.createUnitAt('EAST', 'T90', (depot.x + westResearch.x) * 0.5, (depot.z + westResearch.z) * 0.5).vehicle!;
    refreshResearchAndConnectivity(ctx);
    expect(westResearch.connectedToDepot).toBe(false);
    expect(ctx.economy.WEST.hasResearch).toBe(false);
    expect(ctx.economy.WEST.hasLiveMinimap).toBe(false);

    // Attempt to produce research-locked LEOPARD_2A7V while cut off -> rejected!
    ctx.economy.WEST.supply = 2000;
    const qBefore = westFactory.productionQueue.length;
    sim.enqueueCommand({ type: 'PRODUCE_UNIT', faction: 'WEST', buildingId: westFactory.id, unitKind: 'LEOPARD_2A7V' });
    sim.stepFixedTick();
    expect(westFactory.productionQueue.length).toBe(qBefore);

    // Remove roadblock -> restored!
    eastTank.alive = false;
    refreshResearchAndConnectivity(ctx);
    expect(ctx.economy.WEST.hasResearch).toBe(true);
    expect(ctx.economy.WEST.hasLiveMinimap).toBe(true);

    // Destroy Research building -> permanently re-locks MBTs & Minimap
    westResearch.alive = false;
    refreshResearchAndConnectivity(ctx);
    expect(ctx.economy.WEST.hasResearch).toBe(false);
    expect(ctx.economy.WEST.hasLiveMinimap).toBe(false);
    sim.enqueueCommand({ type: 'PRODUCE_UNIT', faction: 'WEST', buildingId: westFactory.id, unitKind: 'LEOPARD_2A7V' });
    sim.stepFixedTick();
    expect(westFactory.productionQueue.length).toBe(qBefore);
    expect(UNIT_SPECS.LEOPARD_2A7V.requiresResearch).toBe(true);
    expect(UNIT_SPECS.T90.requiresResearch).toBe(true);
  });
});

describe('7. Multi-Floor Enterable Village Buildings', () => {
  it('supports GARRISON, FORTIFY (1.75x HP), roof slots, and floor-by-floor collapse crushing occupants', () => {
    const sim = createSimulation(baseConfig());
    const world = sim.getWorldEngine();
    const ctx = getCtx(sim);

    const bldg = world.getWorldBuildings().find((b) => b.floors >= 2)!;
    expect(bldg).toBeDefined();
    const baseMaxHp = bldg.maxHp;

    // FORTIFY multiplies maxHP by 1.75x
    ctx.economy.WEST.supply = 1000;
    sim.enqueueCommand({ type: 'FORTIFY_BUILDING', buildingId: bldg.id, faction: 'WEST' });
    sim.stepFixedTick();
    expect(bldg.fortified).toBe(true);
    expect(bldg.maxHp).toBe(Math.round(baseMaxHp * 1.75));

    // Roof slot verification
    const westSquad = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RIFLE_SQUAD')!;
    const roofFloor = bldg.floors - 1;
    const roofSlot = world.claimBuildingSlot(bldg.id, westSquad.soldierIds[0], roofFloor);
    expect(roofSlot).not.toBeNull();
    expect(roofSlot!.isRoof).toBe(true);

    // Occupy multiple floors via GARRISON command / slot claims
    const s0 = ctx.getSoldierById(westSquad.soldierIds[0])!;
    s0.inBuildingId = bldg.id;
    s0.buildingSlotId = roofSlot!.id;
    s0.floorIndex = roofSlot!.floor;
    s0.x = roofSlot!.worldX;
    s0.z = roofSlot!.worldZ;

    const s1 = ctx.getSoldierById(westSquad.soldierIds[1])!;
    const groundSlot = world.claimBuildingSlot(bldg.id, s1.id, 0)!;
    s1.inBuildingId = bldg.id;
    s1.buildingSlotId = groundSlot.id;
    s1.floorIndex = 0;

    // Verify building blast reduction
    expect(getSoldierBlastMultiplier(ctx, s0)).toBe(BLAST_MULT.BUILDING_FORTIFIED);

    // Floor-by-floor damage collapses top floor first and crushes top-floor occupant!
    const floorsStart = bldg.intactFloors;
    const perFloorDmg = bldg.maxHp / bldg.floors + 20;
    const hit1 = world.damageBuilding(bldg.id, perFloorDmg);
    expect(hit1.collapsedFloor).toBe(true);
    expect(bldg.intactFloors).toBe(floorsStart - 1);
    expect(hit1.crushedOccupantIds).toContain(s0.id);

    // Destroy remaining floors -> full collapse + rubble cover
    const hitFinal = world.damageBuilding(bldg.id, bldg.maxHp * 2);
    expect(hitFinal.fullyCollapsed).toBe(true);
    expect(bldg.collapsed).toBe(true);
    expect(hitFinal.crushedOccupantIds).toContain(s1.id);
    const rubble = world.getAllCoverSlots().filter((c) => c.source === 'RUBBLE' && c.sourceId === bldg.id);
    expect(rubble.length).toBeGreaterThan(0);
  });
});

describe('8. Save/Load JSON Roundtrip & 600-Tick Performance Benchmark', () => {
  it('roundtrips serializeSave -> JSON -> loadSave accurately', () => {
    const sim = createSimulation(baseConfig());
    sim.enqueueCommand({
      type: 'DIG_TRENCH',
      faction: 'WEST',
      points: [
        { x: 130, z: 220 },
        { x: 145, z: 220 },
      ],
      shape: 'STRAIGHT',
      trenchType: 'FIRE',
      facingX: 0,
      facingZ: 1,
      instant: true,
    });
    for (let i = 0; i < 40; i++) sim.stepFixedTick();

    const snapBefore = sim.getSnapshot();
    const saveObj = sim.serializeSave('QA_ROUNDTRIP');
    const serialized = JSON.stringify(saveObj);
    const parsed = JSON.parse(serialized);

    const sim2 = createSimulation(baseConfig({ seed: 999 }));
    sim2.loadSave(parsed);
    const snapAfter = sim2.getSnapshot();

    expect(snapAfter.tick).toBe(snapBefore.tick);
    expect(snapAfter.timeSec).toBeCloseTo(snapBefore.timeSec, 5);
    expect(snapAfter.trenches.length).toBe(snapBefore.trenches.length);
    expect(snapAfter.soldiers.length).toBe(snapBefore.soldiers.length);
    expect(snapAfter.vehicles.length).toBe(snapBefore.vehicles.length);
    expect(snapAfter.economy.WEST.supply).toBe(snapBefore.economy.WEST.supply);
    expect(snapAfter.economy.WEST.hasResearch).toBe(snapBefore.economy.WEST.hasResearch);
    expect(sim2.getWorldHeightAt(137, 220)).toBeCloseTo(sim.getWorldHeightAt(137, 220), 2);
  });

  it('runs 600 ticks with 100+ soldiers under avgTickMs < 16', () => {
    const sim = createSimulation(baseConfig());
    // Ensure well over 100 alive soldiers at start
    const ctx = getCtx(sim);
    let alive = ctx.soldiers.filter((s) => s.alive).length;
    while (alive < 110) {
      ctx.createUnitAt('WEST', 'RIFLE_SQUAD', 110, 140);
      ctx.createUnitAt('EAST', 'RIFLE_SQUAD', 270, 240);
      alive = ctx.soldiers.filter((s) => s.alive).length;
    }
    expect(alive).toBeGreaterThanOrEqual(110);

    const t0 = performance.now();
    for (let i = 0; i < 600; i++) {
      sim.stepFixedTick();
    }
    const elapsedMs = performance.now() - t0;
    const avgTickMs = elapsedMs / 600;
    const snap = sim.getSnapshot();
    console.log(
      `[PERF] 600 ticks, peakAlive=${alive}, endAlive=${snap.stats.aliveSoldiers}, wallAvgMs=${avgTickMs.toFixed(2)}, simAvgMs=${snap.stats.avgTickMs.toFixed(2)}`
    );
    expect(avgTickMs).toBeLessThan(16);
  });
});

describe('9. v2.0 Beginner Balance, Tutorial Mode & Raw Terrain Export', () => {
  it('BEGINNER starts paused with 1100 supply and holds AI back during 75s grace (no MBTs, no FPV drones)', () => {
    const sim = createSimulation(baseConfig({ mode: 'SKIRMISH', difficulty: 'BEGINNER' }));
    const ctx = getCtx(sim);
    const snap0 = sim.getSnapshot();

    expect(snap0.paused).toBe(true);
    expect(snap0.economy.WEST.supply).toBe(1100);
    expect(DIFFICULTY_SUPPLY_MULT.BEGINNER).toBe(0.45);

    const eastTrenches0 = snap0.trenches.filter((t) => t.faction === 'EAST').length;
    const combatKinds = new Set(['BRADLEY', 'BMP3', 'LEOPARD_2A7V', 'T90']);
    const mbtKinds = new Set(['LEOPARD_2A7V', 'T90']);

    // Unpause and simulate 70s (< 75s grace period) at 20Hz = 1400 ticks
    sim.enqueueCommand({ type: 'TOGGLE_PAUSE' });
    for (let i = 0; i < 1400; i++) {
      sim.stepFixedTick();
      const s = ctx;
      expect(s.drones.some((d) => d.faction === 'EAST')).toBe(false);
    }

    const snapGrace = sim.getSnapshot();
    expect(snapGrace.timeSec).toBeCloseTo(70, 1);

    const eastSquads = snapGrace.squads.filter((sq) => sq.faction === 'EAST' && sq.aliveCount > 0);
    const eastCombatSquads = eastSquads.filter((sq) => sq.kind !== 'MEDEVAC_TEAM' && sq.kind !== 'ENGINEER_TEAM');
    const eastCombatVehs = snapGrace.vehicles.filter(
      (v) => v.faction === 'EAST' && v.alive && combatKinds.has(v.kind)
    );
    const eastTrenchesGrace = snapGrace.trenches.filter((t) => t.faction === 'EAST').length;

    // No aggressive flag rush / attack-move orders during 75s grace period
    expect(eastSquads.every((sq) => sq.order !== 'ATTACK_MOVE')).toBe(true);
    expect(eastCombatVehs.every((v) => v.order === 'IDLE')).toBe(true);
    // Caps & restrictions enforced (combat squads exclude MEDEVAC_TEAM & ENGINEER_TEAM)
    expect(eastCombatSquads.length).toBeLessThanOrEqual(4);
    expect(eastCombatVehs.length).toBeLessThanOrEqual(1);
    expect(snapGrace.vehicles.some((v) => v.faction === 'EAST' && mbtKinds.has(v.kind))).toBe(false);
    expect(snapGrace.drones.some((d) => d.faction === 'EAST')).toBe(false);
    expect(eastTrenchesGrace).toBe(eastTrenches0);

    // Push past 75s grace with massive AI supply -> STILL never builds MBTs or launches FPV drones
    ctx.economy.EAST.supply = 5000;
    ctx.economy.EAST.manpower = 500;
    for (let i = 0; i < 600; i++) {
      sim.stepFixedTick();
    }
    const snapLater = sim.getSnapshot();
    const eastFactory = snapLater.buildings.find((b) => b.faction === 'EAST' && b.kind === 'FACTORY');
    expect(snapLater.vehicles.some((v) => v.faction === 'EAST' && mbtKinds.has(v.kind))).toBe(false);
    expect(eastFactory?.productionQueue.some((q) => mbtKinds.has(q.unitKind)) ?? false).toBe(false);
    expect(snapLater.drones.some((d) => d.faction === 'EAST')).toBe(false);
    expect(
      snapLater.squads.filter(
        (sq) => sq.faction === 'EAST' && sq.aliveCount > 0 && sq.kind !== 'MEDEVAC_TEAM' && sq.kind !== 'ENGINEER_TEAM'
      ).length
    ).toBeLessThanOrEqual(4);
    expect(
      snapLater.vehicles.filter((v) => v.faction === 'EAST' && v.alive && combatKinds.has(v.kind)).length
    ).toBeLessThanOrEqual(1);
  });

  it('TUTORIAL starts with gentle training force, zero ticket bleed, never ends unfairly, zero AI rush/FPV', () => {
    const sim = createSimulation(baseConfig({ mode: 'TUTORIAL', difficulty: 'BEGINNER' }));
    const ctx = getCtx(sim);
    const snap0 = sim.getSnapshot();

    expect(snap0.paused).toBe(false);
    expect(snap0.economy.WEST.supply).toBe(1200);
    expect(snap0.economy.WEST.maxTickets).toBe(600);
    expect(snap0.economy.EAST.maxTickets).toBe(600);

    // West has full base + tutorial training squads + Bradley held IDLE
    const westKinds = new Set(snap0.squads.filter((sq) => sq.faction === 'WEST').map((sq) => sq.kind));
    expect(westKinds.has('RIFLE_SQUAD')).toBe(true);
    expect(westKinds.has('RECON_TEAM')).toBe(true);
    expect(westKinds.has('ENGINEER_TEAM')).toBe(true);
    expect(westKinds.has('MEDEVAC_TEAM')).toBe(true);
    const bradley = snap0.vehicles.find((v) => v.faction === 'WEST' && v.kind === 'BRADLEY');
    expect(bradley?.order).toBe('IDLE');
    const recon = snap0.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RECON_TEAM')!;
    const fpvTotal = recon.soldierIds.reduce((sum, id) => sum + (ctx.getSoldierById(id)?.fpvCharges ?? 0), 0);
    expect(fpvTotal).toBe(4);

    // East has gentle training force only (NO Factory/Research/Medic Tent, NO vehicles, 4+2 riflemen @ 65 HP)
    const eastBldgs = new Set(snap0.buildings.filter((b) => b.faction === 'EAST').map((b) => b.kind));
    expect(eastBldgs.has('HQ')).toBe(true);
    expect(eastBldgs.has('BARRACKS')).toBe(true);
    expect(eastBldgs.has('FACTORY')).toBe(false);
    expect(eastBldgs.has('RESEARCH')).toBe(false);
    expect(eastBldgs.has('MEDIC_TENT')).toBe(false);
    expect(snap0.vehicles.filter((v) => v.faction === 'EAST').length).toBe(0);
    const eastSoldiers = snap0.soldiers.filter((s) => s.faction === 'EAST' && s.alive);
    expect(eastSoldiers.length).toBe(6);
    expect(eastSoldiers.every((s) => s.maxHp === 65 && s.hp === 65)).toBe(true);
    const eastSquads0 = snap0.squads.filter((sq) => sq.faction === 'EAST');
    expect(eastSquads0.every((sq) => sq.order === 'IDLE' && sq.drill === 'DEFAULT')).toBe(true);

    // Force all flags to EAST (worst-case ticket bleed check) & step 80s (1600 ticks)
    for (const f of ctx.flags) {
      f.owner = 'EAST';
      f.captureProgress = -1;
    }
    for (let i = 0; i < 1600; i++) {
      sim.stepFixedTick();
    }

    const snapAfter = sim.getSnapshot();
    expect(snapAfter.economy.WEST.tickets).toBe(600);
    expect(snapAfter.economy.EAST.tickets).toBe(600);
    expect(snapAfter.winner).toBeNull();
    expect(snapAfter.drones.some((d) => d.faction === 'EAST')).toBe(false);
    expect(snapAfter.vehicles.filter((v) => v.faction === 'EAST').length).toBe(0);
    expect(snapAfter.squads.filter((sq) => sq.faction === 'EAST').every((sq) => sq.order === 'IDLE')).toBe(true);
  });

  it('sim.getTerrainArrays() returns 256x256 Float32Array & Uint8Array matching getWorldHeightAt()', () => {
    const sim = createSimulation(baseConfig({ mode: 'SKIRMISH', difficulty: 'NORMAL' }));
    const { heights, surface } = sim.getTerrainArrays();

    expect(heights).toBeInstanceOf(Float32Array);
    expect(surface).toBeInstanceOf(Uint8Array);
    expect(heights.length).toBe(GRID_SIZE * GRID_SIZE);
    expect(heights.length).toBe(256 * 256);
    expect(surface.length).toBe(GRID_SIZE * GRID_SIZE);
    expect(surface.length).toBe(256 * 256);

    const coords: Array<[number, number]> = [
      [0, 0],
      [64, 64],
      [128, 128],
      [160, 190],
      [255, 255],
      [42, 200],
    ];
    for (const [gx, gz] of coords) {
      const wx = (gx + 0.5) * CELL_SIZE;
      const wz = (gz + 0.5) * CELL_SIZE;
      expect(heights[gz * GRID_SIZE + gx]).toBeCloseTo(sim.getWorldHeightAt(wx, wz), 5);
    }

    // Verify dynamic terrain mutation (carving a trench) is reflected in getTerrainArrays()
    const gx = Math.floor(137 / CELL_SIZE);
    const gz = Math.floor(220 / CELL_SIZE);
    const wx = (gx + 0.5) * CELL_SIZE;
    const wz = (gz + 0.5) * CELL_SIZE;
    const beforeH = heights[gz * GRID_SIZE + gx];
    sim.enqueueCommand({
      type: 'DIG_TRENCH',
      faction: 'WEST',
      points: [
        { x: wx - 8, z: wz },
        { x: wx + 8, z: wz },
      ],
      shape: 'STRAIGHT',
      trenchType: 'FIRE',
      facingX: 0,
      facingZ: 1,
      instant: true,
    });
    sim.stepFixedTick();
    const after = sim.getTerrainArrays();
    expect(after.heights[gz * GRID_SIZE + gx]).toBeLessThan(beforeH - 0.5);
    expect(after.heights[gz * GRID_SIZE + gx]).toBeCloseTo(sim.getWorldHeightAt(wx, wz), 5);
  });
});

describe('10. v3.0 Artillery Strike, Impacts, Tracers & Radio Feed', () => {
  it('CALL_ARTILLERY deducts 180 supply in Skirmish, sets 35s cooldown, emits ARTILLERY radio + feed + ARTILLERY_INCOMING, fires 5 shells creating craters & damaging enemies', () => {
    const sim = createSimulation(baseConfig({ mode: 'SKIRMISH', difficulty: 'NORMAL' }));
    const ctx = getCtx(sim);

    // Clear initial queues
    sim.drainAudioEvents();
    sim.drainRadioEvents();

    const targetX = 200;
    const targetZ = 310;

    // Position enemy riflemen right inside the target zone
    const enemySoldiers = ctx.soldiers.filter((s) => s.faction === 'EAST' && s.alive).slice(0, 6);
    enemySoldiers.forEach((s, i) => {
      s.x = targetX + (i % 3) * 1.8 - 1.8;
      s.z = targetZ + Math.floor(i / 3) * 1.8 - 0.9;
      s.y = ctx.world.getHeightAt(s.x, s.z);
      s.inTrenchId = null;
      s.inBuildingId = null;
      s.hp = 100;
      s.downed = false;
    });

    const supplyBefore = ctx.economy.WEST.supply;
    const cratersBefore = sim.getSnapshot().craters.length;
    const feedBefore = sim.getSnapshot().combatFeed.length;

    sim.enqueueCommand({ type: 'CALL_ARTILLERY', faction: 'WEST', x: targetX, z: targetZ });
    sim.stepFixedTick();

    const snapCall = sim.getSnapshot();
    const spent = supplyBefore - snapCall.economy.WEST.supply;
    expect(spent).toBeGreaterThanOrEqual(ARTILLERY_COST - 1);
    expect(spent).toBeLessThanOrEqual(ARTILLERY_COST);
    expect(ARTILLERY_COST).toBe(180);
    expect(ARTILLERY_COOLDOWN_SEC).toBe(35);
    expect(snapCall.artilleryCooldown).toBeGreaterThan(34.5);
    expect(snapCall.artilleryCooldown).toBeLessThanOrEqual(35);
    expect(snapCall.artilleryStrikes.length).toBe(1);
    expect(snapCall.artilleryStrikes[0].shellsRemaining).toBe(ARTILLERY_SHELLS);
    expect(ARTILLERY_SHELLS).toBe(5);
    expect(snapCall.artilleryStrikes[0].radius).toBe(ARTILLERY_RADIUS);

    const callRadios = sim.drainRadioEvents();
    expect(callRadios.some((r) => r.cue === 'ARTILLERY' && r.faction === 'WEST')).toBe(true);
    expect(snapCall.combatFeed.length).toBeGreaterThan(feedBefore);
    expect(snapCall.combatFeed.some((f) => f.kind === 'ARTILLERY')).toBe(true);

    // Step through the strike (~6.5s = 130 ticks) and monitor ARTILLERY_INCOMING + shell explosions
    let incomingCount = 0;
    let incomingEtaSeen: number | null = null;
    let explosionCount = 0;
    for (let i = 0; i < 140; i++) {
      sim.stepFixedTick();
      const s = sim.getSnapshot();
      const audioEvs = sim.drainAudioEvents();
      for (const ev of audioEvs) {
        if (ev.kind === 'ARTILLERY_INCOMING') {
          incomingCount += 1;
          incomingEtaSeen = s.artilleryStrikes[0]?.etaSec ?? null;
        } else if (ev.kind === 'EXPLOSION' && Math.hypot(ev.x - targetX, ev.z - targetZ) <= ARTILLERY_RADIUS + 4) {
          explosionCount += 1;
        }
      }
    }

    const snapDone = sim.getSnapshot();
    expect(incomingCount).toBe(1);
    expect(incomingEtaSeen).not.toBeNull();
    expect(incomingEtaSeen!).toBeLessThanOrEqual(1.55);
    expect(explosionCount).toBe(5);
    expect(snapDone.artilleryStrikes.length).toBe(0);
    expect(snapDone.craters.length).toBeGreaterThanOrEqual(cratersBefore + 5);
    expect(enemySoldiers.some((s) => !s.alive || s.downed || s.hp < 100)).toBe(true);

    // Verify rejected while on cooldown
    const supplyAfterStrike = ctx.economy.WEST.supply;
    sim.enqueueCommand({ type: 'CALL_ARTILLERY', faction: 'WEST', x: targetX, z: targetZ });
    sim.stepFixedTick();
    expect(sim.getSnapshot().artilleryStrikes.length).toBe(0);
    expect(ctx.economy.WEST.supply).toBeGreaterThanOrEqual(supplyAfterStrike);
  });

  it('ballistics emits DIRT and SPARK impacts with punchy tracer TTLs (>= 0.22s)', () => {
    const sim = createSimulation(baseConfig({ mode: 'SKIRMISH', difficulty: 'NORMAL' }));
    const ctx = getCtx(sim);

    // Clear queues/arrays
    ctx.projectiles.length = 0;
    ctx.impacts.length = 0;

    // 1. Infantry firefight across clear open valley -> longer BULLET/MG tracers + DIRT impact on misses/explosions
    const westSquad = ctx.squads.find((sq) => sq.faction === 'WEST' && sq.kind === 'RIFLE_SQUAD')!;
    const eastSquad = ctx.squads.find((sq) => sq.faction === 'EAST' && sq.kind === 'RIFLE_SQUAD')!;
    const westSoldiers = westSquad.soldierIds.map((id) => ctx.getSoldierById(id)!);
    const eastSoldiers = eastSquad.soldierIds.map((id) => ctx.getSoldierById(id)!);

    westSoldiers.forEach((s, i) => {
      s.x = 120 + (i % 3) * 1.4;
      s.z = 235 + Math.floor(i / 3) * 1.4;
      s.y = ctx.world.getHeightAt(s.x, s.z);
      s.fireCooldown = 0;
      s.suppression = 0;
      s.jammed = false;
      s.rescueState = 'NONE';
    });
    eastSoldiers.forEach((s, i) => {
      s.x = 148 + (i % 3) * 1.4;
      s.z = 235 + Math.floor(i / 3) * 1.4;
      s.y = ctx.world.getHeightAt(s.x, s.z);
      s.suppression = 0;
      s.posture = 'STAND';
    });

    for (let round = 0; round < 6; round++) {
      for (const s of westSoldiers) {
        s.fireCooldown = 0;
        s.jammed = false;
        stepSoldierCombat(ctx, s, 0.05);
      }
    }

    expect(ctx.projectiles.length).toBeGreaterThan(0);
    for (const p of ctx.projectiles) {
      expect(p.maxTtl).toBeGreaterThanOrEqual(0.22);
      expect(p.ttl).toBeGreaterThanOrEqual(0.22);
    }
    expect(ctx.impacts.some((imp) => imp.kind === 'DIRT')).toBe(true);

    // 2. Vehicle vs Vehicle armor hit -> AUTOCANNON / SHELL tracer >= 0.34s + SPARK impact
    const westVeh = ctx.vehicles.find((v) => v.faction === 'WEST' && v.kind === 'BRADLEY')!;
    const eastVeh = ctx.vehicles.find((v) => v.faction === 'EAST' && v.kind === 'BMP3')!;
    westVeh.x = 120;
    westVeh.z = 248;
    westVeh.y = ctx.world.getHeightAt(120, 248);
    eastVeh.x = 152;
    eastVeh.z = 248;
    eastVeh.y = ctx.world.getHeightAt(152, 248);
    westVeh.turretFacing = Math.atan2(eastVeh.x - westVeh.x, eastVeh.z - westVeh.z);
    westVeh.fireCooldown = 0;
    westVeh.ammo = 20;

    ctx.projectiles.length = 0;
    ctx.impacts.length = 0;
    stepVehicleCombat(ctx, westVeh, 0.05);

    expect(ctx.projectiles.length).toBeGreaterThan(0);
    expect(ctx.projectiles.some((p) => p.kind === 'AUTOCANNON' && p.maxTtl >= 0.34)).toBe(true);
    expect(ctx.impacts.some((imp) => imp.kind === 'SPARK')).toBe(true);
  });
});

describe('11. AAA Phase 1 Roadbed Grading, Grounding, Kinematics, Buildings & Corpses', () => {
  it('grades full 3.65m carriageway flat at 1.0 blend, grades Flag B plaza flat, and marks dirty chunks on craters/trenches', () => {
    const world = createWorldEngine(20261215);
    expect(ROAD_HALF_WIDTH).toBe(3.65);

    // Check perpendicular cross-section flatness across main E-W road along sloped valley (seg (98,190)->(146,194))
    const seg1Dx = 146 - 98;
    const seg1Dz = 194 - 190;
    const seg1Len = Math.hypot(seg1Dx, seg1Dz);
    const n1x = -seg1Dz / seg1Len;
    const n1z = seg1Dx / seg1Len;
    const cx = 120;
    const cz = 190 + ((120 - 98) / seg1Dx) * seg1Dz;
    const hCenter = world.getHeightAt(cx, cz);
    const hLeft = world.getHeightAt(cx + n1x * 3.0, cz + n1z * 3.0);
    const hRight = world.getHeightAt(cx - n1x * 3.0, cz - n1z * 3.0);
    expect(Math.abs(hLeft - hCenter)).toBeLessThan(0.02);
    expect(Math.abs(hRight - hCenter)).toBeLessThan(0.02);

    // Check perpendicular cross-section flatness along N-S spur road (seg (191,162)->(186,134))
    const seg2Dx = 186 - 191;
    const seg2Dz = 134 - 162;
    const seg2Len = Math.hypot(seg2Dx, seg2Dz);
    const n2x = -seg2Dz / seg2Len;
    const n2z = seg2Dx / seg2Len;
    const sz = 148;
    const sx = 191 + ((148 - 162) / seg2Dz) * seg2Dx;
    const shCenter = world.getHeightAt(sx, sz);
    const shLeft = world.getHeightAt(sx + n2x * 3.0, sz + n2z * 3.0);
    const shRight = world.getHeightAt(sx - n2x * 3.0, sz - n2z * 3.0);
    expect(Math.abs(shLeft - shCenter)).toBeLessThan(0.02);
    expect(Math.abs(shRight - shCenter)).toBeLessThan(0.02);

    // Flag B crossroads center (192, 192) graded as a flat plaza (radius ~10.5m)
    const plazaCenterY = world.getHeightAt(192, 192);
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      for (const r of [3.5, 7.0, 9.5]) {
        const py = world.getHeightAt(192 + Math.cos(ang) * r, 192 + Math.sin(ang) * r);
        expect(Math.abs(py - plazaCenterY)).toBeLessThan(0.01);
      }
    }

    // Dirty chunks flush cleanly and re-flag on craters and trenches
    world.consumeDirtyChunks();
    world.addCrater(140, 192, 3.2, 0.7);
    expect(world.consumeDirtyChunks().length).toBeGreaterThan(0);

    world.planAndCarveTrench('WEST', [{ x: 110, z: 230 }, { x: 122, z: 230 }], 'STRAIGHT', 'FIRE', 0, 1, true);
    expect(world.consumeDirtyChunks().length).toBeGreaterThan(0);
  });

  it('refreshes soldier.y after separation, crater deformation under stationary unit, and matches slot.worldY when garrisoned', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);
    const sq = ctx.squads.find((s) => s.faction === 'WEST' && s.kind === 'RIFLE_SQUAD')!;
    const sA = ctx.getSoldierById(sq.soldierIds[0])!;
    const sB = ctx.getSoldierById(sq.soldierIds[1])!;

    // 1. Stationary soldier on sloped ridge: crater beneath -> y updates on next tick even with path.length === 0
    sA.path = [];
    sA.targetPos = null;
    sA.inBuildingId = null;
    sA.x = 166;
    sA.z = 240;
    sA.y = ctx.world.getHeightAt(sA.x, sA.z);
    const yBeforeCrater = sA.y;
    ctx.world.addCrater(sA.x, sA.z, 3.5, 1.1);
    const expectedCraterY = ctx.world.getHeightAt(sA.x, sA.z);
    expect(expectedCraterY).toBeLessThan(yBeforeCrater - 0.5);
    stepSoldierMovement(ctx, sA, 0.05);
    expect(sA.y).toBeCloseTo(expectedCraterY, 5);

    // 2. Overlapping allies on ridge slope: soft separation moves sA/sB AND refreshes y accurately
    sA.x = 160;
    sA.z = 165;
    sB.x = 160.2;
    sB.z = 165.1;
    sA.path = [];
    sB.path = [];
    sA.vx = 0;
    sA.vz = 0;
    sB.vx = 0;
    sB.vz = 0;
    for (let i = 0; i < 6; i++) {
      stepSoldierMovement(ctx, sA, 0.05);
      stepSoldierMovement(ctx, sB, 0.05);
    }
    expect(Math.hypot(sA.x - sB.x, sA.z - sB.z)).toBeGreaterThan(0.25);
    expect(sA.y).toBeCloseTo(ctx.world.getHeightAt(sA.x, sA.z), 5);
    expect(sB.y).toBeCloseTo(ctx.world.getHeightAt(sB.x, sB.z), 5);

    // 3. Garrisoned soldier on top floor snaps y to slot.worldY and returns to ground on EXIT_GARRISON
    // Keep EAST forces away so sA isn't shot down mid-entry during the 6 ticks
    for (const enemy of ctx.soldiers) {
      if (enemy.faction === 'EAST') {
        enemy.x = 340;
        enemy.z = 340;
      }
    }
    for (const ev of ctx.vehicles) {
      if (ev.faction === 'EAST') {
        ev.x = 340;
        ev.z = 340;
      }
    }
    const rathaus = ctx.world.getBuildingById(2)!; // 3 floors, flat_parapet
    const topFloor = rathaus.floors - 1;
    sim.enqueueCommand({ type: 'GARRISON', squadIds: [sq.id], buildingId: rathaus.id, floor: topFloor });
    sA.x = rathaus.x;
    sA.z = rathaus.z;
    sA.inBuildingId = null;
    sA.vx = 0;
    sA.vz = 0;
    sA.speed = 0;
    for (let i = 0; i < 8; i++) sim.stepFixedTick();
    expect(sA.inBuildingId).toBe(rathaus.id);
    const slot = rathaus.windows.find((w) => w.occupantId === sA.id)!;
    expect(slot).toBeDefined();
    expect(slot.worldY).toBeCloseTo(rathaus.y + slot.floor * BUILDING_FLOOR_HEIGHT, 5);
    expect(sA.y).toBeCloseTo(slot.worldY, 5);
    expect(sA.speed).toBe(0);

    sim.enqueueCommand({ type: 'EXIT_GARRISON', squadIds: [sq.id] });
    sim.stepFixedTick();
    expect(sA.inBuildingId).toBeNull();
    expect(sA.y).toBeCloseTo(ctx.world.getHeightAt(sA.x, sA.z), 4);
  });

  it('smoothly accelerates/decelerates, turns smoothly, and gives medics speed > 0 during rescue', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);
    const sq = ctx.squads.find((s) => s.faction === 'WEST' && s.kind === 'RIFLE_SQUAD')!;
    const s = ctx.getSoldierById(sq.soldierIds[0])!;

    // Isolate soldier in open field, facing West (-PI/2), ordered East (+PI/2)
    for (const other of ctx.soldiers) {
      if (other.id !== s.id) {
        other.x = 20;
        other.z = 20;
      }
    }
    s.x = 100;
    s.z = 240;
    s.y = ctx.world.getHeightAt(s.x, s.z);
    s.vx = 0;
    s.vz = 0;
    s.speed = 0;
    s.facing = -Math.PI * 0.5;
    s.posture = 'STAND';
    s.suppression = 0;
    s.path = [{ x: 130, z: 240 }];
    s.targetPos = { x: 130, z: 240 };

    // Tick 1: smooth acceleration (14 m/s^2 * 0.05s = 0.7 m/s < full 4.1 m/s) AND bounded turn (<= 10 rad/s * 0.05 = 0.5 rad)
    stepSoldierMovement(ctx, s, 0.05);
    expect(s.speed).toBeGreaterThan(0.5);
    expect(s.speed).toBeLessThan(UNIT_SPECS.RIFLE_SQUAD.speed * 0.5);
    const deltaAfterTick1 = Math.abs(Math.atan2(Math.sin(s.facing - (-Math.PI * 0.5)), Math.cos(s.facing - (-Math.PI * 0.5))));
    expect(deltaAfterTick1).toBeGreaterThan(0.35);
    expect(deltaAfterTick1).toBeLessThanOrEqual(0.55);

    // After 8 ticks (~0.4s), should reach full cruise speed
    for (let i = 0; i < 8; i++) stepSoldierMovement(ctx, s, 0.05);
    expect(s.speed).toBeGreaterThan(UNIT_SPECS.RIFLE_SQUAD.speed * 0.9);

    // Clear path -> smooth deceleration (18 m/s^2 * 0.05s = 0.9 m/s reduction per tick, not instant 0!)
    const cruiseSpeed = s.speed;
    s.path = [];
    s.targetPos = null;
    stepSoldierMovement(ctx, s, 0.05);
    expect(s.speed).toBeGreaterThan(0.5);
    expect(s.speed).toBeLessThan(cruiseSpeed - 0.5);
    for (let i = 0; i < 8; i++) stepSoldierMovement(ctx, s, 0.05);
    expect(s.speed).toBe(0);

    // Medic moving to casualty writes speed > 0 & vx/vz smoothly
    const medSq = ctx.squads.find((q) => q.faction === 'WEST' && q.kind === 'MEDEVAC_TEAM')!;
    const [medicA, medicB] = medSq.soldierIds.map((id) => ctx.getSoldierById(id)!);
    const cas = ctx.soldiers.find((sol) => sol.faction === 'WEST' && sol.squadId !== medSq.id && sol.id !== s.id)!;
    cas.x = 135;
    cas.z = 215;
    cas.y = ctx.world.getHeightAt(cas.x, cas.z);
    cas.inContact = false;
    cas.suppression = 0;
    downOrKillSoldier(ctx, cas, 'EAST', null, null, false);
    medicA.x = 115;
    medicA.z = 215;
    medicB.x = 115;
    medicB.z = 217;
    medicA.vx = 0;
    medicA.vz = 0;
    medicA.speed = 0;
    medicB.vx = 0;
    medicB.vz = 0;
    medicB.speed = 0;

    for (let i = 0; i < 6; i++) stepMedicRescue(ctx, 0.05);
    expect(medicA.rescueState).toBe('MOVING_TO_CASUALTY');
    expect(medicA.speed).toBeGreaterThan(1.5);
    expect(Math.hypot(medicA.vx, medicA.vz)).toBeCloseTo(medicA.speed, 4);
    expect(medicB.speed).toBeGreaterThan(1.5);
  });

  it('persists dead corpses for 14s (excluded from combat/counts/healing) and purges them after 14s', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);

    const westSq = ctx.squads.find((q) => q.faction === 'WEST' && q.kind === 'RIFLE_SQUAD')!;
    const victim = ctx.getSoldierById(westSq.soldierIds[0])!;
    const aliveBefore = sim.getSnapshot().stats.aliveSoldiers;
    const sqAliveBefore = westSq.aliveCount;

    // Place victim near Flag B and kill instantly
    const flagB = ctx.flags.find((f) => f.id === 'B')!;
    victim.x = flagB.x;
    victim.z = flagB.z;
    victim.y = ctx.world.getHeightAt(victim.x, victim.z);
    downOrKillSoldier(ctx, victim, 'EAST', null, null, true);

    expect(victim.alive).toBe(false);
    expect(victim.downed).toBe(false);
    expect(victim.deathTimer).toBe(14.0);
    expect(victim.vx).toBe(0);
    expect(victim.vz).toBe(0);
    expect(victim.speed).toBe(0);
    expect(westSq.aliveCount).toBe(sqAliveBefore - 1);

    const snapDead = sim.getSnapshot();
    expect(snapDead.stats.aliveSoldiers).toBe(aliveBefore - 1);
    // Corpse remains visible in snapshot.soldiers while deathTimer > 0
    const snapCorpse = snapDead.soldiers.find((sol) => sol.id === victim.id);
    expect(snapCorpse).toBeDefined();
    expect(snapCorpse!.alive).toBe(false);
    expect(snapCorpse!.deathTimer).toBeGreaterThan(13.5);

    // Move all living soldiers away from Flag B & Medic Tent; verify corpse does NOT capture flag or get healed
    for (const sol of ctx.soldiers) {
      if (sol.alive) {
        sol.x = sol.faction === 'WEST' ? 40 : 340;
        sol.z = 192;
      }
    }
    const tent = ctx.buildings.find((b) => b.faction === 'WEST' && b.kind === 'MEDIC_TENT')!;
    victim.x = tent.x;
    victim.z = tent.z;
    tent.healTimer = 0;

    // Step 10 seconds (200 ticks): corpse still present with ~4s remaining, still dead (not healed)
    for (let i = 0; i < 200; i++) sim.stepFixedTick();
    expect(victim.alive).toBe(false);
    expect(victim.deathTimer).toBeCloseTo(4.0, 1);
    expect(sim.getSnapshot().soldiers.some((sol) => sol.id === victim.id)).toBe(true);

    // Step another 5 seconds (100 ticks -> 15s total > 14s): corpse purged from sim & snapshot!
    for (let i = 0; i < 100; i++) sim.stepFixedTick();
    expect(ctx.soldiers.some((sol) => sol.id === victim.id)).toBe(false);
    expect(sim.getSnapshot().soldiers.some((sol) => sol.id === victim.id)).toBe(false);
    expect(westSq.soldierIds.includes(victim.id)).toBe(false);
  });

  it('enforces BUILDING_FLOOR_HEIGHT === 3.0, landmarkKind, roofType split, slot.worldY, and legacy save backfill', () => {
    expect(BUILDING_FLOOR_HEIGHT).toBe(3.0);

    const sim = createSimulation(baseConfig());
    const world = sim.getWorldEngine();
    const buildings = world.getWorldBuildings();
    expect(buildings.length).toBe(10);

    const expectedLandmarks: Record<number, { kind: string; roof: 'flat_parapet' | 'pitched_dormer' }> = {
      1: { kind: 'CHURCH', roof: 'pitched_dormer' },
      2: { kind: 'TOWNHALL', roof: 'flat_parapet' },
      3: { kind: 'INN', roof: 'pitched_dormer' },
      4: { kind: 'BAKERY', roof: 'pitched_dormer' },
      5: { kind: 'FARMHOUSE', roof: 'pitched_dormer' },
      6: { kind: 'BARN', roof: 'pitched_dormer' },
      7: { kind: 'FORESTER', roof: 'pitched_dormer' },
      8: { kind: 'WATCHTOWER', roof: 'flat_parapet' },
      9: { kind: 'MILL', roof: 'pitched_dormer' },
      10: { kind: 'GRANARY', roof: 'flat_parapet' },
    };

    for (const b of buildings) {
      const exp = expectedLandmarks[b.id];
      expect(exp).toBeDefined();
      expect(b.landmarkKind).toBe(exp.kind);
      expect(b.roofType).toBe(exp.roof);
      for (const slot of b.windows) {
        expect(slot.worldY).toBeCloseTo(b.y + slot.floor * 3.0, 5);
        expect(slot.isRoof).toBe(slot.floor === b.floors - 1);
      }
    }

    // Legacy save backfill check (strip new fields from serialized JSON and verify loadSave backfills cleanly)
    const save = sim.serializeSave('LEGACY_CHECK');
    const legacy = JSON.parse(JSON.stringify(save));
    for (const s of legacy.simState.soldiers) {
      delete s.vx;
      delete s.vz;
      delete s.speed;
      delete s.turnVel;
      delete s.deathTimer;
    }
    for (const b of legacy.simState.entities.buildings.buildings) {
      delete b.roofType;
      delete b.landmarkKind;
    }
    const sim2 = createSimulation(baseConfig({ seed: 777 }));
    sim2.loadSave(legacy);
    const snap2 = sim2.getSnapshot();
    expect(snap2.soldiers.every((s) => s.vx === 0 && s.vz === 0 && s.speed === 0 && s.turnVel === 0 && s.deathTimer === 0)).toBe(true);
    expect(snap2.worldBuildings.find((b) => b.id === 2)?.roofType).toBe('flat_parapet');
    expect(snap2.worldBuildings.find((b) => b.id === 1)?.landmarkKind).toBe('CHURCH');
  });
});

describe('12. Sim-Perf Decals, Coalesced Rebuilds & Read-Only Snapshot', () => {
  it('emits a SCORCH decal for autocannon hits (craterDepth <= 0.15) without dirtying terrain chunks or rebuilding navgrid', () => {
    const sim = createSimulation(baseConfig());
    const ctx = getCtx(sim);
    const world = sim.getWorldEngine() as WorldEngine;

    // Clear initial chunks, craters, and decals
    sim.consumeDirtyChunks();
    sim.drainImpactDecals();
    const cratersBefore = world.getCraters().length;
    const rebuildsBefore = world.dynamicRebuildCount;
    const x = 140;
    const z = 250;
    const hBefore = sim.getWorldHeightAt(x, z);

    applyExplosion(ctx, x, z, 2.8, 28, 'FRAG', 'WEST', null, null, false, 0.12);
    expect(world.getCraters().length).toBe(cratersBefore);
    expect(sim.getWorldHeightAt(x, z)).toBe(hBefore);
    expect(sim.consumeDirtyChunks()).toEqual([]);
    expect(world.flushDynamicStructures()).toBe(false);
    expect(world.dynamicRebuildCount).toBe(rebuildsBefore);

    const decals = sim.drainImpactDecals();
    expect(decals.length).toBe(1);
    expect(decals[0].kind).toBe('SCORCH');
    expect(decals[0].x).toBe(x);
    expect(decals[0].z).toBe(z);
    expect(decals[0].radius).toBeGreaterThan(0);
    expect(sim.drainImpactDecals()).toEqual([]);

    // Confirm heavy impact (> 0.15) still carves crater AND emits CRATER decal
    applyExplosion(ctx, x + 20, z, 5.0, 120, 'SHELL', 'WEST', null, null, false, 0.52);
    expect(world.getCraters().length).toBe(cratersBefore + 1);
    const heavyDecals = sim.drainImpactDecals();
    expect(heavyDecals.length).toBe(1);
    expect(heavyDecals[0].kind).toBe('CRATER');
    expect(sim.consumeDirtyChunks().length).toBeGreaterThan(0);
  });

  it('coalesces multiple heavy craters in one tick into exactly 1 rebuildDynamicStructures flush', () => {
    const sim = createSimulation(baseConfig());
    const world = sim.getWorldEngine() as WorldEngine;
    const ctx = getCtx(sim);

    // Silence any AI-driven terrain edits during this single tick
    ctx.soldiers.forEach((s) => {
      s.alive = false;
      s.deathTimer = 0;
    });
    ctx.vehicles.forEach((v) => {
      v.alive = false;
    });

    const rebuildsBefore = world.dynamicRebuildCount;
    world.addCrater(120, 230, 3.0, 0.6);
    world.addCrater(130, 235, 3.2, 0.7);
    world.addCrater(140, 240, 3.5, 0.8);
    expect(world.dynamicRebuildCount).toBe(rebuildsBefore); // deferred until end of tick

    sim.stepFixedTick();
    expect(world.dynamicRebuildCount).toBe(rebuildsBefore + 1);

    const lastBounds = world.getLastDirtyStructureBounds();
    expect(lastBounds).not.toBeNull();
    expect(lastBounds!.minX).toBeLessThan(120);
    expect(lastBounds!.maxX).toBeGreaterThan(140);
  });

  it('keeps getSnapshot() read-only across repeated calls while consumeDirtyChunks() returns dirty chunks accurately', () => {
    const sim = createSimulation(baseConfig());
    const world = sim.getWorldEngine() as WorldEngine;

    // Drain initial full-map dirty chunks
    const initialChunks = sim.consumeDirtyChunks();
    expect(initialChunks.length).toBeGreaterThan(0);
    expect(sim.consumeDirtyChunks()).toEqual([]);

    // Dirty a localized region with a crater
    world.addCrater(140, 192, 3.2, 0.7);

    // Calling getSnapshot() twice must NOT consume or drop dirty chunks
    const snap1 = sim.getSnapshot();
    const snap2 = sim.getSnapshot();
    expect(snap1.dirtyChunkIndices).toEqual([]);
    expect(snap2.dirtyChunkIndices).toEqual([]);
    expect(sim.getActiveFpvDroneId()).toBe(snap1.activeFpvDroneId);

    const consumed = sim.consumeDirtyChunks();
    expect(consumed.length).toBeGreaterThan(0);
    expect(world.getLastDirtyChunkBounds()).not.toBeNull();
    expect(sim.consumeDirtyChunks()).toEqual([]);
  });
});




