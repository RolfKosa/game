import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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
import {
  createContactShadowTexture,
  createFireballAtlasTexture,
  createMuzzleFlashTexture,
  createRedCrossTexture,
  createShockwaveTexture,
  createSmokeAtlasTexture,
  createSoldierCamoTexture,
  createSoldierHeadTexture,
} from './textures';

/**
 * Merges static part geometries into a single non-indexed BufferGeometry containing
 * only position, normal, and uv attributes so InstancedMesh rendering stays at 1 draw call.
 */
function mergeNormalizedGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  for (const raw of parts) {
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        g.deleteAttribute(key);
      }
    }
    prepared.push(g);
    raw.dispose();
  }
  const merged = mergeGeometries(prepared, false);
  for (const g of prepared) g.dispose();
  if (!merged) {
    throw new Error('Failed to merge soldier sub-geometries');
  }
  return merged;
}

function buildSoldierTorsoGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Tapered combat tunic
  const tunic = new THREE.BoxGeometry(0.44, 0.56, 0.28, 1, 2, 1);
  const pos = tunic.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > 0.1) {
      pos.setX(i, pos.getX(i) * 1.15);
      pos.setZ(i, pos.getZ(i) * 0.94);
    } else if (y < -0.1) {
      pos.setX(i, pos.getX(i) * 0.84);
      pos.setZ(i, pos.getZ(i) * 0.86);
    } else {
      pos.setZ(i, pos.getZ(i) * 1.06);
    }
  }
  tunic.computeVertexNormals();
  parts.push(tunic);

  // Front & back ballistic plate carrier panels
  const plateF = new THREE.BoxGeometry(0.36, 0.36, 0.08);
  plateF.translate(0, 0.03, 0.145);
  parts.push(plateF);
  const plateB = new THREE.BoxGeometry(0.35, 0.35, 0.07);
  plateB.translate(0, 0.04, -0.14);
  parts.push(plateB);

  // Shoulder pads / harness straps
  for (const sx of [-0.14, 0.14]) {
    const strap = new THREE.BoxGeometry(0.08, 0.08, 0.30);
    strap.translate(sx, 0.25, 0);
    parts.push(strap);
  }

  // 3 angled chest mag pouches
  for (const px of [-0.105, 0, 0.105]) {
    const pouch = new THREE.BoxGeometry(0.085, 0.14, 0.065);
    pouch.translate(px, -0.05, 0.195);
    parts.push(pouch);
  }

  // Tactical hip belt + side utility pouches
  const belt = new THREE.BoxGeometry(0.42, 0.075, 0.28);
  belt.translate(0, -0.23, 0);
  parts.push(belt);
  for (const sx of [-0.22, 0.22]) {
    const sp = new THREE.BoxGeometry(0.07, 0.11, 0.12);
    sp.translate(sx, -0.22, 0.02);
    parts.push(sp);
  }

  // Molded assault daypack on rear
  const pack = new THREE.BoxGeometry(0.30, 0.34, 0.14);
  pack.translate(0, 0.04, -0.22);
  parts.push(pack);

  // Neck collar
  const neck = new THREE.CylinderGeometry(0.095, 0.11, 0.09, 7);
  neck.translate(0, 0.31, 0);
  parts.push(neck);

  return mergeNormalizedGeos(parts);
}

function buildSoldierArmsGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Right aiming arm (upper arm down-forward + bent forearm gripping rifle pistol grip)
  const rShoulder = new THREE.SphereGeometry(0.085, 7, 6);
  rShoulder.translate(0.25, 0.16, 0.01);
  parts.push(rShoulder);
  const rUpper = new THREE.CylinderGeometry(0.062, 0.054, 0.28, 7);
  rUpper.rotateX(0.55);
  rUpper.rotateZ(-0.22);
  rUpper.translate(0.24, 0.07, 0.10);
  parts.push(rUpper);
  const rFore = new THREE.CylinderGeometry(0.052, 0.045, 0.24, 7);
  rFore.rotateX(Math.PI * 0.48);
  rFore.rotateY(-0.35);
  rFore.translate(0.18, -0.01, 0.24);
  parts.push(rFore);
  const rHand = new THREE.BoxGeometry(0.07, 0.07, 0.08);
  rHand.translate(0.13, 0.0, 0.31);
  parts.push(rHand);

  // Left support arm reaching across chest to forward handguard
  const lShoulder = new THREE.SphereGeometry(0.085, 7, 6);
  lShoulder.translate(-0.25, 0.16, 0.01);
  parts.push(lShoulder);
  const lUpper = new THREE.CylinderGeometry(0.062, 0.054, 0.30, 7);
  lUpper.rotateX(0.85);
  lUpper.rotateZ(0.45);
  lUpper.translate(-0.18, 0.08, 0.14);
  parts.push(lUpper);
  const lFore = new THREE.CylinderGeometry(0.052, 0.044, 0.30, 7);
  lFore.rotateX(Math.PI * 0.46);
  lFore.rotateY(0.68);
  lFore.translate(0.02, 0.02, 0.34);
  parts.push(lFore);
  const lHand = new THREE.BoxGeometry(0.07, 0.068, 0.08);
  lHand.translate(0.12, 0.03, 0.46);
  parts.push(lHand);

  return mergeNormalizedGeos(parts);
}

function buildSoldierHelmetGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const helmetPts = [
    new THREE.Vector2(0.14, -0.025),
    new THREE.Vector2(0.185, -0.04),
    new THREE.Vector2(0.205, 0.015),
    new THREE.Vector2(0.18, 0.105),
    new THREE.Vector2(0.105, 0.165),
    new THREE.Vector2(0.001, 0.175),
  ];
  parts.push(new THREE.LatheGeometry(helmetPts, 10));

  // Forehead NVG mount shroud bracket
  const nvg = new THREE.BoxGeometry(0.085, 0.085, 0.045);
  nvg.translate(0, 0.05, 0.185);
  parts.push(nvg);

  // Side accessory rails & tactical comms headset ear-muffs
  for (const sx of [-1, 1]) {
    const rail = new THREE.BoxGeometry(0.028, 0.035, 0.17);
    rail.translate(sx * 0.19, 0.01, 0.0);
    parts.push(rail);
    const muff = new THREE.CylinderGeometry(0.055, 0.055, 0.055, 7);
    muff.rotateZ(Math.PI * 0.5);
    muff.translate(sx * 0.165, -0.055, -0.01);
    parts.push(muff);
  }
  return mergeNormalizedGeos(parts);
}

function buildSoldierLegGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Tapered combat trouser thigh
  const thigh = new THREE.CylinderGeometry(0.09, 0.075, 0.28, 7);
  thigh.translate(0, -0.14, 0);
  parts.push(thigh);

  // Molded tactical knee pad
  const knee = new THREE.SphereGeometry(0.068, 6, 5);
  knee.scale(0.95, 1.0, 0.85);
  knee.translate(0, -0.28, 0.042);
  parts.push(knee);

  // Lower shin trouser
  const shin = new THREE.CylinderGeometry(0.072, 0.058, 0.22, 7);
  shin.translate(0, -0.39, 0);
  parts.push(shin);

  // Combat boot ankle + forward foot
  const boot = new THREE.BoxGeometry(0.115, 0.095, 0.22);
  boot.translate(0, -0.495, 0.048);
  parts.push(boot);

  return mergeNormalizedGeos(parts);
}

function buildRifleGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stock = new THREE.BoxGeometry(0.05, 0.095, 0.20);
  stock.translate(0, -0.01, -0.28);
  parts.push(stock);
  const rec = new THREE.BoxGeometry(0.058, 0.088, 0.26);
  rec.translate(0, 0.01, -0.05);
  parts.push(rec);
  const grip = new THREE.BoxGeometry(0.04, 0.10, 0.045);
  grip.rotateX(0.28);
  grip.translate(0, -0.065, -0.14);
  parts.push(grip);
  const mag = new THREE.BoxGeometry(0.036, 0.15, 0.058);
  mag.rotateX(-0.22);
  mag.translate(0, -0.085, 0.0);
  parts.push(mag);
  const guard = new THREE.BoxGeometry(0.052, 0.068, 0.24);
  guard.translate(0, 0.012, 0.19);
  parts.push(guard);
  const barrel = new THREE.CylinderGeometry(0.016, 0.018, 0.30, 6);
  barrel.rotateX(Math.PI * 0.5);
  barrel.translate(0, 0.018, 0.42);
  parts.push(barrel);
  const flash = new THREE.CylinderGeometry(0.022, 0.018, 0.055, 6);
  flash.rotateX(Math.PI * 0.5);
  flash.translate(0, 0.018, 0.57);
  parts.push(flash);
  const optic = new THREE.BoxGeometry(0.046, 0.052, 0.085);
  optic.translate(0, 0.075, -0.04);
  parts.push(optic);
  return mergeNormalizedGeos(parts);
}

function buildMgGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stock = new THREE.BoxGeometry(0.06, 0.11, 0.22);
  stock.translate(0, -0.01, -0.32);
  parts.push(stock);
  const rec = new THREE.BoxGeometry(0.085, 0.105, 0.34);
  rec.translate(0, 0.01, -0.06);
  parts.push(rec);
  const ammoBox = new THREE.BoxGeometry(0.11, 0.14, 0.11);
  ammoBox.translate(-0.075, -0.065, 0.02);
  parts.push(ammoBox);
  const shroud = new THREE.CylinderGeometry(0.036, 0.04, 0.32, 7);
  shroud.rotateX(Math.PI * 0.5);
  shroud.translate(0, 0.018, 0.26);
  parts.push(shroud);
  const barrel = new THREE.CylinderGeometry(0.02, 0.024, 0.34, 6);
  barrel.rotateX(Math.PI * 0.5);
  barrel.translate(0, 0.022, 0.56);
  parts.push(barrel);
  // Folded bipod legs under muzzle
  for (const sx of [-0.032, 0.032]) {
    const leg = new THREE.CylinderGeometry(0.009, 0.009, 0.24, 4);
    leg.rotateX(Math.PI * 0.5);
    leg.translate(sx, -0.032, 0.42);
    parts.push(leg);
  }
  const handle = new THREE.BoxGeometry(0.045, 0.045, 0.09);
  handle.translate(0, 0.082, 0.04);
  parts.push(handle);
  return mergeNormalizedGeos(parts);
}

function buildAtGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Shoulder-fired rocket launcher tube
  const tube = new THREE.CylinderGeometry(0.056, 0.052, 1.08, 8);
  tube.rotateX(Math.PI * 0.5);
  tube.translate(0, 0, 0.08);
  parts.push(tube);
  // Rear venturi exhaust cone
  const cone = new THREE.CylinderGeometry(0.055, 0.088, 0.16, 8);
  cone.rotateX(Math.PI * 0.5);
  cone.translate(0, 0, -0.52);
  parts.push(cone);
  // Front protective collar & warhead cap
  const frontRing = new THREE.CylinderGeometry(0.072, 0.072, 0.08, 8);
  frontRing.rotateX(Math.PI * 0.5);
  frontRing.translate(0, 0, 0.58);
  parts.push(frontRing);
  // Optical sight + trigger grip
  const sight = new THREE.BoxGeometry(0.055, 0.085, 0.12);
  sight.translate(-0.065, 0.045, 0.14);
  parts.push(sight);
  const grip = new THREE.BoxGeometry(0.04, 0.11, 0.055);
  grip.translate(0, -0.095, 0.14);
  parts.push(grip);
  return mergeNormalizedGeos(parts);
}

function buildSniperGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stock = new THREE.BoxGeometry(0.05, 0.10, 0.28);
  stock.translate(0, -0.015, -0.28);
  parts.push(stock);
  const rec = new THREE.BoxGeometry(0.056, 0.08, 0.34);
  rec.translate(0, 0.008, -0.02);
  parts.push(rec);
  const barrel = new THREE.CylinderGeometry(0.014, 0.018, 0.62, 6);
  barrel.rotateX(Math.PI * 0.5);
  barrel.translate(0, 0.018, 0.44);
  parts.push(barrel);
  const supp = new THREE.CylinderGeometry(0.024, 0.024, 0.18, 7);
  supp.rotateX(Math.PI * 0.5);
  supp.translate(0, 0.018, 0.80);
  parts.push(supp);
  const scope = new THREE.CylinderGeometry(0.028, 0.024, 0.28, 7);
  scope.rotateX(Math.PI * 0.5);
  scope.translate(0, 0.082, 0.02);
  parts.push(scope);
  const bipod = new THREE.BoxGeometry(0.08, 0.04, 0.18);
  bipod.translate(0, -0.032, 0.32);
  parts.push(bipod);
  return mergeNormalizedGeos(parts);
}

const MAX_SOLDIERS = 512;
const MAX_STRETCHERS = 48;
const MAX_TRACERS = 512;
const MAX_MUZZLES = 192;
const MAX_IMPACTS = 192;
const MAX_SMOKES = 720;
const MAX_FIRE = 220;
const MAX_EXPLOSIONS = 96;
const MAX_ROPE_SEGS = 96;
const MAX_TRAIL_SEGS = 256;
const MAX_SELECT_RINGS = 128;

const SOLDIER_SCALE = 1.25;
const FOG_COLOR_HEX = 0x869498;
const FOG_DENSITY = 0.0016;

export interface FlashEvent {
  x: number;
  y: number;
  z: number;
  color: number;
  intensity: number;
  distance: number;
  life: number;
}

interface BillboardPool {
  mesh: THREE.InstancedMesh;
  aVfx: Float32Array;
  vfxAttr: THREE.InstancedBufferAttribute;
}

