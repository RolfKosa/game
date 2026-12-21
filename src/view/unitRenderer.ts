import * as THREE from 'three';
import { FPV_LORRY_JAM_RADIUS } from '../sim/constants';
import type {
  DroneState,
  ExplosionEvent,
  Faction,
  ImpactEvent,
  InfantryUnitKind,
  RenderSnapshot,
  SmokeCloud,
  SoldierState,
  SquadState,
  VehicleState,
} from '../sim/types';
import { ModelLibrary } from './modelLibrary';
import { createContactShadowTexture } from './textures';

const MAX_SOLDIERS = 512;
const MAX_STRETCHERS = 48;
const MAX_TRACERS = 512;
const MAX_MUZZLES = 192;
const MAX_IMPACTS = 128;
const MAX_SMOKES = 360;
const MAX_EXPLOSIONS = 96;
const MAX_ROPE_SEGS = 96;
const MAX_TRAIL_SEGS = 256;
const MAX_SELECT_RINGS = 128;

const SOLDIER_SCALE = 1.25;

interface VehicleVisual {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  usingGlb: boolean;
  turret?: THREE.Object3D;
  boom?: THREE.Object3D;
  stick?: THREE.Object3D;
  crateMeshes?: THREE.Object3D[];
  jamRing?: THREE.Mesh;
  selectRing: THREE.Mesh;
  hpFill: THREE.Mesh;
  hpBg: THREE.Mesh;
  trackWarn: THREE.Mesh;
  smokeAcc: number;
}

interface DroneVisual {
  group: THREE.Group;
  rotors: THREE.Object3D[];
  trail: { x: number; y: number; z: number }[];
}

interface SquadBadge {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  sig: string;
}

interface LocalPuff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  dark: boolean;
}

function getSquadSymbol(kind: InfantryUnitKind): string {
  switch (kind) {
    case 'RIFLE_SQUAD':
      return '×';
    case 'MG_TEAM':
      return '═';
    case 'AT_TEAM':
      return '▲';
    case 'RECON_TEAM':
      return '◆';
    case 'ENGINEER_TEAM':
      return '⚒';
    case 'MEDEVAC_TEAM':
      return '+';
  }
}

function getSquadShortLabel(kind: InfantryUnitKind): string {
  switch (kind) {
    case 'RIFLE_SQUAD':
      return 'JÄGER';
    case 'MG_TEAM':
      return 'MG';
    case 'AT_TEAM':
      return 'PZA';
    case 'RECON_TEAM':
      return 'AUFKL';
    case 'ENGINEER_TEAM':
      return 'PIO';
    case 'MEDEVAC_TEAM':
      return 'SAN';
  }
}

export class UnitRenderer {
  public readonly group = new THREE.Group();

  private readonly modelLibrary = new ModelLibrary(true);
  private appliedModelVersion = -1;

  // Instanced soldiers (material.color = 0xffffff when using setColorAt!)
  private readonly torsoInst: THREE.InstancedMesh;
  private readonly headInst: THREE.InstancedMesh;
  private readonly helmetInst: THREE.InstancedMesh;
  private readonly legLeftInst: THREE.InstancedMesh;
  private readonly legRightInst: THREE.InstancedMesh;
  private readonly gunInst: THREE.InstancedMesh;
  private readonly markerInst: THREE.InstancedMesh;
  private readonly shoulderInst: THREE.InstancedMesh;
  private readonly medicPackInst: THREE.InstancedMesh;
  private readonly antennaInst: THREE.InstancedMesh;
  private readonly contactShadowInst: THREE.InstancedMesh;

  // Instanced stretchers (canvas bed + twin poles)
  private readonly stretcherBedInst: THREE.InstancedMesh;
  private readonly stretcherPoleInst: THREE.InstancedMesh;

  // Taut rescue rope lineSegments
  private readonly ropeGeo: THREE.BufferGeometry;
  private readonly ropePos: Float32Array;
  private readonly ropeLines: THREE.LineSegments;

  // Selection & downed rings
  private readonly selectRingInst: THREE.InstancedMesh;
  private readonly downedRingInst: THREE.InstancedMesh;

  // Tracers, muzzle flashes, impacts, smoke, explosions (STRICTLY castShadow = false!)
  private readonly tracerInst: THREE.InstancedMesh;
  private readonly muzzleFlashInst: THREE.InstancedMesh;
  private readonly impactDirtInst: THREE.InstancedMesh;
  private readonly impactSparkInst: THREE.InstancedMesh;
  private readonly smokeInst: THREE.InstancedMesh;
  private readonly expCoreInst: THREE.InstancedMesh;
  private readonly expOuterInst: THREE.InstancedMesh;
  private readonly expRingInst: THREE.InstancedMesh;

  // Drone trails
  private readonly trailGeo: THREE.BufferGeometry;
  private readonly trailPos: Float32Array;
  private readonly trailLines: THREE.LineSegments;

  // Keyed groups
  private readonly vehiclesGroup = new THREE.Group();
  private readonly dronesGroup = new THREE.Group();
  private readonly badgesGroup = new THREE.Group();

  private readonly vehicleVisuals = new Map<number, VehicleVisual>();
  private readonly droneVisuals = new Map<number, DroneVisual>();
  private readonly squadBadges = new Map<number, SquadBadge>();
  private readonly localPuffs: LocalPuff[] = [];

  private readonly contactShadowTex = createContactShadowTexture();
  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly tempVecA = new THREE.Vector3();
  private readonly tempVecB = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly tempQuat = new THREE.Quaternion();

  private animTime = 0;
  private shakeStrength = 0;
  private lastExpIds = new Set<number>();