function createBillboardVfxMesh(
  texture: THREE.Texture,
  maxCount: number,
  blending: THREE.Blending,
  isAtlas: boolean
): BillboardPool {
  const geo = new THREE.PlaneGeometry(1, 1);
  const aVfx = new Float32Array(maxCount * 4);
  const vfxAttr = new THREE.InstancedBufferAttribute(aVfx, 4);
  vfxAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aVfx', vfxAttr);

  const isAdditive = blending === THREE.AdditiveBlending;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: texture },
      uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
      uFogDensity: { value: FOG_DENSITY },
      uIsAtlas: { value: isAtlas ? 1.0 : 0.0 },
      uAdditive: { value: isAdditive ? 1.0 : 0.0 },
    },
    vertexShader: `
      attribute vec4 aVfx;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vBoost;
      varying vec3 vColor;
      varying float vFogDepth;
      uniform float uIsAtlas;

      void main() {
        vec3 camRight = vec3(modelViewMatrix[0][0], modelViewMatrix[1][0], modelViewMatrix[2][0]);
        vec3 camUp = vec3(modelViewMatrix[0][1], modelViewMatrix[1][1], modelViewMatrix[2][1]);
        vec3 worldCenter = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sx = length(instanceMatrix[0].xyz);
        float sy = length(instanceMatrix[1].xyz);
        float c = cos(aVfx.y);
        float s = sin(aVfx.y);
        vec2 rot = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * vec2(sx, sy);
        vec3 worldPos = worldCenter + camRight * rot.x + camUp * rot.y;
        vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        vFogDepth = -mvPosition.z;

        if (uIsAtlas > 0.5) {
          float frame = floor(mod(aVfx.z + 0.01, 4.0));
          vec2 tile = vec2(mod(frame, 2.0), floor(frame * 0.5));
          vUv = (uv * 0.48 + 0.01) + tile * 0.5;
        } else {
          vUv = uv;
        }

        vAlpha = aVfx.x;
        vBoost = aVfx.w;
        #ifdef USE_INSTANCING_COLOR
          vColor = instanceColor;
        #else
          vColor = vec3(1.0);
        #endif
      }
    `,
    fragmentShader: `
      uniform sampler2D uTex;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uAdditive;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vBoost;
      varying vec3 vColor;
      varying float vFogDepth;

      void main() {
        vec4 tex = texture2D(uTex, vUv);
        float alpha = tex.a * vAlpha;
        if (alpha < 0.004) discard;
        vec3 col = tex.rgb * vColor * (1.0 + vBoost);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        fogFactor = clamp(fogFactor, 0.0, 1.0);
        if (uAdditive > 0.5) {
          col *= (1.0 - fogFactor);
        } else {
          col = mix(col, uFogColor, fogFactor);
        }
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, maxCount);
  // Force Three.js to allocate instanceColor buffer & enable USE_INSTANCING_COLOR from frame 0
  mesh.setColorAt(0, new THREE.Color(0xffffff));
  mesh.count = 0;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = isAdditive ? 9 : 7;
  return { mesh, aVfx, vfxAttr };
}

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
  dirt?: boolean;
  roll: number;
  spin: number;
  frame: number;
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

  // Instanced sculpted soldiers (material.color = 0xffffff when using setColorAt!)
  private readonly torsoInst: THREE.InstancedMesh;
  private readonly armsInst: THREE.InstancedMesh;
  private readonly headInst: THREE.InstancedMesh;
  private readonly helmetInst: THREE.InstancedMesh;
  private readonly legLeftInst: THREE.InstancedMesh;
  private readonly legRightInst: THREE.InstancedMesh;
  private readonly rifleInst: THREE.InstancedMesh;
  private readonly mgInst: THREE.InstancedMesh;
  private readonly atInst: THREE.InstancedMesh;
  private readonly sniperInst: THREE.InstancedMesh;
  private readonly markerInst: THREE.InstancedMesh;
  private readonly shoulderInst: THREE.InstancedMesh;
  private readonly medicPackInst: THREE.InstancedMesh;
  private readonly antennaInst: THREE.InstancedMesh;
  private readonly contactShadowInst: THREE.InstancedMesh;
  private readonly weaponMat: THREE.MeshStandardMaterial;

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

  // Tracers, muzzle flashes, impacts, smoke, fireballs, shockwave rings (billboard quads = 2 tris/particle!)
  private readonly tracerInst: THREE.InstancedMesh;
  private readonly muzzlePool: BillboardPool;
  private readonly impactDirtPool: BillboardPool;
  private readonly impactSparkInst: THREE.InstancedMesh;
  private readonly smokePool: BillboardPool;
  private readonly firePool: BillboardPool;
  private readonly expRingInst: THREE.InstancedMesh;
  private readonly expRingAlpha: Float32Array;
  private readonly expRingAlphaAttr: THREE.InstancedBufferAttribute;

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
  private readonly flashEvents: FlashEvent[] = [];

  private readonly contactShadowTex = createContactShadowTexture();
  private readonly smokeAtlasTex = createSmokeAtlasTexture();
  private readonly fireballAtlasTex = createFireballAtlasTexture();
  private readonly muzzleFlashTex = createMuzzleFlashTexture();
  private readonly shockwaveTex = createShockwaveTexture();
  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly tempVecA = new THREE.Vector3();
  private readonly tempVecB = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly tempQuat = new THREE.Quaternion();

  private animTime = 0;
  private shakeStrength = 0;
  private lastExpIds = new Set<number>();
  private lastMuzzleFlashIds = new Set<number>();

  constructor(private readonly getHeightAt: (x: number, z: number) => number = () => 0) {
    this.group.name = 'units-root';

    const camoTex = createSoldierCamoTexture();
    const headTex = createSoldierHeadTexture();
    const crossTex = createRedCrossTexture();

    const makeCamoStd = () =>
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: camoTex.map,
        bumpMap: camoTex.bumpMap,
        bumpScale: 0.08,
        roughness: 0.88,
        metalness: 0.04,
      });

    // Sculpted modern infantry geometries scaled by SOLDIER_SCALE (1.25x heroic RTS readability)
    const torsoGeo = buildSoldierTorsoGeo();
    torsoGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);

    const armsGeo = buildSoldierArmsGeo();
    armsGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);

    const headGeo = new THREE.SphereGeometry(0.145 * SOLDIER_SCALE, 10, 8);
    // Align sphere UV face region toward +Z
    headGeo.rotateY(-Math.PI * 0.5);

    const helmetGeo = buildSoldierHelmetGeo();
    helmetGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);

    const legGeo = buildSoldierLegGeo();
    legGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);

    const rifleGeo = buildRifleGeo();
    rifleGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);
    const mgGeo = buildMgGeo();
    mgGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);
    const atGeo = buildAtGeo();
    atGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);
    const sniperGeo = buildSniperGeo();
    sniperGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);

    // Subtle tactical faction IFF tape rings (helmet rim band + left upper-sleeve tape)
    const markerGeo = new THREE.CylinderGeometry(
      0.194 * SOLDIER_SCALE,
      0.204 * SOLDIER_SCALE,
      0.044 * SOLDIER_SCALE,
      12,
      1,
      true
    );
    const shoulderGeo = new THREE.CylinderGeometry(
      0.076 * SOLDIER_SCALE,
      0.072 * SOLDIER_SCALE,
      0.068 * SOLDIER_SCALE,
      8,
      1,
      true
    );

    const medicPackGeo = new THREE.BoxGeometry(0.32 * SOLDIER_SCALE, 0.34 * SOLDIER_SCALE, 0.16 * SOLDIER_SCALE);
    const antennaGeo = mergeNormalizedGeos([
      (() => {
        const box = new THREE.BoxGeometry(0.24, 0.28, 0.13);
        box.translate(0, -0.34, 0);
        return box;
      })(),
      (() => {
        const whip = new THREE.CylinderGeometry(0.012, 0.018, 0.92, 4);
        whip.translate(0.08, 0.20, 0);
        return whip;
      })(),
    ]);
    antennaGeo.scale(SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE);

    this.weaponMat = new THREE.MeshStandardMaterial({
      color: 0x202428,
      roughness: 0.44,
      metalness: 0.56,
    });

    const iffMat = () =>
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.55,
        metalness: 0.06,
        side: THREE.DoubleSide,
      });

    // Soldier body parts
    this.torsoInst = new THREE.InstancedMesh(torsoGeo, makeCamoStd(), MAX_SOLDIERS);
    this.armsInst = new THREE.InstancedMesh(armsGeo, makeCamoStd(), MAX_SOLDIERS);
    this.headInst = new THREE.InstancedMesh(
      headGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, map: headTex, roughness: 0.72, metalness: 0.08 }),
      MAX_SOLDIERS
    );
    this.helmetInst = new THREE.InstancedMesh(helmetGeo, makeCamoStd(), MAX_SOLDIERS);
    this.legLeftInst = new THREE.InstancedMesh(legGeo, makeCamoStd(), MAX_SOLDIERS);
    this.legRightInst = new THREE.InstancedMesh(legGeo, makeCamoStd(), MAX_SOLDIERS);

    this.rifleInst = new THREE.InstancedMesh(rifleGeo, this.weaponMat, MAX_SOLDIERS);
    this.mgInst = new THREE.InstancedMesh(mgGeo, this.weaponMat, MAX_SOLDIERS);
    this.atInst = new THREE.InstancedMesh(atGeo, this.weaponMat, MAX_SOLDIERS);
    this.sniperInst = new THREE.InstancedMesh(sniperGeo, this.weaponMat, MAX_SOLDIERS);

    // Authentic subtle faction IFF tape bands
    this.markerInst = new THREE.InstancedMesh(markerGeo, iffMat(), MAX_SOLDIERS);
    this.shoulderInst = new THREE.InstancedMesh(shoulderGeo, iffMat(), MAX_SOLDIERS);

    // Medic trauma backpack with Red Cross panel
    this.medicPackInst = new THREE.InstancedMesh(
      medicPackGeo,
      new THREE.MeshStandardMaterial({ map: crossTex, color: 0xe6dfd0, roughness: 0.85 }),
      MAX_SOLDIERS
    );
    // FPV operator radio pack + dark whip antenna
    this.antennaInst = new THREE.InstancedMesh(
      antennaGeo,
      new THREE.MeshStandardMaterial({ color: 0x3b4032, roughness: 0.72, metalness: 0.25 }),
      MAX_SOLDIERS
    );

    for (const inst of [
      this.torsoInst,
      this.armsInst,
      this.headInst,
      this.helmetInst,
      this.legLeftInst,
      this.legRightInst,
      this.rifleInst,
      this.mgInst,
      this.atInst,
      this.sniperInst,
      this.markerInst,
      this.shoulderInst,
      this.medicPackInst,
      this.antennaInst,
    ]) {
      inst.count = 0;
      inst.castShadow = inst === this.torsoInst;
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

    // Starburst additive muzzle flashes (2-tri billboard quad)
    this.muzzlePool = createBillboardVfxMesh(this.muzzleFlashTex, MAX_MUZZLES, THREE.AdditiveBlending, false);
    this.group.add(this.muzzlePool.mesh);

    // Impact effects: soft billowing earth/dust clouds (2-tri billboard atlas) & golden sparks
    this.impactDirtPool = createBillboardVfxMesh(this.smokeAtlasTex, MAX_IMPACTS, THREE.NormalBlending, true);
    this.group.add(this.impactDirtPool.mesh);

    this.impactSparkInst = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.32, 0),
      new THREE.MeshBasicMaterial({
        color: 0xffe066,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_IMPACTS * 2
    );
    this.impactSparkInst.count = 0;
    this.impactSparkInst.castShadow = false;
    this.impactSparkInst.receiveShadow = false;
    this.impactSparkInst.frustumCulled = false;
    this.group.add(this.impactSparkInst);

    // Volumetric-style soft billowing tactical smoke & soot atlas (2 tris/puff, 90x leaner!)
    this.smokePool = createBillboardVfxMesh(this.smokeAtlasTex, MAX_SMOKES, THREE.NormalBlending, true);
    this.group.add(this.smokePool.mesh);

    // Roaring additive fireball & wreck flame tongues (2-tri billboard atlas)
    this.firePool = createBillboardVfxMesh(this.fireballAtlasTex, MAX_FIRE, THREE.AdditiveBlending, true);
    this.group.add(this.firePool.mesh);

    // Feathered dusty ground shockwave ripple expanding & fading smoothly by instance alpha
    const shockGeo = new THREE.PlaneGeometry(2, 2);
    shockGeo.rotateX(-Math.PI / 2);
    this.expRingAlpha = new Float32Array(MAX_EXPLOSIONS);
    this.expRingAlphaAttr = new THREE.InstancedBufferAttribute(this.expRingAlpha, 1);
    this.expRingAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    shockGeo.setAttribute('aRingAlpha', this.expRingAlphaAttr);
    const shockMat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: this.shockwaveTex },
      },
      vertexShader: `
        attribute float aRingAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aRingAlpha;
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uTex;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uTex, vUv);
          float a = tex.a * vAlpha;
          if (a < 0.004) discard;
          gl_FragColor = vec4(tex.rgb, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.expRingInst = new THREE.InstancedMesh(shockGeo, shockMat, MAX_EXPLOSIONS);
    this.expRingInst.count = 0;
    this.expRingInst.castShadow = false;
    this.expRingInst.receiveShadow = false;
    this.expRingInst.frustumCulled = false;
    this.expRingInst.renderOrder = 5;
    this.group.add(this.expRingInst);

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

  public getTexturedModelsCount(): number {
    return this.modelLibrary.getTexturedModelsCount();
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.modelLibrary.setEnvMap(tex);
    this.weaponMat.envMap = tex;
    this.weaponMat.envMapIntensity = 0.85;
    this.weaponMat.needsUpdate = true;
  }

  public consumeFlashEvents(): FlashEvent[] {
    if (this.flashEvents.length === 0) return [];
    const copy = this.flashEvents.slice();
    this.flashEvents.length = 0;
    return copy;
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
    const fireN = this.updateExplosions(snapshot.explosions);
    this.updateSmokes(snapshot.smokes, snapshot.wrecks, snapshot.artilleryStrikes, dtSec, fireN);
  }

  private updateSoldiers(
    soldiers: SoldierState[],
    squadMap: Map<number, SquadState>,
    soldierMap: Map<number, SoldierState>
  ): void {
    let n = 0;
    let rifleN = 0;
    let mgN = 0;
    let atN = 0;
    let sniperN = 0;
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

      // Rich European theater MultiCam olive-tan (WEST) vs dark EMR forest green (EAST)
      const uniformHex = isWest ? 0x9aa072 : 0x4c5d4e;
      const vestHex = isWest ? 0x7b7152 : 0x3b483d;
      const pantsHex = isWest ? 0x848660 : 0x425144;
      const markerHex = isWest ? 0x2e8fe6 : 0xc93a3a;
      const darkFactor = s.downed ? 0.56 : s.suppression > 55 ? 0.84 : 1.0;

      // Posture & stride animation scaled by SOLDIER_SCALE (1.25x heroic readability)
      const isMoving = s.targetPos !== null && !s.downed && s.posture !== 'CARRIED' && s.posture !== 'DRAGGED';
      const phase = this.animTime * 9.8 + s.id * 1.7;
      const bob = isMoving ? Math.abs(Math.sin(phase)) * 0.055 * SOLDIER_SCALE : 0;
      const stride = isMoving ? Math.sin(phase) * (s.posture === 'CROUCH' ? 0.24 : 0.44) : 0;

      const baseY = s.y;
      let torsoY = baseY + 0.83 * SOLDIER_SCALE + bob;
      let headY = baseY + 1.28 * SOLDIER_SCALE + bob;
      let hipY = baseY + 0.55 * SOLDIER_SCALE + bob * 0.3;
      let tiltX = 0;
      let leftLegRotX = stride;
      let rightLegRotX = -stride;
      let leftLegRotZ = 0;
      let rightLegRotZ = 0;
      let legScaleY = 1.0;
      let armPitch = 0;
      let gunY = baseY + 0.90 * SOLDIER_SCALE + bob;
      let gunZOff = 0.34 * SOLDIER_SCALE;
      let shadowScale = 0.98;

      if (s.posture === 'CROUCH') {
        // Authentic tactical kneeling stance (right knee planted forward, left braced back)
        torsoY = baseY + 0.61 * SOLDIER_SCALE + bob * 0.45;
        headY = baseY + 1.03 * SOLDIER_SCALE + bob * 0.45;
        hipY = baseY + 0.35 * SOLDIER_SCALE;
        leftLegRotX = 0.56 + stride * 0.5;
        rightLegRotX = -0.98 - stride * 0.5;
        legScaleY = 0.78;
        gunY = baseY + 0.68 * SOLDIER_SCALE;
        gunZOff = 0.36 * SOLDIER_SCALE;
        tiltX = 0.20;
        armPitch = -0.14;
        shadowScale = 1.06;
      } else if (s.posture === 'PRONE' || s.posture === 'DOWNED' || s.posture === 'DRAGGED') {
        tiltX = Math.PI * 0.48;
        torsoY = baseY + 0.19 * SOLDIER_SCALE;
        headY = baseY + 0.24 * SOLDIER_SCALE;
        hipY = baseY + 0.15 * SOLDIER_SCALE;
        leftLegRotX = tiltX;
        rightLegRotX = tiltX;
        leftLegRotZ = -0.14;
        rightLegRotZ = 0.14;
        legScaleY = 0.95;
        gunY = baseY + 0.24 * SOLDIER_SCALE;
        gunZOff = 0.52 * SOLDIER_SCALE;
        armPitch = 0.18;
        shadowScale = 1.48;
      } else if (s.posture === 'CARRIED') {
        tiltX = Math.PI * 0.48;
        torsoY = baseY + 0.72 * SOLDIER_SCALE;
        headY = baseY + 0.76 * SOLDIER_SCALE;
        hipY = baseY + 0.68 * SOLDIER_SCALE;
        leftLegRotX = tiltX;
        rightLegRotX = tiltX;
        gunY = baseY + 0.76 * SOLDIER_SCALE;
        shadowScale = 0.72;
      }

      const sinF = Math.sin(s.facing);
      const cosF = Math.cos(s.facing);
      const rightX = cosF;
      const rightZ = -sinF;

      // Ground contact shadow disc
      this.dummy.position.set(s.x, baseY + 0.05, s.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(shadowScale, 1, shadowScale * (tiltX > 0.8 ? 1.45 : 1.0));
      this.dummy.updateMatrix();
      this.contactShadowInst.setMatrixAt(n, this.dummy.matrix);

      // Sculpted plate carrier torso + belt + assault pack
      this.dummy.position.set(s.x, torsoY, s.z);
      this.dummy.rotation.set(tiltX, s.facing, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.torsoInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(uniformHex).multiplyScalar(darkFactor);
      this.torsoInst.setColorAt(n, this.tempColor);

      // Articulated two-handed aiming arms
      const armFwd = tiltX > 0.8 ? 0.18 * SOLDIER_SCALE : 0;
      const armY = tiltX > 0.8 ? torsoY + 0.04 * SOLDIER_SCALE : torsoY + 0.08 * SOLDIER_SCALE;
      this.dummy.position.set(s.x + sinF * armFwd, armY, s.z + cosF * armFwd);
      this.dummy.rotation.set(tiltX > 0.8 ? armPitch : tiltX + armPitch, s.facing, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.armsInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(uniformHex).multiplyScalar(darkFactor * 0.96);
      this.armsInst.setColorAt(n, this.tempColor);

      // Textured head with balaclava & ballistic goggles (neutral white tint preserves skin/goggle colors)
      const headOff = tiltX > 0.8 ? 0.46 * SOLDIER_SCALE : 0;
      const hx = s.x + sinF * headOff;
      const hz = s.z + cosF * headOff;
      this.dummy.position.set(hx, headY, hz);
      this.dummy.rotation.set(0, s.facing, 0);
      this.dummy.scale.set(1, 0.98, 1.02);
      this.dummy.updateMatrix();
      this.headInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setScalar(darkFactor);
      this.headInst.setColorAt(n, this.tempColor);

      // Modern FAST high-cut helmet with NVG shroud, rails & comms ear-muffs
      this.dummy.position.set(hx, headY + 0.045 * SOLDIER_SCALE, hz);
      this.dummy.rotation.set(tiltX > 0.8 ? 0.12 : 0, s.facing, 0);
      this.dummy.scale.set(1, 1, 1.04);
      this.dummy.updateMatrix();
      this.helmetInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(vestHex).multiplyScalar(darkFactor);
      this.helmetInst.setColorAt(n, this.tempColor);

      // Distinct left & right legs with knee pads & boots
      const legOffFwd = tiltX > 0.8 ? -0.26 * SOLDIER_SCALE : 0;
      const hipSep = 0.115 * SOLDIER_SCALE;
      this.tempColor.setHex(pantsHex).multiplyScalar(darkFactor);

      this.dummy.position.set(s.x + sinF * legOffFwd - rightX * hipSep, hipY, s.z + cosF * legOffFwd - rightZ * hipSep);
      this.dummy.rotation.set(leftLegRotX, s.facing, leftLegRotZ);
      this.dummy.scale.set(1, legScaleY, 1);
      this.dummy.updateMatrix();
      this.legLeftInst.setMatrixAt(n, this.dummy.matrix);
      this.legLeftInst.setColorAt(n, this.tempColor);

      this.dummy.position.set(s.x + sinF * legOffFwd + rightX * hipSep, hipY, s.z + cosF * legOffFwd + rightZ * hipSep);
      this.dummy.rotation.set(rightLegRotX, s.facing, rightLegRotZ);
      this.dummy.scale.set(1, legScaleY, 1);
      this.dummy.updateMatrix();
      this.legRightInst.setMatrixAt(n, this.dummy.matrix);
      this.legRightInst.setColorAt(n, this.tempColor);

      // Role-specific sculpted weapons (4 instanced pools)
      const isAt = s.role === 'AT';
      const wSide = (isAt ? 0.20 : 0.13) * SOLDIER_SCALE;
      const wY = isAt ? gunY + 0.13 * SOLDIER_SCALE : gunY;
      const wZ = isAt ? gunZOff - 0.14 * SOLDIER_SCALE : gunZOff;
      this.dummy.position.set(s.x + sinF * wZ + rightX * wSide, wY, s.z + cosF * wZ + rightZ * wSide);
      this.dummy.rotation.set(s.downed ? Math.PI * 0.44 : 0, s.facing, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      if (s.role === 'MG') {
        this.mgInst.setMatrixAt(mgN++, this.dummy.matrix);
      } else if (isAt) {
        this.atInst.setMatrixAt(atN++, this.dummy.matrix);
      } else if (s.role === 'MARKSMAN') {
        this.sniperInst.setMatrixAt(sniperN++, this.dummy.matrix);
      } else {
        this.rifleInst.setMatrixAt(rifleN++, this.dummy.matrix);
      }

      // Subtle tactical helmet rim IFF tape ring
      this.dummy.position.set(hx, headY + 0.05 * SOLDIER_SCALE, hz);
      this.dummy.rotation.set(tiltX > 0.8 ? 0.12 : 0, s.facing, 0);
      this.dummy.scale.set(1, 1, 1.04);
      this.dummy.updateMatrix();
      this.markerInst.setMatrixAt(n, this.dummy.matrix);
      this.tempColor.setHex(s.downed ? 0xd98a22 : markerHex);
      this.markerInst.setColorAt(n, this.tempColor);

      // Subtle left upper-sleeve IFF tape band
      const slFwd = (tiltX > 0.8 ? 0.20 : 0.06) * SOLDIER_SCALE;
      const slY = tiltX > 0.8 ? torsoY + 0.08 * SOLDIER_SCALE : torsoY + 0.18 * SOLDIER_SCALE;
      this.dummy.position.set(s.x + sinF * slFwd - rightX * 0.24 * SOLDIER_SCALE, slY, s.z + cosF * slFwd - rightZ * 0.24 * SOLDIER_SCALE);
      this.dummy.rotation.set(tiltX + 0.45, s.facing, 0.3);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.shoulderInst.setMatrixAt(n, this.dummy.matrix);
      this.shoulderInst.setColorAt(n, this.tempColor);

      // Medic trauma pack with Red Cross emblem
      if ((s.role === 'MEDIC' || s.role === 'STRETCHER') && medicN < MAX_SOLDIERS) {
        this.dummy.position.set(
          s.x - sinF * 0.26 * SOLDIER_SCALE,
          torsoY + 0.04 * SOLDIER_SCALE,
          s.z - cosF * 0.26 * SOLDIER_SCALE
        );
        this.dummy.rotation.set(tiltX, s.facing, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.medicPackInst.setMatrixAt(medicN++, this.dummy.matrix);
      }

      // FPV operator radio pack + whip antenna
      if (s.role === 'FPV_OP' && antN < MAX_SOLDIERS) {
        this.dummy.position.set(
          s.x - sinF * 0.24 * SOLDIER_SCALE,
          torsoY + 0.38 * SOLDIER_SCALE,
          s.z - cosF * 0.24 * SOLDIER_SCALE
        );
        this.dummy.rotation.set(tiltX * 0.5, s.facing, 0);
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
    this.armsInst.count = n;
    this.headInst.count = n;
    this.helmetInst.count = n;
    this.legLeftInst.count = n;
    this.legRightInst.count = n;
    this.rifleInst.count = rifleN;
    this.mgInst.count = mgN;
    this.atInst.count = atN;
    this.sniperInst.count = sniperN;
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
    this.armsInst.instanceMatrix.needsUpdate = true;
    this.headInst.instanceMatrix.needsUpdate = true;
    this.helmetInst.instanceMatrix.needsUpdate = true;
    this.legLeftInst.instanceMatrix.needsUpdate = true;
    this.legRightInst.instanceMatrix.needsUpdate = true;
    this.rifleInst.instanceMatrix.needsUpdate = true;
    this.mgInst.instanceMatrix.needsUpdate = true;
    this.atInst.instanceMatrix.needsUpdate = true;
    this.sniperInst.instanceMatrix.needsUpdate = true;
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
    if (this.armsInst.instanceColor) this.armsInst.instanceColor.needsUpdate = true;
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
        if (vis.smokeAcc > 0.22 && this.localPuffs.length < 280) {
          vis.smokeAcc = 0;
          this.localPuffs.push({
            x: v.x + (Math.random() - 0.5) * 0.8,
            y: v.y + 1.8,
            z: v.z + (Math.random() - 0.5) * 0.8,
            vx: 0.45 + (Math.random() - 0.5) * 0.9,
            vy: 2.2 + Math.random() * 1.5,
            vz: (Math.random() - 0.5) * 0.9,
            age: 0,
            life: 2.8,
            size: 1.25,
            dark: true,
            roll: Math.random() * Math.PI * 2,
            spin: (Math.random() - 0.5) * 0.65,
            frame: Math.floor(Math.random() * 4),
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

  private writeVfxSlot(
    pool: BillboardPool,
    idx: number,
    alpha: number,
    roll: number,
    frame: number,
    boost: number
  ): void {
    const o = idx * 4;
    pool.aVfx[o] = alpha;
    pool.aVfx[o + 1] = roll;
    pool.aVfx[o + 2] = frame;
    pool.aVfx[o + 3] = boost;
  }

  private updateProjectiles(projectiles: RenderSnapshot['projectiles']): void {
    let n = 0;
    let mN = 0;
    const seenMuzzle = new Set<number>();
    const zAxis = this.tempVecA.set(0, 0, 1);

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

      this.tempVecB.set(ux, uy, uz).normalize();
      zAxis.set(0, 0, 1);
      this.tempQuat.setFromUnitVectors(zAxis, this.tempVecB);

      this.dummy.position.set(px, py, pz);
      this.dummy.quaternion.copy(this.tempQuat);
      const thick =
        p.kind === 'SHELL'
          ? 4.2
          : p.kind === 'RPG'
            ? 3.1
            : p.kind === 'AUTOCANNON'
              ? 2.7
              : p.kind === 'CRAM'
                ? 2.4
                : p.kind === 'MG'
                  ? 1.9
                  : 1.45;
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

      // RPG soft curling wispy white-grey smoke puffs along flight path
      if (p.kind === 'RPG' && this.localPuffs.length < 300 && Math.random() < 0.65) {
        this.localPuffs.push({
          x: px - ux * 1.4,
          y: py - uy * 1.4,
          z: pz - uz * 1.4,
          vx: 0.45 + (Math.random() - 0.5) * 0.7,
          vy: 0.65 + Math.random() * 0.6,
          vz: (Math.random() - 0.5) * 0.7,
          age: 0,
          life: 1.35,
          size: 0.95,
          dark: false,
          roll: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 1.2,
          frame: Math.floor(Math.random() * 4),
        });
      }

      // Starburst billboard muzzle flash at active firing origin
      if (p.ttl > maxT * 0.58 && mN < MAX_MUZZLES) {
        const flashFrac = (p.ttl - maxT * 0.58) / (maxT * 0.42);
        const fScale =
          p.kind === 'SHELL'
            ? 5.8 * (0.62 + flashFrac * 0.68)
            : p.kind === 'RPG'
              ? 3.8 * (0.6 + flashFrac * 0.6)
              : p.kind === 'AUTOCANNON'
                ? 2.8 * (0.58 + flashFrac * 0.55)
                : 1.65 * (0.55 + flashFrac * 0.5);
        this.dummy.position.set(p.x1 + ux * 0.45, p.y1 + uy * 0.45, p.z1 + uz * 0.45);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(fScale, fScale, 1);
        this.dummy.updateMatrix();
        this.muzzlePool.mesh.setMatrixAt(mN, this.dummy.matrix);
        this.tempColor.setHex(p.kind === 'SHELL' ? 0xffbe48 : p.kind === 'RPG' ? 0xff7b28 : 0xffe48a);
        this.muzzlePool.mesh.setColorAt(mN, this.tempColor);
        this.writeVfxSlot(this.muzzlePool, mN, Math.min(1, 0.55 + flashFrac * 0.55), i * 1.7 + p.id, 0, 0.75);
        mN++;

        // Dynamic combat PointLight flash on new heavy cannon / RPG / autocannon shots
        if (p.kind === 'SHELL' || p.kind === 'RPG' || p.kind === 'AUTOCANNON') {
          seenMuzzle.add(p.id);
          if (!this.lastMuzzleFlashIds.has(p.id) && this.flashEvents.length < 6) {
            this.flashEvents.push({
              x: p.x1 + ux * 0.6,
              y: p.y1,
              z: p.z1 + uz * 0.6,
              color: p.kind === 'SHELL' ? 0xffb347 : 0xff8a2a,
              intensity: p.kind === 'SHELL' ? 18 : p.kind === 'RPG' ? 12 : 7,
              distance: p.kind === 'SHELL' ? 26 : 16,
              life: p.kind === 'SHELL' ? 0.34 : 0.22,
            });
          }
        }
      }
    }
    this.lastMuzzleFlashIds = seenMuzzle;

    this.tracerInst.count = n;
    this.tracerInst.instanceMatrix.needsUpdate = true;
    if (this.tracerInst.instanceColor) this.tracerInst.instanceColor.needsUpdate = true;

    this.muzzlePool.mesh.count = mN;
    this.muzzlePool.mesh.instanceMatrix.needsUpdate = true;
    if (this.muzzlePool.mesh.instanceColor) this.muzzlePool.mesh.instanceColor.needsUpdate = true;
    this.muzzlePool.vfxAttr.needsUpdate = true;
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
          const s = (0.7 + frac * 1.8) * (0.45 + inv * 0.72);
          this.dummy.position.set(imp.x, imp.y + 0.3 + frac * 0.8, imp.z);
          this.dummy.rotation.set(frac * 3.1 + imp.id, frac * 4.7, imp.id * 0.9);
          this.dummy.scale.set(s, s * 0.38, s * 1.9);
          this.dummy.updateMatrix();
          this.impactSparkInst.setMatrixAt(sparkN++, this.dummy.matrix);

          this.dummy.rotation.set(frac * 2.3, imp.id * 1.7 + 1.2, frac * 3.4);
          this.dummy.scale.set(s * 1.65, s * 0.32, s * 0.72);
          this.dummy.updateMatrix();
          this.impactSparkInst.setMatrixAt(sparkN++, this.dummy.matrix);
        }
      } else if (dirtN < MAX_IMPACTS) {
        // Soft billowing brown-tan earth spray plume (or subtle crimson mist on BLOOD)
        const s = 1.6 + frac * 3.4;
        const alpha = (imp.kind === 'BLOOD' ? 0.58 : 0.72) * Math.min(1, frac * 5.0) * Math.pow(inv, 0.85);
        this.dummy.position.set(imp.x, imp.y + 0.45 + frac * 2.1, imp.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(s, s * 0.95, 1);
        this.dummy.updateMatrix();
        this.impactDirtPool.mesh.setMatrixAt(dirtN, this.dummy.matrix);
        if (imp.kind === 'BLOOD') {
          this.tempColor.setHex(0x8a2424);
        } else {
          this.tempColor.setHex(imp.id % 2 === 0 ? 0x7e6445 : 0x5c462e);
        }
        this.impactDirtPool.mesh.setColorAt(dirtN, this.tempColor);
        this.writeVfxSlot(this.impactDirtPool, dirtN, alpha, imp.id * 1.9 + frac * 0.8, imp.id % 4, 0.0);
        dirtN++;
      }
    }

    this.impactDirtPool.mesh.count = dirtN;
    this.impactDirtPool.mesh.instanceMatrix.needsUpdate = true;
    if (this.impactDirtPool.mesh.instanceColor) this.impactDirtPool.mesh.instanceColor.needsUpdate = true;
    this.impactDirtPool.vfxAttr.needsUpdate = true;

    this.impactSparkInst.count = sparkN;
    this.impactSparkInst.instanceMatrix.needsUpdate = true;
  }

  private updateExplosions(explosions: ExplosionEvent[]): number {
    let ringN = 0;
    let fireN = 0;
    const seen = new Set<number>();

    for (let i = 0; i < explosions.length && ringN < MAX_EXPLOSIONS; i++) {
      const e = explosions[i];
      seen.add(e.id);
      const heavy = e.kind === 'SHELL' || e.kind === 'VEHICLE' || e.kind === 'FPV' || e.kind === 'COLLAPSE';

      if (!this.lastExpIds.has(e.id)) {
        const amp = heavy ? 0.86 : 0.28;
        this.shakeStrength = Math.min(1.35, this.shakeStrength + amp);

        // Trigger warm orange dynamic PointLight illumination on nearby terrain, smoke & units
        this.flashEvents.push({
          x: e.x,
          y: e.y + 1.0,
          z: e.z,
          color: 0xff9a38,
          intensity: heavy ? 32 : 16,
          distance: heavy ? Math.max(28, e.radius * 5.2) : 18,
          life: heavy ? 0.52 : 0.28,
        });

        // Layered churning dark soot + brown earth-dust blast billows lingering above impact
        const puffCount = heavy ? 10 : 5;
        for (let k = 0; k < puffCount && this.localPuffs.length < 340; k++) {
          const ang = (k / puffCount) * Math.PI * 2 + Math.random() * 0.5;
          const isEarth = k % 3 === 0;
          const spd = (heavy ? 1.8 : 1.0) + Math.random() * (heavy ? 2.6 : 1.4);
          this.localPuffs.push({
            x: e.x + Math.cos(ang) * e.radius * (0.2 + Math.random() * 0.45),
            y: e.y + 0.55 + Math.random() * 1.4,
            z: e.z + Math.sin(ang) * e.radius * (0.2 + Math.random() * 0.45),
            vx: 0.65 + Math.cos(ang) * spd,
            vy: (heavy ? 2.6 : 1.6) + Math.random() * (heavy ? 2.8 : 1.5),
            vz: Math.sin(ang) * spd,
            age: 0,
            life: heavy ? 4.8 + Math.random() * 2.2 : 2.6 + Math.random() * 1.1,
            size: heavy ? e.radius * 0.72 + 1.8 + Math.random() * 1.1 : 1.55 + Math.random() * 0.6,
            dark: !isEarth,
            dirt: isEarth,
            roll: Math.random() * Math.PI * 2,
            spin: (Math.random() - 0.5) * 0.7,
            frame: Math.floor(Math.random() * 4),
          });
        }
      }

      const life = Math.max(0.01, e.maxTtl);
      const p = Math.max(0, Math.min(1, 1 - e.ttl / life));
      const inv = 1 - p;

      // Multi-layered roaring additive fireball billboards
      const coreAlpha = Math.pow(inv, 1.35) * 1.05;
      if (fireN < MAX_FIRE && coreAlpha > 0.02) {
        const coreSz = Math.max(0.8, e.radius * (1.2 + p * 1.9));
        this.dummy.position.set(e.x, e.y + 1.1 + p * 2.2, e.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(coreSz, coreSz, 1);
        this.dummy.updateMatrix();
        this.firePool.mesh.setMatrixAt(fireN, this.dummy.matrix);
        this.tempColor.setHex(p < 0.25 ? 0xfff0c4 : 0xffb252);
        this.firePool.mesh.setColorAt(fireN, this.tempColor);
        this.writeVfxSlot(this.firePool, fireN, coreAlpha, p * 0.9 + e.id, e.id % 4, Math.max(0, 1.2 * (1 - p * 2.2)));
        fireN++;
      }

      const lobes = heavy ? 4 : 2;
      for (let k = 0; k < lobes && fireN < MAX_FIRE; k++) {
        const lAlpha = Math.pow(Math.max(0, 1 - p * 1.12), 1.45) * 0.85;
        if (lAlpha <= 0.02) continue;
        const ang = (k / lobes) * Math.PI * 2 + e.id * 1.3;
        const dist = e.radius * (0.28 + p * 0.72);
        const lSz = e.radius * (0.95 + p * 1.65) * (0.85 + (k % 2) * 0.28);
        this.dummy.position.set(
          e.x + Math.cos(ang) * dist,
          e.y + 0.9 + p * (2.2 + k * 0.45),
          e.z + Math.sin(ang) * dist
        );
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(lSz, lSz, 1);
        this.dummy.updateMatrix();
        this.firePool.mesh.setMatrixAt(fireN, this.dummy.matrix);
        this.tempColor.setHex(k % 2 === 0 ? 0xff7b28 : 0xff4612);
        this.firePool.mesh.setColorAt(fireN, this.tempColor);
        this.writeVfxSlot(this.firePool, fireN, lAlpha, ang + p * 1.2, (e.id + k) % 4, 0.35 * inv);
        fireN++;
      }

      // Feathered dusty ground shockwave ripple expanding & fading smoothly
      const ringScale = Math.max(0.5, e.radius * (0.65 + p * 2.55));
      this.dummy.position.set(e.x, e.y + 0.26, e.z);
      this.dummy.rotation.set(0, e.id * 0.7, 0);
      this.dummy.scale.set(ringScale, 1, ringScale);
      this.dummy.updateMatrix();
      this.expRingInst.setMatrixAt(ringN, this.dummy.matrix);
      this.expRingAlpha[ringN] = Math.min(1, p * 6.0) * Math.pow(inv, 1.3) * 0.78;
      ringN++;
    }
    this.lastExpIds = seen;

    this.expRingInst.count = ringN;
    this.expRingInst.instanceMatrix.needsUpdate = true;
    this.expRingAlphaAttr.needsUpdate = true;
    return fireN;
  }

  private updateSmokes(
    smokes: SmokeCloud[],
    wrecks: RenderSnapshot['wrecks'],
    artilleryStrikes: RenderSnapshot['artilleryStrikes'],
    dtSec: number,
    startFireN: number
  ): void {
    let n = 0;
    let fireN = startFireN;

    // Burning wrecks: continuous dark diesel-black soot column + flickering base flame tongues
    for (let i = 0; i < wrecks.length; i++) {
      const w = wrecks[i];
      if (this.localPuffs.length < 300 && Math.random() < dtSec * 3.8) {
        this.localPuffs.push({
          x: w.x + (Math.random() - 0.5) * 1.1,
          y: w.y + 1.35,
          z: w.z + (Math.random() - 0.5) * 1.1,
          vx: 0.65 + (Math.random() - 0.5) * 0.85,
          vy: 2.3 + Math.random() * 1.4,
          vz: (Math.random() - 0.5) * 0.85,
          age: 0,
          life: 4.2 + Math.random() * 1.2,
          size: 1.85 + Math.random() * 0.55,
          dark: true,
          roll: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 0.55,
          frame: Math.floor(Math.random() * 4),
        });
      }
      if (fireN < MAX_FIRE) {
        const flicker = 0.75 + Math.sin(this.animTime * 11 + w.id * 2.7) * 0.25;
        const fSz = 1.65 * flicker;
        this.dummy.position.set(w.x + Math.sin(this.animTime * 5 + w.id) * 0.2, w.y + 1.15, w.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(fSz, fSz * 1.25, 1);
        this.dummy.updateMatrix();
        this.firePool.mesh.setMatrixAt(fireN, this.dummy.matrix);
        this.tempColor.setHex(0xff7824);
        this.firePool.mesh.setColorAt(fireN, this.tempColor);
        this.writeVfxSlot(this.firePool, fireN, 0.52 * flicker, Math.sin(this.animTime * 3 + w.id) * 0.3, Math.floor(this.animTime * 6 + w.id) % 4, 0.25);
        fireN++;
      }
    }

    // Commit shared firePool
    this.firePool.mesh.count = fireN;
    this.firePool.mesh.instanceMatrix.needsUpdate = true;
    if (this.firePool.mesh.instanceColor) this.firePool.mesh.instanceColor.needsUpdate = true;
    this.firePool.vfxAttr.needsUpdate = true;

    // Volumetric-style soft billowing tactical screening smoke + swirling artillery orange flare smoke
    for (let i = 0; i < smokes.length && n < MAX_SMOKES - 9; i++) {
      const s = smokes[i];
      const elapsed = Math.max(0, s.maxTtl - s.ttl);
      const fadeIn = Math.min(1, elapsed / 1.2);
      const fadeOut = Math.min(1, s.ttl / Math.max(0.8, s.maxTtl * 0.3));
      const lifeAlpha = fadeIn * fadeOut;
      const r = s.radius * (0.58 + fadeIn * 0.48) * (0.68 + fadeOut * 0.32);

      const isTargetMarker = artilleryStrikes.some(
        (st) => Math.hypot(st.x - s.x, st.z - s.z) <= 2.8
      );

      const puffs = 9;
      for (let k = 0; k < puffs && n < MAX_SMOKES; k++) {
        if (isTargetMarker) {
          // Swirling rising vibrant burnt-orange flare smoke stream drifting in wind
          const frac = k / (puffs - 1);
          const swirl = this.animTime * 1.4 + k * 0.95 + s.id;
          const windX = frac * 3.8 + Math.cos(swirl) * (0.28 + frac * 0.65);
          const windZ = Math.sin(swirl) * (0.28 + frac * 0.65);
          const oy = 0.55 + frac * 6.8 + Math.sin(this.animTime * 2.4 + k) * 0.2;
          const flareSz = Math.max(1.2, (1.45 + frac * 2.65) * (0.65 + fadeOut * 0.35));
          this.dummy.position.set(s.x + windX, s.y + oy, s.z + windZ);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(flareSz, flareSz * 0.95, 1);
          this.dummy.updateMatrix();
          this.smokePool.mesh.setMatrixAt(n, this.dummy.matrix);
          const warm = 1.0 - frac * 0.22;
          this.tempColor.setRGB(0.95 * warm, 0.36 * warm + frac * 0.08, 0.09 + frac * 0.06);
          this.smokePool.mesh.setColorAt(n, this.tempColor);
          const a = (0.72 * (1 - frac * 0.58)) * lifeAlpha;
          this.writeVfxSlot(this.smokePool, n, a, swirl * 0.35, (s.id + k) % 4, 0.22 * (1 - frac));
          n++;
        } else {
          // Soft billowing tactical screening cloud: dense lower base + warm sunlit upper billows
          const isUpper = k >= 6;
          const ringAng = (k / 6) * Math.PI * 2 + this.animTime * 0.08 + s.id * 1.1;
          const drift = isUpper ? r * 0.26 : k === 0 ? 0 : r * 0.42;
          const windOffX = 0.45 * Math.sin(this.animTime * 0.25 + k + s.id) + (isUpper ? 0.6 : 0);
          const sx = s.x + Math.cos(ringAng) * drift + windOffX;
          const sz = s.z + Math.sin(ringAng) * drift;
          const sy = s.y + (isUpper ? r * 0.52 + (k - 6) * 0.35 : r * 0.22 + (k % 2) * 0.24);
          const puffSz = isUpper ? r * 1.08 : r * (k === 0 ? 1.25 : 0.96);

          this.dummy.position.set(sx, sy, sz);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(puffSz, puffSz * 0.86, 1);
          this.dummy.updateMatrix();
          this.smokePool.mesh.setMatrixAt(n, this.dummy.matrix);

          if (isUpper) {
            // Subtle warm overcast-sunbreak upper rim tint
            this.tempColor.setRGB(0.68, 0.66, 0.61);
          } else {
            const shade = k % 2 === 0 ? 0.54 : 0.48;
            this.tempColor.setRGB(shade, shade * 0.99, shade * 0.94);
          }
          this.smokePool.mesh.setColorAt(n, this.tempColor);
          const a = (isUpper ? 0.32 : 0.38) * lifeAlpha;
          this.writeVfxSlot(
            this.smokePool,
            n,
            a,
            k * 1.4 + this.animTime * (k % 2 === 0 ? 0.08 : -0.07),
            (s.id + k) % 4,
            0.0
          );
          n++;
        }
      }
    }

    // Advance & render local damage/explosion/wreck/RPG soot & dust billows with wind drift & spin
    for (let i = this.localPuffs.length - 1; i >= 0; i--) {
      const p = this.localPuffs[i];
      p.age += dtSec;
      if (p.age >= p.life) {
        this.localPuffs.splice(i, 1);
        continue;
      }
      // Subtle buoyancy + gentle wind advection
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.z += p.vz * dtSec;
      p.vx += (0.65 - p.vx) * Math.min(1, dtSec * 0.85);
      p.vz *= Math.max(0, 1 - dtSec * 0.65);
      p.vy *= Math.max(0.55, 1 - dtSec * 0.22);
      p.roll += p.spin * dtSec;

      if (n < MAX_SMOKES) {
        const frac = p.age / p.life;
        const fadeIn = Math.min(1, frac / 0.14);
        const fadeOut = Math.pow(Math.max(0, 1 - frac), 1.15);
        const sc = p.size * (0.58 + frac * 1.48);

        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(sc, sc * 0.92, 1);
        this.dummy.updateMatrix();
        this.smokePool.mesh.setMatrixAt(n, this.dummy.matrix);

        if (p.dirt) {
          const v = 0.44 - frac * 0.08;
          this.tempColor.setRGB(v * 1.12, v * 0.92, v * 0.72);
        } else if (p.dark) {
          const v = 0.11 + frac * 0.18;
          this.tempColor.setRGB(v, v * 0.96, v * 0.92);
        } else {
          this.tempColor.setRGB(0.62, 0.62, 0.59);
        }
        this.smokePool.mesh.setColorAt(n, this.tempColor);
        const baseA = p.dark ? 0.66 : p.dirt ? 0.56 : 0.42;
        this.writeVfxSlot(this.smokePool, n, baseA * fadeIn * fadeOut, p.roll, p.frame, 0.0);
        n++;
      }
    }

    this.smokePool.mesh.count = n;
    this.smokePool.mesh.instanceMatrix.needsUpdate = true;
    if (this.smokePool.mesh.instanceColor) this.smokePool.mesh.instanceColor.needsUpdate = true;
    this.smokePool.vfxAttr.needsUpdate = true;

    void this.upVec;
    void ((): Faction => 'WEST');
  }

  public dispose(): void {
    const insts = [
      this.torsoInst,
      this.armsInst,
      this.headInst,
      this.helmetInst,
      this.legLeftInst,
      this.legRightInst,
      this.rifleInst,
      this.mgInst,
      this.atInst,
      this.sniperInst,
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
      this.muzzlePool.mesh,
      this.impactDirtPool.mesh,
      this.impactSparkInst,
      this.smokePool.mesh,
      this.firePool.mesh,
      this.expRingInst,
    ];
    for (const inst of insts) {
      inst.geometry.dispose();
      const m = inst.material as THREE.Material;
      if (m !== this.weaponMat) m.dispose();
    }
    this.weaponMat.dispose();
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