  constructor(private readonly getHeightAt: (x: number, z: number) => number = () => 0) {
    this.group.name = 'units-root';

    const whiteStd = () =>
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.84,
        metalness: 0.05,
      });

    // Contoured plate carrier vest torso (scaled 1.25x for heroic RTS readability)
    const torsoGeo = new THREE.BoxGeometry(0.46, 0.56, 0.30, 1, 2, 1);
    const tPos = torsoGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      const y = tPos.getY(i);
      const x = tPos.getX(i);
      const z = tPos.getZ(i);
      if (y > 0.1) {
        tPos.setX(i, x * 1.12); // broader shoulders
        tPos.setZ(i, z * 0.92);
      } else if (y < -0.1) {
        tPos.setX(i, x * 0.86); // tapered waist/belt
        tPos.setZ(i, z * 0.86);
      } else {
        tPos.setZ(i, z * 1.08); // plate carrier chest bulk
      }
    }
    torsoGeo.computeVertexNormals();

    // Rounded combat helmet with subtle flared brim (bottom-to-top for outward normals)
    const helmetPts = [
      new THREE.Vector2(0.15, -0.03),
      new THREE.Vector2(0.19, -0.045),
      new THREE.Vector2(0.225, -0.025), // subtle brim flare
      new THREE.Vector2(0.20, 0.03),
      new THREE.Vector2(0.17, 0.11),
      new THREE.Vector2(0.09, 0.16),
      new THREE.Vector2(0.001, 0.17),
    ];
    const helmetGeo = new THREE.LatheGeometry(helmetPts, 9);

    // Distinct left/right legs pivoted at hip (y=0 -> bottom at -0.54 before scale)
    const legGeo = new THREE.BoxGeometry(0.16, 0.54, 0.19);
    legGeo.translate(0, -0.27, 0);

    // Apply 1.25x heroic RTS soldier scale to geometries
    torsoGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);
    const headGeo = new THREE.SphereGeometry(0.155 * SOLDIER_SCALE, 8, 6);
    helmetGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);
    legGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);
    const gunGeo = new THREE.BoxGeometry(0.08 * SOLDIER_SCALE, 0.10 * SOLDIER_SCALE, 0.88 * SOLDIER_SCALE);
    const markerGeo = new THREE.BoxGeometry(0.32 * SOLDIER_SCALE, 0.075 * SOLDIER_SCALE, 0.30 * SOLDIER_SCALE);
    const shoulderGeo = new THREE.BoxGeometry(0.56 * SOLDIER_SCALE, 0.11 * SOLDIER_SCALE, 0.24 * SOLDIER_SCALE);
    const medicPackGeo = new THREE.BoxGeometry(0.34 * SOLDIER_SCALE, 0.36 * SOLDIER_SCALE, 0.18 * SOLDIER_SCALE);
    const antennaGeo = new THREE.CylinderGeometry(0.026 * SOLDIER_SCALE, 0.032 * SOLDIER_SCALE, 1.0 * SOLDIER_SCALE, 4);

    // Soldier body parts
    this.torsoInst = new THREE.InstancedMesh(torsoGeo, whiteStd(), MAX_SOLDIERS);
    this.headInst = new THREE.InstancedMesh(headGeo, whiteStd(), MAX_SOLDIERS);
    this.helmetInst = new THREE.InstancedMesh(helmetGeo, whiteStd(), MAX_SOLDIERS);
    this.legLeftInst = new THREE.InstancedMesh(legGeo, whiteStd(), MAX_SOLDIERS);
    this.legRightInst = new THREE.InstancedMesh(legGeo, whiteStd(), MAX_SOLDIERS);
    this.gunInst = new THREE.InstancedMesh(
      gunGeo,
      new THREE.MeshStandardMaterial({ color: 0x1a1d20, roughness: 0.5, metalness: 0.58 }),
      MAX_SOLDIERS
    );
    // High-contrast faction helmet IFF band + shoulder badge strip
    this.markerInst = new THREE.InstancedMesh(
      markerGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      MAX_SOLDIERS
    );
    this.shoulderInst = new THREE.InstancedMesh(
      shoulderGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      MAX_SOLDIERS
    );
    // Medic cross backpack
    this.medicPackInst = new THREE.InstancedMesh(
      medicPackGeo,
      new THREE.MeshStandardMaterial({ color: 0xe6e0d0, roughness: 0.82 }),
      MAX_SOLDIERS
    );
    // FPV operator antenna mast
    this.antennaInst = new THREE.InstancedMesh(
      antennaGeo,
      new THREE.MeshBasicMaterial({ color: 0xf4c542 }),
      MAX_SOLDIERS
    );

    for (const inst of [
      this.torsoInst,
      this.headInst,
      this.helmetInst,
      this.legLeftInst,
      this.legRightInst,
      this.gunInst,
      this.markerInst,
      this.shoulderInst,
      this.medicPackInst,
      this.antennaInst,
    ]) {
      inst.count = 0;
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      this.group.add(inst);
    }

    // Soft radial ground contact shadows underneath every soldier
    const csGeo = new THREE.PlaneGeometry(1.46 * SOLDIER_SCALE, 1.46 * SOLDIER_SCALE);
    csGeo.rotateX(-Math.PI / 2);
    this.contactShadowInst = new THREE.InstancedMesh(
      csGeo,
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
      MAX_SOLDIERS
    );
    this.contactShadowInst.count = 0;
    this.contactShadowInst.castShadow = false;
    this.contactShadowInst.receiveShadow = false;
    this.contactShadowInst.frustumCulled = false;
    this.group.add(this.contactShadowInst);

    // 3D Stretchers
    this.stretcherBedInst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.68, 0.08, 1.95),
      new THREE.MeshStandardMaterial({ color: 0x626944, roughness: 0.9 }),
      MAX_STRETCHERS
    );
    const poleGeo = new THREE.CylinderGeometry(0.03, 0.03, 2.35, 5);
    poleGeo.rotateX(Math.PI / 2);
    this.stretcherPoleInst = new THREE.InstancedMesh(
      poleGeo,
      new THREE.MeshStandardMaterial({ color: 0xbac0ba, metalness: 0.7, roughness: 0.35 }),
      MAX_STRETCHERS * 2
    );
    this.stretcherBedInst.count = 0;
    this.stretcherPoleInst.count = 0;
    this.stretcherBedInst.frustumCulled = false;
    this.stretcherPoleInst.frustumCulled = false;
    this.group.add(this.stretcherBedInst, this.stretcherPoleInst);

    // Rescue rope lines
    this.ropePos = new Float32Array(MAX_ROPE_SEGS * 6);
    this.ropeGeo = new THREE.BufferGeometry();
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(this.ropePos, 3));
    this.ropeLines = new THREE.LineSegments(
      this.ropeGeo,
      new THREE.LineBasicMaterial({ color: 0xe6cf95, linewidth: 2 })
    );
    this.ropeLines.frustumCulled = false;
    this.ropeLines.renderOrder = 4;
    this.group.add(this.ropeLines);

    // Selection & downed rings
    const ringGeo = new THREE.RingGeometry(0.55, 0.74, 16);
    ringGeo.rotateX(-Math.PI / 2);
    this.selectRingInst = new THREE.InstancedMesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.88, depthWrite: false }),
      MAX_SELECT_RINGS
    );
    this.selectRingInst.count = 0;
    this.selectRingInst.frustumCulled = false;

    const downGeo = new THREE.RingGeometry(0.45, 0.86, 14);
    downGeo.rotateX(-Math.PI / 2);
    this.downedRingInst = new THREE.InstancedMesh(
      downGeo,
      new THREE.MeshBasicMaterial({ color: 0xff4238, transparent: true, opacity: 0.82, depthWrite: false }),
      MAX_SELECT_RINGS
    );
    this.downedRingInst.count = 0;
    this.downedRingInst.frustumCulled = false;
    this.group.add(this.selectRingInst, this.downedRingInst);

    // Punchy glowing tracers (unshadowed, additive glow!)
    const tracerGeo = new THREE.BoxGeometry(0.115, 0.115, 1.0);
    this.tracerInst = new THREE.InstancedMesh(
      tracerGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_TRACERS
    );
    this.tracerInst.count = 0;
    this.tracerInst.castShadow = false;
    this.tracerInst.receiveShadow = false;
    this.tracerInst.frustumCulled = false;
    this.group.add(this.tracerInst);

    // Bright orange-yellow muzzle flashes (unshadowed additive starburst octahedron)
    this.muzzleFlashInst = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.32, 0),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_MUZZLES
    );
    this.muzzleFlashInst.count = 0;
    this.muzzleFlashInst.castShadow = false;
    this.muzzleFlashInst.receiveShadow = false;
    this.muzzleFlashInst.frustumCulled = false;
    this.group.add(this.muzzleFlashInst);

    // Impact effects: bursting brown-tan earth clouds (DIRT) & golden sparks (SPARK)
    this.impactDirtInst = new THREE.InstancedMesh(
      new THREE.DodecahedronGeometry(0.55, 0),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
      }),
      MAX_IMPACTS
    );
    this.impactSparkInst = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.38, 0),
      new THREE.MeshBasicMaterial({
        color: 0xffe066,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_IMPACTS * 2
    );
    for (const inst of [this.impactDirtInst, this.impactSparkInst]) {
      inst.count = 0;
      inst.castShadow = false;
      inst.receiveShadow = false;
      inst.frustumCulled = false;
      this.group.add(inst);
    }

    // Translucent tactical smoke haze (STRICTLY castShadow = false!)
    const smokeGeo = new THREE.DodecahedronGeometry(1.0, 1);
    this.smokeInst = new THREE.InstancedMesh(
      smokeGeo,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 1.0,
        metalness: 0.0,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      }),
      MAX_SMOKES
    );
    this.smokeInst.count = 0;
    this.smokeInst.castShadow = false;
    this.smokeInst.receiveShadow = false;
    this.smokeInst.frustumCulled = false;
    this.group.add(this.smokeInst);

    // Dramatic multi-layer explosions (unshadowed incandescent core + fiery deep orange shell + shockwave ring)
    this.expCoreInst = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1.0, 1),
      new THREE.MeshBasicMaterial({
        color: 0xfff0a8,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_EXPLOSIONS
    );
    this.expOuterInst = new THREE.InstancedMesh(
      new THREE.DodecahedronGeometry(1.0, 1),
      new THREE.MeshBasicMaterial({
        color: 0xff4e12,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
      }),
      MAX_EXPLOSIONS
    );
    const shockGeo = new THREE.RingGeometry(0.68, 1.0, 28);
    shockGeo.rotateX(-Math.PI / 2);
    this.expRingInst = new THREE.InstancedMesh(
      shockGeo,
      new THREE.MeshBasicMaterial({
        color: 0xead2a4,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_EXPLOSIONS
    );
    for (const inst of [this.expCoreInst, this.expOuterInst, this.expRingInst]) {
      inst.count = 0;
      inst.castShadow = false;
      inst.receiveShadow = false;
      inst.frustumCulled = false;
      this.group.add(inst);
    }

    // FPV Drone trails
    this.trailPos = new Float32Array(MAX_TRAIL_SEGS * 6);
    this.trailGeo = new THREE.BufferGeometry();
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    this.trailLines = new THREE.LineSegments(
      this.trailGeo,
      new THREE.LineBasicMaterial({ color: 0xf4c542, transparent: true, opacity: 0.56 })
    );
    this.trailLines.frustumCulled = false;
    this.group.add(this.trailLines);

    this.group.add(this.vehiclesGroup, this.dronesGroup, this.badgesGroup);
  }

  public getLoadedModelsCount(): number {
    return this.modelLibrary.getLoadedCount();
  }

  public consumeShake(): number {
    const s = this.shakeStrength;
    this.shakeStrength = Math.max(0, this.shakeStrength * 0.72 - 0.01);
    return s;
  }

  public update(snapshot: RenderSnapshot, dtSec: number, activeFpvDroneId: number | null): void {
    this.animTime += dtSec;

    const squadMap = new Map<number, SquadState>();
    for (const sq of snapshot.squads) squadMap.set(sq.id, sq);

    const soldierMap = new Map<number, SoldierState>();
    for (const s of snapshot.soldiers) soldierMap.set(s.id, s);

    this.updateSoldiers(snapshot.soldiers, squadMap, soldierMap);
    this.updateVehicles(snapshot.vehicles, dtSec, activeFpvDroneId !== null);
    this.updateDrones(snapshot.drones, dtSec, activeFpvDroneId);
    this.updateBadges(snapshot.squads, activeFpvDroneId !== null);
    this.updateProjectiles(snapshot.projectiles);
    this.updateImpacts(snapshot.impacts);
    this.updateExplosions(snapshot.explosions);
    this.updateSmokes(snapshot.smokes, snapshot.wrecks, snapshot.artilleryStrikes, dtSec);
  }

  private updateSoldiers(
    soldiers: SoldierState[],
    squadMap: Map<number, SquadState>,
    soldierMap: Map<number, SoldierState>
  ): void {
    let n = 0;
    let medicN = 0;
    let antN = 0;
    let stretcherN = 0;
    let ropeN = 0;
    let selN = 0;
    let downN = 0;
    const handledStretchers = new Set<number>();

    for (let i = 0; i < soldiers.length && n < MAX_SOLDIERS; i++) {
      const s = soldiers[i];
      if (!s.alive && !s.downed) continue;

      const isWest = s.faction === 'WEST';
      const sq = squadMap.get(s.squadId);
      const selected = !!sq?.selected;

      // Higher-contrast NATO olive/tan vs East dark EMR forest-green camo tones
      const uniformHex = isWest ? 0x7b8158 : 0x3f4e43;
      const vestHex = isWest ? 0x62573f : 0x2d3830;
      const pantsHex = isWest ? 0x686a4b : 0x344138;
      const skinHex = 0x9b7e62;
      const markerHex = isWest ? 0x3da8ff : 0xff4c4c;
      const darkFactor = s.downed ? 0.56 : s.suppression > 55 ? 0.84 : 1.0;

      // Posture & stride animation scaled by SOLDIER_SCALE (1.25x heroic readability)
      const isMoving = s.targetPos !== null && !s.downed && s.posture !== 'CARRIED' && s.posture !== 'DRAGGED';
      const phase = this.animTime * 9.8 + s.id * 1.7;
      const bob = isMoving ? Math.abs(Math.sin(phase)) * 0.065 * SOLDIER_SCALE : 0;
      const stride = isMoving ? Math.sin(phase) * (s.posture === 'CROUCH' ? 0.28 : 0.44) : 0;

      const baseY = s.y;
      let torsoY = baseY + 0.83 * SOLDIER_SCALE + bob;
      let headY = baseY + 1.29 * SOLDIER_SCALE + bob;
      let hipY = baseY + 0.55 * SOLDIER_SCALE + bob * 0.35;
      let tiltX = 0;
      let legScaleY = 1.0;
      let gunY = baseY + 0.89 * SOLDIER_SCALE + bob;
      let gunZOff = 0.40 * SOLDIER_SCALE;
      let shadowScale = 0.96;

      if (s.posture === 'CROUCH') {
        torsoY = baseY + 0.58 * SOLDIER_SCALE + bob * 0.55;
        headY = baseY + 0.98 * SOLDIER_SCALE + bob * 0.55;
        hipY = baseY + 0.34 * SOLDIER_SCALE;
        legScaleY = 0.62;
        gunY = baseY + 0.64 * SOLDIER_SCALE;
        tiltX = 0.24;
        shadowScale = 1.04;
      } else if (s.posture === 'PRONE' || s.posture === 'DOWNED' || s.posture === 'DRAGGED') {
        tiltX = Math.PI * 0.48;
        torsoY = baseY + 0.20 * SOLDIER_SCALE;
        headY = baseY + 0.24 * SOLDIER_SCALE;
        hipY = baseY + 0.16 * SOLDIER_SCALE;
        legScaleY = 0.92;
        gunY = baseY + 0.28 * SOLDIER_SCALE;
        gunZOff = 0.58 * SOLDIER_SCALE;
        shadowScale = 1.48;
      } else if (s.posture === 'CARRIED') {
        tiltX = Math.PI * 0.48;
        torsoY = baseY + 0.72 * SOLDIER_SCALE;
        headY = baseY + 0.76 * SOLDIER_SCALE;
        hipY = baseY + 0.68 * SOLDIER_SCALE;
        gunY = baseY + 0.76 * SOLDIER_SCALE;
        shadowScale = 0.72;
      }

      const sinF = Math.sin(s.facing);
      const cosF = Math.cos(s.facing);
      const rightX = cosF;
      const rightZ = -sinF;

      // Ground contact shadow disc (visually grounds every soldier!)
      this.dummy.position.set(s.x, baseY + 0.05, s.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(shadowScale, 1, shadowScale * (tiltX > 0.8 ? 1.45 : 1.0));
      this.dummy.updateMatrix();
      this.contactShadowInst.setMatrixAt(n, this.dummy.matrix);

      // Contoured plate carrier torso
      this.dummy.position.set(s.x, torsoY, s.z);
      this.dummy.rotation.set(tiltX, s.facing, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.torsoInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(uniformHex).multiplyScalar(darkFactor);
      this.torsoInst.setColorAt(n, this.tempColor);

      // Head / face
      const headOff = tiltX > 0.8 ? 0.47 * SOLDIER_SCALE : 0;
      const hx = s.x + sinF * headOff;
      const hz = s.z + cosF * headOff;
      this.dummy.position.set(hx, headY, hz);
      this.dummy.rotation.set(0, s.facing, 0);
      this.dummy.scale.set(1, 0.96, 1.02);
      this.dummy.updateMatrix();
      this.headInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(skinHex).multiplyScalar(darkFactor);
      this.headInst.setColorAt(n, this.tempColor);

      // Rounded combat helmet with subtle brim
      this.dummy.position.set(hx, headY + 0.045 * SOLDIER_SCALE, hz);
      this.dummy.rotation.set(tiltX > 0.8 ? 0.1 : 0, s.facing, 0);
      this.dummy.scale.set(1, 1, 1.06);
      this.dummy.updateMatrix();
      this.helmetInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(vestHex).multiplyScalar(darkFactor);
      this.helmetInst.setColorAt(n, this.tempColor);

      // Distinct left & right striding legs
      const legOffFwd = tiltX > 0.8 ? -0.26 * SOLDIER_SCALE : 0;
      const hipSep = 0.115 * SOLDIER_SCALE;
      this.tempColor.setHex(pantsHex).multiplyScalar(darkFactor);

      // Left leg
      this.dummy.position.set(s.x + sinF * legOffFwd - rightX * hipSep, hipY, s.z + cosF * legOffFwd - rightZ * hipSep);
      this.dummy.rotation.set(tiltX + stride, s.facing, 0);
      this.dummy.scale.set(1, legScaleY, 1);
      this.dummy.updateMatrix();
      this.legLeftInst.setMatrixAt(n, this.dummy.matrix);
      this.legLeftInst.setColorAt(n, this.tempColor);

      // Right leg
      this.dummy.position.set(s.x + sinF * legOffFwd + rightX * hipSep, hipY, s.z + cosF * legOffFwd + rightZ * hipSep);
      this.dummy.rotation.set(tiltX - stride, s.facing, 0);
      this.dummy.scale.set(1, legScaleY, 1);
      this.dummy.updateMatrix();
      this.legRightInst.setMatrixAt(n, this.dummy.matrix);
      this.legRightInst.setColorAt(n, this.tempColor);

      // Weapon barrel
      this.dummy.position.set(
        s.x + sinF * gunZOff + rightX * 0.13 * SOLDIER_SCALE,
        gunY,
        s.z + cosF * gunZOff + rightZ * 0.13 * SOLDIER_SCALE
      );
      this.dummy.rotation.set(s.downed ? Math.PI * 0.45 : 0, s.facing, 0);
      this.dummy.scale.set(1, 1, s.role === 'MG' || s.role === 'MARKSMAN' ? 1.48 : s.role === 'AT' ? 1.68 : 1.0);
      this.dummy.updateMatrix();
      this.gunInst.setMatrixAt(n, this.dummy.matrix);

      // High-contrast faction helmet IFF band
      this.dummy.position.set(hx, headY + 0.195 * SOLDIER_SCALE, hz);
      this.dummy.rotation.set(0, s.facing, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.markerInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(s.downed ? 0xff9b28 : markerHex);
      this.markerInst.setColorAt(n, this.tempColor);

      // High-contrast faction shoulder / collar badge bar
      const shOffFwd = tiltX > 0.8 ? 0.20 * SOLDIER_SCALE : 0;
      const shY = tiltX > 0.8 ? torsoY + 0.08 * SOLDIER_SCALE : torsoY + 0.21 * SOLDIER_SCALE;
      this.dummy.position.set(s.x + sinF * shOffFwd, shY, s.z + cosF * shOffFwd);
      this.dummy.rotation.set(tiltX, s.facing, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.shoulderInst.setMatrixAt(n, this.dummy.matrix);
      this.shoulderInst.setColorAt(n, this.tempColor);

      // Medic white backpack
      if ((s.role === 'MEDIC' || s.role === 'STRETCHER') && medicN < MAX_SOLDIERS) {
        this.dummy.position.set(
          s.x - sinF * 0.22 * SOLDIER_SCALE,
          torsoY + 0.04 * SOLDIER_SCALE,
          s.z - cosF * 0.22 * SOLDIER_SCALE
        );
        this.dummy.rotation.set(tiltX, s.facing, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.medicPackInst.setMatrixAt(medicN++, this.dummy.matrix);
      }

      // FPV operator antenna
      if (s.role === 'FPV_OP' && antN < MAX_SOLDIERS) {
        this.dummy.position.set(
          s.x - sinF * 0.18 * SOLDIER_SCALE,
          torsoY + 0.46 * SOLDIER_SCALE,
          s.z - cosF * 0.18 * SOLDIER_SCALE
        );
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.antennaInst.setMatrixAt(antN++, this.dummy.matrix);
      }

      // Selection ground ring
      if (selected && selN < MAX_SELECT_RINGS) {
        this.dummy.position.set(s.x, baseY + 0.09, s.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1.12, 1, 1.12);
        this.dummy.updateMatrix();
        this.selectRingInst.setMatrixAt(selN, this.dummy.matrix);
        this.tempColor.setHex(isWest ? 0x3da5ff : 0xff5a5a);
        this.selectRingInst.setColorAt(selN, this.tempColor);
        selN++;
      }

      // Pulsing downed casualty ring
      if (s.downed && downN < MAX_SELECT_RINGS) {
        const pulse = 0.95 + Math.sin(this.animTime * 6.5 + s.id) * 0.24;
        this.dummy.position.set(s.x, baseY + 0.12, s.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(pulse, 1, pulse);
        this.dummy.updateMatrix();
        this.downedRingInst.setMatrixAt(downN++, this.dummy.matrix);
      }

      // Visible 3D Stretcher for STRETCHER_2MAN rescue state!
      if (s.rescueState === 'STRETCHER_2MAN' && s.rescueTargetId !== null && stretcherN < MAX_STRETCHERS) {
        if (!handledStretchers.has(s.rescueTargetId)) {
          handledStretchers.add(s.rescueTargetId);
          const target = soldierMap.get(s.rescueTargetId);
          const partner = s.rescuePartnerId !== null ? soldierMap.get(s.rescuePartnerId) : null;
          const cx = target ? target.x : partner ? (s.x + partner.x) * 0.5 : s.x;
          const cz = target ? target.z : partner ? (s.z + partner.z) * 0.5 : s.z;
          const cy = (target ? target.y : s.y) + 0.62 * SOLDIER_SCALE;
          const yaw = partner ? Math.atan2(s.x - partner.x, s.z - partner.z) : s.facing;

          this.dummy.position.set(cx, cy, cz);
          this.dummy.rotation.set(0, yaw, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.stretcherBedInst.setMatrixAt(stretcherN, this.dummy.matrix);

          const pnx = Math.cos(yaw) * 0.34;
          const pnz = -Math.sin(yaw) * 0.34;
          for (let side = -1; side <= 1; side += 2) {
            const pIdx = stretcherN * 2 + (side === -1 ? 0 : 1);
            this.dummy.position.set(cx + pnx * side, cy + 0.02, cz + pnz * side);
            this.dummy.rotation.set(0, yaw, 0);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.stretcherPoleInst.setMatrixAt(pIdx, this.dummy.matrix);
          }
          stretcherN++;
        }
      }

      // Visible taut Rescue Rope Line for ROPE_PULL state!
      if (s.rescueState === 'ROPE_PULL' && ropeN < MAX_ROPE_SEGS) {
        let tx = s.ropeAnchor?.x ?? s.x;
        let ty = s.ropeAnchor?.y ?? s.y + 0.35;
        let tz = s.ropeAnchor?.z ?? s.z;
        if (s.rescueTargetId !== null) {
          const cas = soldierMap.get(s.rescueTargetId);
          if (cas) {
            tx = cas.x;
            ty = cas.y + 0.28;
            tz = cas.z;
          }
        }
        const o = ropeN * 6;
        this.ropePos[o] = s.x;
        this.ropePos[o + 1] = s.y + 0.78 * SOLDIER_SCALE;
        this.ropePos[o + 2] = s.z;
        this.ropePos[o + 3] = tx;
        this.ropePos[o + 4] = ty;
        this.ropePos[o + 5] = tz;
        ropeN++;
      }

      n++;
    }

    this.torsoInst.count = n;
    this.headInst.count = n;
    this.helmetInst.count = n;
    this.legLeftInst.count = n;
    this.legRightInst.count = n;
    this.gunInst.count = n;
    this.markerInst.count = n;
    this.shoulderInst.count = n;
    this.contactShadowInst.count = n;
    this.medicPackInst.count = medicN;
    this.antennaInst.count = antN;
    this.stretcherBedInst.count = stretcherN;
    this.stretcherPoleInst.count = stretcherN * 2;
    this.selectRingInst.count = selN;
    this.downedRingInst.count = downN;

    this.torsoInst.instanceMatrix.needsUpdate = true;
    this.headInst.instanceMatrix.needsUpdate = true;
    this.helmetInst.instanceMatrix.needsUpdate = true;
    this.legLeftInst.instanceMatrix.needsUpdate = true;
    this.legRightInst.instanceMatrix.needsUpdate = true;
    this.gunInst.instanceMatrix.needsUpdate = true;
    this.markerInst.instanceMatrix.needsUpdate = true;
    this.shoulderInst.instanceMatrix.needsUpdate = true;
    this.contactShadowInst.instanceMatrix.needsUpdate = true;
    this.medicPackInst.instanceMatrix.needsUpdate = true;
    this.antennaInst.instanceMatrix.needsUpdate = true;
    this.stretcherBedInst.instanceMatrix.needsUpdate = true;
    this.stretcherPoleInst.instanceMatrix.needsUpdate = true;
    this.selectRingInst.instanceMatrix.needsUpdate = true;
    this.downedRingInst.instanceMatrix.needsUpdate = true;

    if (this.torsoInst.instanceColor) this.torsoInst.instanceColor.needsUpdate = true;
    if (this.headInst.instanceColor) this.headInst.instanceColor.needsUpdate = true;
    if (this.helmetInst.instanceColor) this.helmetInst.instanceColor.needsUpdate = true;
    if (this.legLeftInst.instanceColor) this.legLeftInst.instanceColor.needsUpdate = true;
    if (this.legRightInst.instanceColor) this.legRightInst.instanceColor.needsUpdate = true;
    if (this.markerInst.instanceColor) this.markerInst.instanceColor.needsUpdate = true;
    if (this.shoulderInst.instanceColor) this.shoulderInst.instanceColor.needsUpdate = true;
    if (this.selectRingInst.instanceColor) this.selectRingInst.instanceColor.needsUpdate = true;

    this.ropeGeo.setDrawRange(0, ropeN * 2);
    (this.ropeGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private populateProceduralVehicleBody(
    v: VehicleState,
    bodyGroup: THREE.Group,
    accentMat: THREE.MeshBasicMaterial
  ): {
    turret?: THREE.Object3D;
    boom?: THREE.Object3D;
    stick?: THREE.Object3D;
    crateMeshes?: THREE.Object3D[];
  } {
    const isWest = v.faction === 'WEST';
    const bodyCol =
      v.kind === 'DIGGER'
        ? 0xc49c2f
        : isWest
          ? 0x737953
          : 0x45524b;

    const hullMat = new THREE.MeshStandardMaterial({ color: bodyCol, roughness: 0.72, metalness: 0.18, flatShading: true });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x24282b, roughness: 0.85, metalness: 0.35, flatShading: true });
    const canvasMat = new THREE.MeshStandardMaterial({ color: isWest ? 0x828465 : 0x555d4e, roughness: 0.94, flatShading: true });

    let turret: THREE.Object3D | undefined;
    let boom: THREE.Object3D | undefined;
    let stick: THREE.Object3D | undefined;
    let crateMeshes: THREE.Object3D[] | undefined;

    if (v.kind === 'LEOPARD_2A7V' || v.kind === 'T90') {
      const isLeo = v.kind === 'LEOPARD_2A7V';
      for (const sx of [-1.42, 1.42]) {
        const track = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.82, 6.2), darkMat);
        track.position.set(sx, 0.42, 0);
        track.castShadow = true;
        bodyGroup.add(track);
      }
      const hull = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.92, 6.0), hullMat);
      hull.position.y = 0.78;
      hull.castShadow = true;
      hull.receiveShadow = true;
      bodyGroup.add(hull);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.1, 0.65), accentMat);
      stripe.position.set(0, 1.28, -2.3);
      bodyGroup.add(stripe);

      turret = new THREE.Group();
      turret.position.set(0, 1.24, 0.15);
      const tMesh = new THREE.Mesh(
        new THREE.BoxGeometry(isLeo ? 2.45 : 2.25, isLeo ? 0.78 : 0.68, isLeo ? 3.55 : 2.75),
        hullMat
      );
      tMesh.position.y = 0.36;
      tMesh.castShadow = true;
      turret.add(tMesh);

      if (isLeo) {
        const cheek = new THREE.Mesh(new THREE.ConeGeometry(1.5, 1.4, 4), hullMat);
        cheek.rotation.x = Math.PI / 2;
        cheek.rotation.y = Math.PI / 4;
        cheek.scale.set(1.1, 1.0, 0.45);
        cheek.position.set(0, 0.34, 1.9);
        turret.add(cheek);
      } else {
        const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff3b2f });
        for (const ex of [-0.72, 0.72]) {
          const eye = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.16), eyeMat);
          eye.position.set(ex, 0.35, 1.42);
          turret.add(eye);
        }
      }

      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, isLeo ? 4.8 : 4.4, 7), darkMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.38, isLeo ? 3.8 : 3.3);
      barrel.castShadow = true;
      turret.add(barrel);
      bodyGroup.add(turret);
    } else if (v.kind === 'BRADLEY' || v.kind === 'BMP3') {
      const isBrad = v.kind === 'BRADLEY';
      for (const sx of [-1.22, 1.22]) {
        const track = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.72, 5.2), darkMat);
        track.position.set(sx, 0.38, 0);
        track.castShadow = true;
        bodyGroup.add(track);
      }
      const hull = new THREE.Mesh(new THREE.BoxGeometry(2.3, isBrad ? 1.15 : 0.9, 5.0), hullMat);
      hull.position.y = isBrad ? 0.9 : 0.75;
      hull.castShadow = true;
      hull.receiveShadow = true;
      bodyGroup.add(hull);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.1, 0.55), accentMat);
      stripe.position.set(0, isBrad ? 1.5 : 1.24, -1.9);
      bodyGroup.add(stripe);

      turret = new THREE.Group();
      turret.position.set(0, isBrad ? 1.48 : 1.2, 0.1);
      const tMesh = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.65, 1.95), hullMat);
      tMesh.position.y = 0.32;
      tMesh.castShadow = true;
      turret.add(tMesh);

      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 2.8, 6), darkMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.34, 2.1);
      turret.add(barrel);

      if (isBrad) {
        const tow = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.42, 1.1), darkMat);
        tow.position.set(1.02, 0.42, 0.1);
        turret.add(tow);
      }
      bodyGroup.add(turret);
    } else if (v.kind === 'SUPPLY_LORRY' || v.kind === 'AMMO_TRUCK') {
      const isSupply = v.kind === 'SUPPLY_LORRY';
      for (const sx of [-1.05, 1.05]) {
        for (const sz of [-1.9, -0.45, 1.45]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.32, 8), darkMat);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(sx, 0.48, sz);
          bodyGroup.add(wheel);
        }
      }
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.4, 5.4), darkMat);
      chassis.position.y = 0.7;
      bodyGroup.add(chassis);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(2.15, 1.55, 1.85), hullMat);
      cab.position.set(0, 1.6, 1.65);
      cab.castShadow = true;
      bodyGroup.add(cab);
      const wind = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.6, 0.12), new THREE.MeshBasicMaterial({ color: 0x3b4d5a }));
      wind.position.set(0, 1.9, 2.58);
      bodyGroup.add(wind);

      if (isSupply) {
        const canopy = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.45, 3.25), canvasMat);
        canopy.position.set(0, 1.65, -1.0);
        canopy.castShadow = true;
        bodyGroup.add(canopy);
        const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.045, 2.6, 4), darkMat);
        whip.position.set(0.9, 2.8, -2.3);
        bodyGroup.add(whip);
      } else {
        const bed = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.25, 3.35), hullMat);
        bed.position.set(0, 0.98, -1.0);
        bodyGroup.add(bed);
        const hazard = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.35, 0.12), new THREE.MeshBasicMaterial({ color: 0xe69c24 }));
        hazard.position.set(0, 1.15, -2.68);
        bodyGroup.add(hazard);
      }

      crateMeshes = [];
      const crateMat = new THREE.MeshStandardMaterial({ color: isSupply ? 0xa3854d : 0xc29e2a, roughness: 0.85 });
      for (let c = 0; c < 4; c++) {
        const cr = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.65, 0.9), crateMat);
        cr.position.set(c % 2 === 0 ? -0.48 : 0.48, 1.42, c < 2 ? -0.35 : -1.55);
        bodyGroup.add(cr);
        crateMeshes.push(cr);
      }
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.16, 0.25), accentMat);
      stripe.position.set(0, 2.38, 1.65);
      bodyGroup.add(stripe);
    } else {
      for (const sx of [-1.05, 1.05]) {
        const track = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.65, 3.6), darkMat);
        track.position.set(sx, 0.33, 0);
        track.castShadow = true;
        bodyGroup.add(track);
      }
      turret = new THREE.Group();
      turret.position.set(0, 0.78, 0);
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.95, 2.6), hullMat);
      body.position.set(0, 0.48, -0.35);
      body.castShadow = true;
      turret.add(body);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.35, 1.25), new THREE.MeshStandardMaterial({ color: 0x3a4854, roughness: 0.3 }));
      cab.position.set(-0.55, 1.15, 0.45);
      turret.add(cab);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.22, 0.5), accentMat);
      stripe.position.set(0, 0.8, -1.4);
      turret.add(stripe);

      boom = new THREE.Group();
      boom.position.set(0.35, 0.85, 0.75);
      const boomArm = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 2.9), hullMat);
      boomArm.position.set(0, 0.65, 1.2);
      boomArm.rotation.x = -0.52;
      boomArm.castShadow = true;
      boom.add(boomArm);

      stick = new THREE.Group();
      stick.position.set(0, 1.35, 2.45);
      const stickArm = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.9, 0.28), darkMat);
      stickArm.position.set(0, -0.85, 0.15);
      stick.add(stickArm);
      const bucket = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.62, 0.75), darkMat);
      bucket.position.set(0, -1.8, 0.25);
      stick.add(bucket);
      boom.add(stick);
      turret.add(boom);
      bodyGroup.add(turret);
    }

    return { turret, boom, stick, crateMeshes };
  }

  private buildVehicleVisual(v: VehicleState): VehicleVisual {
    const group = new THREE.Group();
    const bodyGroup = new THREE.Group();
    group.add(bodyGroup);

    const isWest = v.faction === 'WEST';
    const accentCol = isWest ? 0x3d9eff : 0xef4a4a;
    const accentMat = new THREE.MeshBasicMaterial({ color: accentCol });

    let usingGlb = false;
    let turret: THREE.Object3D | undefined;
    let boom: THREE.Object3D | undefined;
    let stick: THREE.Object3D | undefined;
    let crateMeshes: THREE.Object3D[] | undefined;
    let jamRing: THREE.Mesh | undefined;

    const glb = this.modelLibrary.getModel(v.kind);
    if (glb) {
      bodyGroup.add(glb);
      usingGlb = true;
    } else {
      const proc = this.populateProceduralVehicleBody(v, bodyGroup, accentMat);
      turret = proc.turret;
      boom = proc.boom;
      stick = proc.stick;
      crateMeshes = proc.crateMeshes;
    }

    // EW jamming ring on Supply Lorry (150m FPV jammer visual cue!)
    if (v.kind === 'SUPPLY_LORRY') {
      const jamGeo = new THREE.RingGeometry(FPV_LORRY_JAM_RADIUS - 1.2, FPV_LORRY_JAM_RADIUS, 64);
      jamGeo.rotateX(-Math.PI / 2);
      jamRing = new THREE.Mesh(
        jamGeo,
        new THREE.MeshBasicMaterial({
          color: isWest ? 0x4caeff : 0xff5a4a,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
        })
      );
      jamRing.position.y = 0.35;
      jamRing.visible = false;
      group.add(jamRing);
    }

    // Soft radial ground contact shadow anchoring vehicle heavily to terrain
    const vShadW = v.kind === 'LEOPARD_2A7V' || v.kind === 'T90' ? 5.6 : 4.6;
    const vShadL = v.kind === 'LEOPARD_2A7V' || v.kind === 'T90' ? 8.8 : 7.4;
    const vShadGeo = new THREE.PlaneGeometry(vShadW, vShadL);
    vShadGeo.rotateX(-Math.PI / 2);
    const vShadow = new THREE.Mesh(
      vShadGeo,
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      })
    );
    vShadow.position.y = 0.06;
    vShadow.castShadow = false;
    vShadow.receiveShadow = false;
    group.add(vShadow);

    // Per-kind roof height so glowing chevron, HP bar & tracked beacon sit cleanly above GLB hulls/turrets
    const roofY =
      v.kind === 'DIGGER'
        ? 4.0
        : v.kind === 'BRADLEY'
          ? 3.7
          : v.kind === 'T90'
            ? 3.55
            : v.kind === 'SUPPLY_LORRY' || v.kind === 'AMMO_TRUCK'
              ? 3.25
              : 3.05;

    // Subtle glowing faction chevron bar above roof so armored units read instantly
    const chevGroup = new THREE.Group();
    const chevMat = new THREE.MeshBasicMaterial({ color: accentCol, transparent: true, opacity: 0.94 });
    const leftWing = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.09, 0.22), chevMat);
    leftWing.position.set(-0.34, 0, -0.05);
    leftWing.rotation.y = 0.55;
    const rightWing = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.09, 0.22), chevMat);
    rightWing.position.set(0.34, 0, -0.05);
    rightWing.rotation.y = -0.55;
    chevGroup.add(leftWing, rightWing);
    chevGroup.position.set(0, roofY + 0.22, 0);
    group.add(chevGroup);

    // Selection ring
    const sRingGeo = new THREE.RingGeometry(2.8, 3.3, 32);
    sRingGeo.rotateX(-Math.PI / 2);
    const selectRing = new THREE.Mesh(
      sRingGeo,
      new THREE.MeshBasicMaterial({ color: accentCol, transparent: true, opacity: 0.88, depthWrite: false })
    );
    selectRing.position.y = 0.16;
    selectRing.visible = false;
    group.add(selectRing);

    // Tracked warning beacon
    const trackWarn = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.48, 0),
      new THREE.MeshBasicMaterial({ color: 0xffa028 })
    );
    trackWarn.position.set(0, roofY + 1.3, 0);
    trackWarn.visible = false;
    group.add(trackWarn);

    // Compact world HP bar
    const hpBg = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 0.44),
      new THREE.MeshBasicMaterial({ color: 0x0e1114, transparent: true, opacity: 0.82, side: THREE.DoubleSide })
    );
    hpBg.position.set(0, roofY + 0.72, 0);
    hpBg.rotation.x = -Math.PI / 4;
    const hpFill = new THREE.Mesh(
      new THREE.PlaneGeometry(3.35, 0.26),
      new THREE.MeshBasicMaterial({ color: accentCol, side: THREE.DoubleSide })
    );
    hpFill.position.z = 0.02;
    hpBg.add(hpFill);
    group.add(hpBg);

    return {
      group,
      bodyGroup,
      usingGlb,
      turret,
      boom,
      stick,
      crateMeshes,
      jamRing,
      selectRing,
      hpFill,
      hpBg,
      trackWarn,
      smokeAcc: 0,
    };
  }

  private updateVehicles(vehicles: VehicleState[], dtSec: number, fpvActive: boolean): void {
    const curModelVersion = this.modelLibrary.getLoadedVersion();
    const shouldTrySwap = curModelVersion !== this.appliedModelVersion;
    if (shouldTrySwap) {
      this.appliedModelVersion = curModelVersion;
    }

    const aliveIds = new Set<number>();
    for (const v of vehicles) {
      if (!v.alive) continue;
      aliveIds.add(v.id);
      let vis = this.vehicleVisuals.get(v.id);
      if (!vis) {
        vis = this.buildVehicleVisual(v);
        this.vehicleVisuals.set(v.id, vis);
        this.vehiclesGroup.add(vis.group);
      } else if (!vis.usingGlb && shouldTrySwap) {
        const glb = this.modelLibrary.getModel(v.kind);
        if (glb) {
          vis.bodyGroup.clear();
          vis.bodyGroup.add(glb);
          vis.usingGlb = true;
          vis.turret = undefined;
          vis.boom = undefined;
          vis.stick = undefined;
          vis.crateMeshes = undefined;
        }
      }

      vis.group.position.set(v.x, v.y, v.z);
      vis.group.rotation.y = v.facing;
      if (vis.turret) {
        vis.turret.rotation.y = v.turretFacing - v.facing;
      }
      if (vis.boom && vis.stick) {
        if (v.order === 'DIG') {
          vis.boom.rotation.x = Math.sin(this.animTime * 2.8 + v.id) * 0.25 + 0.1;
          vis.stick.rotation.x = Math.cos(this.animTime * 2.8 + v.id) * 0.45 + 0.2;
        } else {
          vis.boom.rotation.x = -0.15;
          vis.stick.rotation.x = 0.1;
        }
      }
      if (vis.crateMeshes) {
        const ratio = v.cargoCrates / Math.max(1, v.maxCargoCrates);
        for (let i = 0; i < vis.crateMeshes.length; i++) {
          vis.crateMeshes[i].visible = ratio > i * 0.24;
        }
      }
      if (vis.jamRing) {
        vis.jamRing.visible = v.selected || fpvActive;
      }
      vis.selectRing.visible = v.selected;

      const hpRatio = Math.max(0, Math.min(1, v.hp / Math.max(1, v.maxHp)));
      vis.hpFill.scale.x = Math.max(0.01, hpRatio);
      vis.hpBg.visible = v.selected || hpRatio < 0.98;
      vis.trackWarn.visible = v.tracked && Math.sin(this.animTime * 7) > 0;

      // Damage smoke puffs
      if (hpRatio < 0.5 || v.tracked) {
        vis.smokeAcc += dtSec;
        if (vis.smokeAcc > 0.22 && this.localPuffs.length < 180) {
          vis.smokeAcc = 0;
          this.localPuffs.push({
            x: v.x + (Math.random() - 0.5) * 0.8,
            y: v.y + 1.8,
            z: v.z + (Math.random() - 0.5) * 0.8,
            vx: (Math.random() - 0.5) * 1.2,
            vy: 2.2 + Math.random() * 1.5,
            vz: (Math.random() - 0.5) * 1.2,
            age: 0,
            life: 2.2,
            size: 0.95,
            dark: true,
          });
        }
      }
    }

    for (const [id, vis] of this.vehicleVisuals) {
      if (!aliveIds.has(id)) {
        this.vehiclesGroup.remove(vis.group);
        this.vehicleVisuals.delete(id);
      }
    }
  }

  private updateDrones(drones: DroneState[], dtSec: number, activeFpvDroneId: number | null): void {
    const aliveIds = new Set<number>();
    let trailSegN = 0;

    for (const d of drones) {
      if (!d.alive) continue;
      aliveIds.add(d.id);
      let vis = this.droneVisuals.get(d.id);
      if (!vis) {
        const group = new THREE.Group();
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(0.45, 0.2, 0.58),
          new THREE.MeshStandardMaterial({ color: 0x2a2d30, roughness: 0.5 })
        );
        group.add(body);
        const warhead = new THREE.Mesh(
          new THREE.CylinderGeometry(0.1, 0.08, 0.45, 6),
          new THREE.MeshStandardMaterial({ color: 0x4f613b })
        );
        warhead.rotation.x = Math.PI / 2;
        warhead.position.set(0, -0.14, 0.1);
        group.add(warhead);
        const led = new THREE.Mesh(
          new THREE.SphereGeometry(0.08, 6, 5),
          new THREE.MeshBasicMaterial({ color: d.faction === 'WEST' ? 0x4cb0ff : 0xff4c4c })
        );
        led.position.set(0, 0.14, -0.18);
        group.add(led);

        const rotors: THREE.Object3D[] = [];
        const rotorGeo = new THREE.BoxGeometry(0.55, 0.02, 0.07);
        const rotorMat = new THREE.MeshBasicMaterial({ color: 0xd0d6d8, transparent: true, opacity: 0.8 });
        for (const [rx, rz] of [
          [-0.45, -0.45],
          [0.45, -0.45],
          [-0.45, 0.45],
          [0.45, 0.45],
        ]) {
          const arm = new THREE.Mesh(
            new THREE.BoxGeometry(0.07, 0.05, 0.65),
            new THREE.MeshBasicMaterial({ color: 0x1e2022 })
          );
          arm.position.set(rx * 0.5, 0.02, rz * 0.5);
          arm.rotation.y = Math.atan2(rx, rz);
          group.add(arm);

          const r = new THREE.Mesh(rotorGeo, rotorMat);
          r.position.set(rx, 0.1, rz);
          group.add(r);
          rotors.push(r);
        }

        vis = { group, rotors, trail: [] };
        this.droneVisuals.set(d.id, vis);
        this.dronesGroup.add(group);
      }

      // Hide own body when piloting FPV so camera view is unobstructed
      vis.group.visible = d.id !== activeFpvDroneId;
      vis.group.position.set(d.x, d.y, d.z);
      vis.group.rotation.order = 'YXZ';
      vis.group.rotation.set(-d.pitch, d.yaw, Math.sin(this.animTime * 8) * 0.05);
      for (const r of vis.rotors) {
        r.rotation.y += dtSec * 42;
      }

      const last = vis.trail[vis.trail.length - 1];
      if (!last || Math.hypot(last.x - d.x, last.z - d.z) > 1.2) {
        vis.trail.push({ x: d.x, y: d.y, z: d.z });
        if (vis.trail.length > 18) vis.trail.shift();
      }
      for (let i = 0; i < vis.trail.length - 1 && trailSegN < MAX_TRAIL_SEGS; i++) {
        const a = vis.trail[i];
        const b = vis.trail[i + 1];
        const o = trailSegN * 6;
        this.trailPos[o] = a.x;
        this.trailPos[o + 1] = a.y;
        this.trailPos[o + 2] = a.z;
        this.trailPos[o + 3] = b.x;
        this.trailPos[o + 4] = b.y;
        this.trailPos[o + 5] = b.z;
        trailSegN++;
      }
    }

    this.trailGeo.setDrawRange(0, trailSegN * 2);
    (this.trailGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    for (const [id, vis] of this.droneVisuals) {
      if (!aliveIds.has(id)) {
        this.dronesGroup.remove(vis.group);
        this.droneVisuals.delete(id);
      }
    }
  }

  private drawBadge(b: SquadBadge, sq: SquadState): void {
    const { ctx, canvas } = b;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const isWest = sq.faction === 'WEST';
    const accent = isWest ? '#3d9eff' : '#ef4a4a';
    const x = 6;
    const y = 8;
    const w = canvas.width - 12;
    const h = canvas.height - 16;
    const r = 12;

    // Rounded dark translucent tactical badge
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();

    ctx.fillStyle = sq.selected
      ? isWest
        ? 'rgba(18, 66, 128, 0.94)'
        : 'rgba(130, 28, 28, 0.94)'
      : 'rgba(12, 16, 18, 0.88)';
    ctx.fill();

    ctx.save();
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 10, h);

    // Compact morale / suppression bar along bottom
    const barY = y + h - 9;
    const barX = x + 14;
    const barW = w - 22;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
    ctx.fillRect(barX, barY, barW, 5);
    const moraleRatio = Math.max(0, Math.min(1, sq.morale / 100));
    ctx.fillStyle = sq.avgSuppression > 50 ? '#f59e0b' : isWest ? '#5bb6ff' : '#ff6868';
    ctx.fillRect(barX, barY, barW * moraleRatio, 5);
    ctx.restore();

    ctx.strokeStyle = sq.selected
      ? isWest
        ? '#9bd8ff'
        : '#ff9c9c'
      : sq.inContact
        ? 'rgba(255, 118, 68, 0.85)'
        : 'rgba(186, 196, 188, 0.42)';
    ctx.lineWidth = sq.selected ? 3.5 : sq.inContact ? 2.5 : 1.5;
    ctx.stroke();

    // Live alert glyph on right (downed > suppressed > contact)
    let alertIcon = '';
    let alertCol = '#ffd04d';
    if (sq.downedCount > 0) {
      alertIcon = '✚';
      alertCol = '#ff5a4a';
    } else if (sq.avgSuppression > 50) {
      alertIcon = '⚠';
      alertCol = '#f5a623';
    } else if (sq.inContact) {
      alertIcon = '⚔';
      alertCol = '#ff7b47';
    }

    const text = `${getSquadSymbol(sq.kind)} ${getSquadShortLabel(sq.kind)} ${sq.aliveCount}`;
    ctx.fillStyle = '#f3f2ea';
    ctx.font = '800 22px system-ui, -apple-system, sans-serif';
    ctx.textAlign = alertIcon ? 'left' : 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, alertIcon ? x + 18 : x + 10 + (w - 10) * 0.5, y + h * 0.43);

    if (alertIcon) {
      ctx.fillStyle = alertCol;
      ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(alertIcon, x + w - 12, y + h * 0.44);
    }

    b.tex.needsUpdate = true;
  }

  private updateBadges(squads: SquadState[], hideBadges: boolean): void {
    // CRITICAL FPV FIX: hide ALL floating 3D badges completely while piloting FPV drone!
    this.badgesGroup.visible = !hideBadges;
    if (hideBadges) return;

    const aliveIds = new Set<number>();
    for (const sq of squads) {
      if (sq.aliveCount <= 0 && sq.downedCount <= 0) continue;
      aliveIds.add(sq.id);
      let badge = this.squadBadges.get(sq.id);
      if (!badge) {
        const canvas = document.createElement('canvas');
        canvas.width = 224;
        canvas.height = 72;
        const ctx = canvas.getContext('2d')!;
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
        const sprite = new THREE.Sprite(mat);
        sprite.scale.set(4.35, 1.4, 1);
        sprite.renderOrder = 10;
        badge = { sprite, canvas, ctx, tex, sig: '' };
        this.squadBadges.set(sq.id, badge);
        this.badgesGroup.add(sprite);
      }

      const sig = `${sq.aliveCount}|${sq.downedCount}|${sq.selected ? 1 : 0}|${sq.inContact ? 1 : 0}|${Math.round(sq.morale / 10)}|${Math.round(sq.avgSuppression / 20)}`;
      if (badge.sig !== sig) {
        badge.sig = sig;
        this.drawBadge(badge, sq);
      }
      const baseH = this.getHeightAt(sq.center.x, sq.center.z);
      badge.sprite.position.set(sq.center.x, baseH + 4.1, sq.center.z);
    }

    for (const [id, badge] of this.squadBadges) {
      if (!aliveIds.has(id)) {
        this.badgesGroup.remove(badge.sprite);
        badge.tex.dispose();
        (badge.sprite.material as THREE.SpriteMaterial).dispose();
        this.squadBadges.delete(id);
      }
    }
  }

  private updateProjectiles(projectiles: RenderSnapshot['projectiles']): void {
    let n = 0;
    let mN = 0;
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < projectiles.length && n < MAX_TRACERS; i++) {
      const p = projectiles[i];
      const dx = p.x2 - p.x1;
      const dy = p.y2 - p.y1;
      const dz = p.z2 - p.z1;
      const len = Math.hypot(dx, dy, dz);
      if (len < 0.1) continue;

      const maxT = Math.max(0.01, p.maxTtl);
      const t = 1 - Math.max(0, Math.min(1, p.ttl / maxT));
      const streakLen =
        p.kind === 'SHELL'
          ? 10.5
          : p.kind === 'CRAM'
            ? 8.5
            : p.kind === 'AUTOCANNON'
              ? 6.6
              : p.kind === 'RPG'
                ? 5.8
                : p.kind === 'MG'
                  ? 4.6
                  : 3.9;
      const headDist = Math.min(len, len * (0.2 + t * 0.8));
      const ux = dx / len;
      const uy = dy / len;
      const uz = dz / len;

      const px = p.x1 + ux * headDist;
      const py = p.y1 + uy * headDist;
      const pz = p.z1 + uz * headDist;

      this.tempVecA.set(px, py, pz);
      this.tempVecB.set(ux, uy, uz).normalize();
      this.tempQuat.setFromUnitVectors(zAxis, this.tempVecB);

      this.dummy.position.copy(this.tempVecA);
      this.dummy.quaternion.copy(this.tempQuat);
      const thick =
        p.kind === 'SHELL'
          ? 4.6
          : p.kind === 'RPG'
            ? 3.4
            : p.kind === 'AUTOCANNON'
              ? 3.0
              : p.kind === 'CRAM'
                ? 2.6
                : p.kind === 'MG'
                  ? 2.1
                  : 1.65;
      this.dummy.scale.set(thick, thick, Math.min(len, streakLen));
      this.dummy.updateMatrix();
      this.tracerInst.setMatrixAt(n, this.dummy.matrix);

      // Punchy bright tracer colors
      let hex = p.faction === 'WEST' ? 0xffe27a : 0x7ef2ff;
      if (p.kind === 'MG') hex = p.faction === 'WEST' ? 0xffb732 : 0x6ce8ff;
      else if (p.kind === 'AUTOCANNON') hex = 0xff9a2e;
      else if (p.kind === 'SHELL') hex = 0xffd268;
      else if (p.kind === 'RPG') hex = 0xff5a18;
      else if (p.kind === 'CRAM') hex = 0xff6e52;
      this.tempColor.setHex(hex);
      this.tracerInst.setColorAt(n, this.tempColor);
      n++;

      // RPG trailing smoke puffs along flight path
      if (p.kind === 'RPG' && this.localPuffs.length < 220 && Math.random() < 0.55) {
        this.localPuffs.push({
          x: px - ux * 1.4,
          y: py - uy * 1.4,
          z: pz - uz * 1.4,
          vx: (Math.random() - 0.5) * 0.7,
          vy: 0.7 + Math.random() * 0.6,
          vz: (Math.random() - 0.5) * 0.7,
          age: 0,
          life: 1.05,
          size: 0.72,
          dark: false,
        });
      }

      // Bright orange-yellow muzzle flash at active firing origin (ttl > 0.6 * maxTtl)
      if (p.ttl > maxT * 0.6 && mN < MAX_MUZZLES) {
        const flashFrac = (p.ttl - maxT * 0.6) / (maxT * 0.4);
        const fScale =
          p.kind === 'SHELL'
            ? 5.0 * (0.68 + flashFrac * 0.62)
            : p.kind === 'RPG'
              ? 3.1 * (0.62 + flashFrac * 0.62)
              : p.kind === 'AUTOCANNON'
                ? 2.4 * (0.62 + flashFrac * 0.55)
                : 1.35 * (0.58 + flashFrac * 0.55);
        this.dummy.position.set(p.x1 + ux * 0.4, p.y1 + uy * 0.4, p.z1 + uz * 0.4);
        this.dummy.rotation.set(this.animTime * 19 + i, this.animTime * 27 + p.id, i * 0.7);
        this.dummy.scale.set(fScale, fScale, fScale * 1.55);
        this.dummy.updateMatrix();
        this.muzzleFlashInst.setMatrixAt(mN, this.dummy.matrix);
        this.tempColor.setHex(p.kind === 'SHELL' ? 0xffbf44 : p.kind === 'RPG' ? 0xff7b28 : 0xffe482);
        this.muzzleFlashInst.setColorAt(mN, this.tempColor);
        mN++;
      }
    }
    this.tracerInst.count = n;
    this.tracerInst.instanceMatrix.needsUpdate = true;
    if (this.tracerInst.instanceColor) this.tracerInst.instanceColor.needsUpdate = true;

    this.muzzleFlashInst.count = mN;
    this.muzzleFlashInst.instanceMatrix.needsUpdate = true;
    if (this.muzzleFlashInst.instanceColor) this.muzzleFlashInst.instanceColor.needsUpdate = true;
  }

  private updateImpacts(impacts: ImpactEvent[]): void {
    let dirtN = 0;
    let sparkN = 0;

    for (let i = 0; i < impacts.length; i++) {
      const imp = impacts[i];
      const maxT = Math.max(0.05, imp.maxTtl);
      const frac = Math.max(0, Math.min(1, 1 - imp.ttl / maxT));
      const inv = 1 - frac;

      if (imp.kind === 'SPARK') {
        if (sparkN <= MAX_IMPACTS * 2 - 2) {
          // Twin intersecting bright golden metallic spark flashes on armor hits
          const s = (0.75 + frac * 1.95) * (0.45 + inv * 0.75);
          this.dummy.position.set(imp.x, imp.y + 0.3 + frac * 0.8, imp.z);
          this.dummy.rotation.set(frac * 3.1 + imp.id, frac * 4.7, imp.id * 0.9);
          this.dummy.scale.set(s, s * 0.42, s * 2.1);
          this.dummy.updateMatrix();
          this.impactSparkInst.setMatrixAt(sparkN++, this.dummy.matrix);

          this.dummy.rotation.set(frac * 2.3, imp.id * 1.7 + 1.2, frac * 3.4);
          this.dummy.scale.set(s * 1.8, s * 0.35, s * 0.8);
          this.dummy.updateMatrix();
          this.impactSparkInst.setMatrixAt(sparkN++, this.dummy.matrix);
        }
      } else if (dirtN < MAX_IMPACTS) {
        // Bursting brown-tan earth cloud (or subtle crimson puff on BLOOD)
        const s = (0.7 + frac * 2.35) * (0.5 + inv * 0.7);
        this.dummy.position.set(imp.x, imp.y + 0.25 + frac * 2.15, imp.z);
        this.dummy.rotation.set(frac * 1.4, imp.id * 0.8, frac * 0.9);
        this.dummy.scale.set(s, s * 1.15, s);
        this.dummy.updateMatrix();
        this.impactDirtInst.setMatrixAt(dirtN, this.dummy.matrix);
        if (imp.kind === 'BLOOD') {
          this.tempColor.setHex(0x8e2424);
        } else {
          this.tempColor.setHex(imp.id % 2 === 0 ? 0x997952 : 0x745839);
        }
        this.impactDirtInst.setColorAt(dirtN, this.tempColor);
        dirtN++;
      }
    }

    this.impactDirtInst.count = dirtN;
    this.impactDirtInst.instanceMatrix.needsUpdate = true;
    if (this.impactDirtInst.instanceColor) this.impactDirtInst.instanceColor.needsUpdate = true;

    this.impactSparkInst.count = sparkN;
    this.impactSparkInst.instanceMatrix.needsUpdate = true;
  }

  private updateExplosions(explosions: ExplosionEvent[]): void {
    let n = 0;
    const seen = new Set<number>();
    for (let i = 0; i < explosions.length && n < MAX_EXPLOSIONS; i++) {
      const e = explosions[i];
      seen.add(e.id);
      if (!this.lastExpIds.has(e.id)) {
        const heavy = e.kind === 'SHELL' || e.kind === 'VEHICLE' || e.kind === 'FPV' || e.kind === 'COLLAPSE';
        const amp = heavy ? 0.86 : 0.28;
        this.shakeStrength = Math.min(1.35, this.shakeStrength + amp);

        // Spawn thick dramatic dark soot/dirt blast plumes lingering above impact
        const puffCount = heavy ? 6 : 3;
        for (let k = 0; k < puffCount && this.localPuffs.length < 220; k++) {
          this.localPuffs.push({
            x: e.x + (Math.random() - 0.5) * e.radius * 0.65,
            y: e.y + 0.6 + Math.random() * 1.1,
            z: e.z + (Math.random() - 0.5) * e.radius * 0.65,
            vx: (Math.random() - 0.5) * (heavy ? 3.2 : 1.8),
            vy: (heavy ? 3.4 : 2.0) + Math.random() * 2.2,
            vz: (Math.random() - 0.5) * (heavy ? 3.2 : 1.8),
            age: 0,
            life: heavy ? 4.4 + Math.random() * 1.6 : 2.3 + Math.random() * 0.9,
            size: heavy ? e.radius * 0.65 + 1.05 : 1.05,
            dark: true,
          });
        }
      }

      const life = Math.max(0.01, e.maxTtl);
      const p = Math.max(0, Math.min(1, 1 - e.ttl / life));
      const inv = 1 - p;

      const coreScale = Math.max(0.08, e.radius * (0.36 + p * 0.72) * inv * 1.55);
      const outerScale = Math.max(0.08, e.radius * (0.56 + p * 1.25) * (inv + 0.22));
      const ringScale = Math.max(0.15, e.radius * (0.65 + p * 2.35));

      this.dummy.position.set(e.x, e.y + 0.8 + p * 1.6, e.z);
      this.dummy.rotation.set(p * 2.1, p * 2.5, 0);
      this.dummy.scale.set(coreScale, coreScale * 0.95, coreScale);
      this.dummy.updateMatrix();
      this.expCoreInst.setMatrixAt(n, this.dummy.matrix);

      this.dummy.position.set(e.x, e.y + 1.2 + p * 2.8, e.z);
      this.dummy.scale.set(outerScale, outerScale * 0.88, outerScale);
      this.dummy.updateMatrix();
      this.expOuterInst.setMatrixAt(n, this.dummy.matrix);

      this.dummy.position.set(e.x, e.y + 0.3, e.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(ringScale, 1, ringScale);
      this.dummy.updateMatrix();
      this.expRingInst.setMatrixAt(n, this.dummy.matrix);
      n++;
    }
    this.lastExpIds = seen;

    this.expCoreInst.count = n;
    this.expOuterInst.count = n;
    this.expRingInst.count = n;
    this.expCoreInst.instanceMatrix.needsUpdate = true;
    this.expOuterInst.instanceMatrix.needsUpdate = true;
    this.expRingInst.instanceMatrix.needsUpdate = true;
  }

  private updateSmokes(
    smokes: SmokeCloud[],
    wrecks: RenderSnapshot['wrecks'],
    artilleryStrikes: RenderSnapshot['artilleryStrikes'],
    dtSec: number
  ): void {
    let n = 0;

    // Gritty heavy dark wreck smoke plumes
    for (let i = 0; i < wrecks.length && this.localPuffs.length < 180; i++) {
      if (Math.random() < dtSec * 2.4) {
        const w = wrecks[i];
        this.localPuffs.push({
          x: w.x + (Math.random() - 0.5) * 0.9,
          y: w.y + 1.35,
          z: w.z + (Math.random() - 0.5) * 0.9,
          vx: (Math.random() - 0.5) * 1.1 + 0.35,
          vy: 2.1 + Math.random() * 1.3,
          vz: (Math.random() - 0.5) * 1.1,
          age: 0,
          life: 3.6,
          size: 1.15,
          dark: true,
        });
      }
    }

    // Translucent flattened tactical smoke clouds + compact warm-orange artillery marker smoke
    for (let i = 0; i < smokes.length && n < MAX_SMOKES - 4; i++) {
      const s = smokes[i];
      const fade = Math.min(1, s.ttl / Math.max(0.5, s.maxTtl * 0.28));
      const grow = Math.min(1, (s.maxTtl - s.ttl) / 1.4);
      const r = s.radius * (0.48 + grow * 0.52) * (0.45 + fade * 0.55);

      const isTargetMarker = artilleryStrikes.some(
        (st) => Math.hypot(st.x - s.x, st.z - s.z) <= 2.5
      );

      for (let k = 0; k < 4; k++) {
        const ang = (k / 4) * Math.PI * 2 + this.animTime * (isTargetMarker ? 0.45 : 0.14) + s.id;
        if (isTargetMarker) {
          // Compact warm-orange wispy flare smoke marking artillery target center
          const drift = (k + 0.5) * 0.42;
          const ox = Math.cos(ang) * drift * 0.65;
          const oz = Math.sin(ang) * drift * 0.65;
          const oy = 0.45 + k * 0.95 + Math.sin(this.animTime * 2.6 + k) * 0.18;
          const flareScale = Math.max(0.55, r * (0.34 - k * 0.035));
          this.dummy.position.set(s.x + ox, s.y + oy, s.z + oz);
          this.dummy.rotation.set(ang * 0.5, ang, k * 0.4);
          this.dummy.scale.set(flareScale, flareScale * 0.62, flareScale);
          this.dummy.updateMatrix();
          this.smokeInst.setMatrixAt(n, this.dummy.matrix);
          const bright = 1.0 - k * 0.08;
          this.tempColor.setRGB(0.95 * bright, 0.42 * bright, 0.12 * bright);
          this.smokeInst.setColorAt(n, this.tempColor);
          n++;
        } else {
          // Muted grey-olive flattened tactical screening haze (keeps units/streets legible)
          const off = k === 0 ? 0 : r * 0.34;
          const sx = s.x + Math.cos(ang) * off;
          const sz = s.z + Math.sin(ang) * off;
          const sy = s.y + (k === 0 ? r * 0.24 : r * 0.16 + (k % 2) * 0.2);
          this.dummy.position.set(sx, sy, sz);
          this.dummy.rotation.set(ang * 0.5, ang, k * 0.4);
          const puffScale = k === 0 ? r * 0.48 : r * 0.42;
          this.dummy.scale.set(puffScale, puffScale * 0.48, puffScale);
          this.dummy.updateMatrix();
          this.smokeInst.setMatrixAt(n, this.dummy.matrix);
          const shade = k === 0 ? 0.46 : 0.52 - (k % 2) * 0.04;
          this.tempColor.setRGB(shade, shade * 0.99, shade * 0.93);
          this.smokeInst.setColorAt(n, this.tempColor);
          n++;
        }
      }
    }

    // Advance & render local damage/explosion/wreck soot smoke puffs
    for (let i = this.localPuffs.length - 1; i >= 0; i--) {
      const p = this.localPuffs[i];
      p.age += dtSec;
      if (p.age >= p.life) {
        this.localPuffs.splice(i, 1);
        continue;
      }
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.z += p.vz * dtSec;
      if (n < MAX_SMOKES) {
        const frac = p.age / p.life;
        const sc = p.size * (0.52 + frac * 1.2) * (1 - frac * 0.42);
        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.rotation.set(frac, frac * 1.5, 0);
        this.dummy.scale.set(sc, sc * 0.62, sc);
        this.dummy.updateMatrix();
        this.smokeInst.setMatrixAt(n, this.dummy.matrix);
        const v = p.dark ? 0.14 + frac * 0.16 : 0.50;
        this.tempColor.setRGB(v, v * 0.96, v * 0.90);
        this.smokeInst.setColorAt(n, this.tempColor);
        n++;
      }
    }

    this.smokeInst.count = n;
    this.smokeInst.instanceMatrix.needsUpdate = true;
    if (this.smokeInst.instanceColor) this.smokeInst.instanceColor.needsUpdate = true;

    void this.upVec;
    void ((): Faction => 'WEST');
  }

  public dispose(): void {
    const insts = [
      this.torsoInst,
      this.headInst,
      this.helmetInst,
      this.legLeftInst,
      this.legRightInst,
      this.gunInst,
      this.markerInst,
      this.shoulderInst,
      this.medicPackInst,
      this.antennaInst,
      this.contactShadowInst,
      this.stretcherBedInst,
      this.stretcherPoleInst,
      this.selectRingInst,
      this.downedRingInst,
      this.tracerInst,
      this.muzzleFlashInst,
      this.impactDirtInst,
      this.impactSparkInst,
      this.smokeInst,
      this.expCoreInst,
      this.expOuterInst,
      this.expRingInst,
    ];
    for (const inst of insts) {
      inst.geometry.dispose();
      (inst.material as THREE.Material).dispose();
    }
    this.modelLibrary.dispose();
    this.ropeGeo.dispose();
    (this.ropeLines.material as THREE.Material).dispose();
    this.trailGeo.dispose();
    (this.trailLines.material as THREE.Material).dispose();
    for (const b of this.squadBadges.values()) {
      b.tex.dispose();
      (b.sprite.material as THREE.SpriteMaterial).dispose();
    }
    this.squadBadges.clear();
  }
}
