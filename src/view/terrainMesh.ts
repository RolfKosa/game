import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  CELL_SIZE,
  CHUNKS_PER_SIDE,
  CHUNK_CELLS,
  GRID_SIZE,
  MAP_SIZE,
} from '../sim/constants';
import type { PropModelKind } from '../assets/manifest';
import type {
  BuildingState,
  FlagPoint,
  FortificationState,
  RenderSnapshot,
  TreeState,
  TrenchSegment,
  Vec2,
  WreckState,
} from '../sim/types';
import { PropModelLibrary } from './modelLibrary';
import {
  createBarkTextures,
  createBuildingWallTextures,
  createCanvasTentTextures,
  createContactShadowTexture,
  createCorrugatedMetalTextures,
  createCraterDecalTexture,
  createFieldTextures,
  createFoliageTexture,
  createGrassTuftTexture,
  createGroundTextures,
  createPineFoliageTexture,
  createRoadTextures,
  createWoodSandbagTextures,
} from './textures';

// Surface IDs matching world-engine convention (fallback if raw surface is absent)
const SURF_GRASS = 0;
const SURF_RIDGE = 1;
const SURF_ROAD = 2;
const SURF_TRENCH = 3;
const SURF_CRATER = 4;
const SURF_MUD = 5;
const SURF_WATER = 6;

const SUPER_CHUNKS_PER_SIDE = 4; // 4x4 = 16 draw calls for entire terrain
const CHUNKS_PER_SUPER = CHUNKS_PER_SIDE / SUPER_CHUNKS_PER_SIDE; // 4
const SUPER_CELLS = CHUNK_CELLS * CHUNKS_PER_SUPER; // 64
const SUPER_VERTS = SUPER_CELLS + 1; // 65

const MAX_TRENCH_PROPS = 4096;
const MAX_SANDBAGS = 4096;
const MAX_NETS = 512;
const MAX_WIRE_COILS = 1024;
const MAX_TREES = 1024;
const MAX_CRATERS = 512;
const MAX_BUSHES = 1200;
const MAX_GRASS = 480;
const MAX_FENCE_POSTS = 640;
const MAX_FENCE_RAILS = 640;
const MAX_STONE_WALLS = 256;
const MAX_BOULDERS = 384;
const MAX_TELEGRAPH_POLES = 96;
const MAX_BARRELS = 160;
const MAX_CRATES = 160;
const MAX_BOLLARDS = 80;

interface TerrainAnchor {
  x: number;
  z: number;
  y: number;
  weight: number;
}

interface SuperChunkEntry {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  positions: Float32Array;
  colors: Float32Array;
  scx: number;
  scz: number;
}

interface FlagVisual {
  group: THREE.Group;
  banner: THREE.Mesh;
  bannerMat: THREE.MeshStandardMaterial;
  ringMat: THREE.MeshBasicMaterial;
  progressArc: THREE.Mesh;
  signSprite: THREE.Sprite;
  signCanvas: HTMLCanvasElement;
  signCtx: CanvasRenderingContext2D;
  signTex: THREE.CanvasTexture;
  signSig: string;
  lastOwner: string | null;
}

interface BuildingVisual {
  group: THREE.Group;
  kind: BuildingState['kind'];
  faction: BuildingState['faction'];
  complete: boolean;
  progressBucket: number;
  connected: boolean;
  turret?: THREE.Object3D;
  dish?: THREE.Object3D;
  beacon?: THREE.Mesh;
  hpFill?: THREE.Mesh;
  signSprite?: THREE.Sprite;
  signCanvas?: HTMLCanvasElement;
  signCtx?: CanvasRenderingContext2D;
  signTex?: THREE.CanvasTexture;
  signSig?: string;
}

function getFlagSignLabel(f: FlagPoint): string {
  if (f.id === 'A') return 'FLAGGE A · NORDHANG';
  if (f.id === 'B') return 'FLAGGE B · OSTKAMM';
  if (f.id === 'C') return 'FLAGGE C · SÜDWEG';
  return `FLAGGE ${f.id} · ${f.name.toUpperCase()}`;
}

function getBuildingSignLabel(kind: BuildingState['kind']): string {
  switch (kind) {
    case 'HQ':
      return '★ HQ';
    case 'BARRACKS':
      return 'KASERNE';
    case 'FACTORY':
      return 'FABRIK';
    case 'RESEARCH':
      return 'FORSCHUNG';
    case 'MEDIC_TENT':
      return 'LAZARETT';
    case 'FOB':
      return 'FOB';
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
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
}

interface FortificationVisual {
  group: THREE.Group;
  kind: FortificationState['kind'];
  complete: boolean;
  alive: boolean;
  hasCharges: boolean;
}

interface WreckVisual {
  group: THREE.Group;
  x: number;
  y: number;
  z: number;
}

function hash2D(x: number, z: number): number {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function createJitteredBlobGeo(radius: number, detail: number, seed: number, scaleY = 1): THREE.DodecahedronGeometry {
  const geo = new THREE.DodecahedronGeometry(radius, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Hash by rounded vertex coords so shared corners displace identically (no seam cracks)
    const h = hash2D(Math.round(x * 100) * 0.13 + seed, Math.round(z * 100) * 0.17 + Math.round(y * 100) * 0.09);
    const factor = 0.8 + h * 0.36;
    pos.setXYZ(i, x * factor, y * factor * scaleY, z * factor);
  }
  geo.computeVertexNormals();
  return geo;
}

function distToSegmentSq(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): { distSq: number; t: number } {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) {
    const ex = px - x1;
    const ez = pz - z1;
    return { distSq: ex * ex + ez * ez, t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / lenSq));
  const cx = x1 + dx * t;
  const cz = z1 + dz * t;
  const ex = px - cx;
  const ez = pz - cz;
  return { distSq: ex * ex + ez * ez, t };
}

function createNetTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 64, 64);
    ctx.strokeStyle = 'rgba(86, 102, 58, 0.85)';
    ctx.lineWidth = 2.2;
    for (let i = 0; i <= 64; i += 8) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 64);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(64, i);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(130, 145, 92, 0.45)';
    ctx.lineWidth = 1;
    for (let i = -64; i <= 128; i += 16) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 64, 64);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  return tex;
}

function createRedCrossTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ddd8c8';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#c42e2e';
    ctx.fillRect(48, 22, 32, 84);
    ctx.fillRect(22, 48, 84, 32);
    ctx.strokeStyle = '#a09b8d';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 124, 124);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function mergeNormalizedGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const anyColor = parts.some((p) => Boolean(p.attributes.color));
  const prepared: THREE.BufferGeometry[] = [];
  for (const raw of parts) {
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    if (anyColor && !g.attributes.color) {
      const cnt = g.attributes.position.count;
      const arr = new Float32Array(cnt * 3);
      arr.fill(1);
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv' && key !== 'color') {
        g.deleteAttribute(key);
      }
    }
    prepared.push(g);
    raw.dispose();
  }
  const merged = mergeGeometries(prepared, false);
  for (const g of prepared) g.dispose();
  if (!merged) throw new Error('Failed to merge terrain foliage geometries');
  return merged;
}

/** Lean gnarled branching trunk (~52 tris, open-ended cylinders): flared stem + upper crook + 3 limbs. */
function buildTreeTrunkGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const lower = new THREE.CylinderGeometry(0.18, 0.38, 0.56, 6, 1, true);
  lower.rotateZ(0.03);
  lower.translate(0.01, 0.28, 0);
  parts.push(lower);

  const upper = new THREE.CylinderGeometry(0.10, 0.18, 0.48, 5, 1, true);
  upper.rotateZ(-0.04);
  upper.rotateX(0.03);
  upper.translate(0.0, 0.78, 0.01);
  parts.push(upper);

  for (let i = 0; i < 3; i++) {
    const ang = (i / 3) * Math.PI * 2 + 0.42;
    const limb = new THREE.CylinderGeometry(0.038, 0.08, 0.52, 5, 1, true);
    limb.translate(0, 0.26, 0);
    limb.rotateZ(0.66 + (i % 2) * 0.12);
    limb.rotateY(ang);
    limb.translate(0, 0.74 + (i % 2) * 0.12, 0);
    parts.push(limb);
  }
  return mergeNormalizedGeos(parts);
}

/** Recomputes smooth outward radial spherical normals so sculpted crowns shade smoothly without facets. */
function applySphericalNormals(geo: THREE.BufferGeometry, centerY: number, upBias = 0.22): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i) - centerY + upBias, pos.getZ(i));
    if (v.lengthSq() < 1e-5) v.set(0, 1, 0);
    else v.normalize();
    nrm.setXYZ(i, v.x, v.y, v.z);
  }
  nrm.needsUpdate = true;
}

/** Helper to jitter vertices deterministically & scale UVs on organic foliage lobes. */
function buildOrganicLobe(
  radius: number,
  detail: number,
  seed: number,
  scaleY: number,
  uvScale: number,
  ox: number,
  oy: number,
  oz: number
): THREE.IcosahedronGeometry {
  const g = new THREE.IcosahedronGeometry(radius, detail);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const h = hash2D(Math.round(x * 100) * 0.19 + seed, Math.round(z * 100) * 0.23 + Math.round(y * 100) * 0.11);
    const factor = 0.82 + h * 0.36; // +/-18% organic lobe variation
    pos.setXYZ(i, x * factor, y * factor * scaleY, z * factor);
  }
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale);
  }
  g.translate(ox, oy, oz);
  g.computeVertexNormals();
  return g;
}

/** Bakes smooth vertical AO gradient into a `color` vertex attribute. */
function bakeVerticalAo(
  geo: THREE.BufferGeometry,
  yMin: number,
  yMax: number,
  aoMin: number,
  aoMax: number
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  const span = Math.max(0.001, yMax - yMin);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - yMin) / span));
    const v = aoMin + t * (aoMax - aoMin);
    cols[i * 3] = v;
    cols[i * 3 + 1] = v;
    cols[i * 3 + 2] = v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}

/** Sculpted opaque 3-lobe broadleaf crown (240 tris, zero alphaTest, zero black holes). */
function buildLeafCanopyGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    buildOrganicLobe(0.88, 1, 17, 0.78, 2.2, -0.34, -0.02, 0.20),
    buildOrganicLobe(0.80, 1, 41, 0.75, 2.2, 0.36, 0.12, -0.22),
    buildOrganicLobe(0.68, 1, 73, 0.76, 2.2, 0.04, 0.46, 0.06),
  ];
  const geo = mergeNormalizedGeos(parts);
  applySphericalNormals(geo, 0.08, 0.22);
  bakeVerticalAo(geo, -0.8, 1.1, 0.64, 1.1);
  return geo;
}

/** Sculpted opaque drooping scalloped 3-tier European spruce crown (~96 tris, zero alphaTest). */
function buildPineCanopyGeo(): THREE.BufferGeometry {
  const tiers = [
    { r: 1.05, h: 1.05, y: -0.14, rotY: 0.0 },
    { r: 0.78, h: 0.96, y: 0.44, rotY: 0.39 },
    { r: 0.50, h: 0.92, y: 1.0, rotY: 0.78 },
  ];
  const parts: THREE.BufferGeometry[] = [];
  for (const t of tiers) {
    const g = new THREE.ConeGeometry(t.r, t.h, 8, 2, false);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pos.count * 3);
    const halfH = t.h * 0.5;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const u = Math.max(0, Math.min(1, (y + halfH) / t.h));
      // Ripple & droop lower rim vertices so tiers read like organic bough whorls
      const rimMask = Math.max(0, 1 - u * 1.4);
      if (rimMask > 0.05 && Math.hypot(x, z) > 0.01) {
        const ang = Math.atan2(z, x);
        const radScale = 1 + (0.86 + 0.18 * Math.sin(ang * 4) - 1) * rimMask;
        x *= radScale;
        z *= radScale;
        y -= 0.08 * Math.cos(ang * 4) * rimMask;
        pos.setXYZ(i, x, y, z);
      }
      // Bake per-tier overhang AO (dark spruce underneath -> sunlit olive tips at top)
      const shade = 0.6 + u * 0.48;
      cols[i * 3] = shade;
      cols[i * 3 + 1] = shade;
      cols[i * 3 + 2] = shade;
    }
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * 2.2, uv.getY(i) * 2.2);
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.rotateY(t.rotY);
    g.translate(0, t.y, 0);
    g.computeVertexNormals();
    parts.push(g);
  }
  return mergeNormalizedGeos(parts);
}

/** Sculpted opaque 2-lobe hedgerow shrub geometry seated cleanly at y=0. */
function buildBushGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    buildOrganicLobe(0.62, 1, 53, 0.68, 1.8, 0, 0.34, 0),
    buildOrganicLobe(0.46, 0, 89, 0.68, 1.8, 0.34, 0.3, 0.2),
  ];
  const geo = mergeNormalizedGeos(parts);
  applySphericalNormals(geo, 0.18, 0.28);
  bakeVerticalAo(geo, 0.0, 0.82, 0.64, 1.06);
  return geo;
}

/** 3-card crossed meadow grass tuft (6 tris total) with upward-biased normals. */
function buildGrassTuftGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const p = new THREE.PlaneGeometry(0.95, 0.72);
    p.translate(0, 0.33, 0);
    p.rotateY((i / 3) * Math.PI);
    parts.push(p);
  }
  const geo = mergeNormalizedGeos(parts);
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < nrm.count; i++) {
    nrm.setXYZ(i, 0, 1, 0);
  }
  nrm.needsUpdate = true;
  return geo;
}

export class TerrainMeshManager {
  public readonly group = new THREE.Group();
  public readonly terrainMeshes: THREE.Mesh[] = [];

  private readonly superChunks: SuperChunkEntry[] = [];
  private readonly terrainMat: THREE.MeshStandardMaterial;

  // Height & surface caches (GRID_SIZE x GRID_SIZE)
  private readonly fallbackHeights = new Float32Array(GRID_SIZE * GRID_SIZE);
  private readonly fallbackSurface = new Uint8Array(GRID_SIZE * GRID_SIZE);
  private rawHeights: Float32Array | null = null;
  private rawSurface: Uint8Array | null = null;
  private hasInitializedFromSnapshot = false;
  private lastTrenchSig = '';
  private lastCraterCount = -1;
  private lastRoadCount = -1;
  private lastTreeSig = '';
  private lastDressingSig = '';

  // Roads
  private roadMesh: THREE.Mesh | null = null;
  private readonly roadMat: THREE.MeshStandardMaterial;

  // Procedural cached textures
  private readonly groundTex = createGroundTextures();
  private readonly fieldTex = createFieldTextures();
  private readonly roadTex = createRoadTextures();
  private readonly wallTex = createBuildingWallTextures();
  private readonly woodSandTex = createWoodSandbagTextures();
  private readonly metalTex = createCorrugatedMetalTextures();
  private readonly tentTex = createCanvasTentTextures();
  private readonly barkTex = createBarkTextures();
  private readonly foliageTex = createFoliageTexture();
  private readonly pineFoliageTex = createPineFoliageTexture();
  private readonly grassTuftTex = createGrassTuftTexture();
  private readonly craterTex = createCraterDecalTexture();
  private readonly contactShadowTex = createContactShadowTexture();

  // Instanced trench & fortification props
  private readonly timberInst: THREE.InstancedMesh;
  private readonly sandbagInst: THREE.InstancedMesh;
  private readonly roofInst: THREE.InstancedMesh;
  private readonly netPoleInst: THREE.InstancedMesh;
  private readonly netCanopyInst: THREE.InstancedMesh;
  private readonly wirePostInst: THREE.InstancedMesh;
  private readonly wireCoilInst: THREE.InstancedMesh;
  private readonly netTex: THREE.CanvasTexture;
  private readonly crossTex: THREE.CanvasTexture;

  // Sculpted opaque instanced trees (3-lobe broadleaf + drooping scalloped 3-tier spruce)
  private readonly trunkInst: THREE.InstancedMesh;
  private readonly broadleafCanopyInst: THREE.InstancedMesh;
  private readonly pineCanopyInst: THREE.InstancedMesh;
  private readonly treeShadowInst: THREE.InstancedMesh;
  private readonly stumpInst: THREE.InstancedMesh;

  // Undergrowth bushes, grass tufts & battlefield dressing (all InstancedMesh, lean draw calls!)
  private readonly bushInst: THREE.InstancedMesh;
  private readonly grassTuftInst: THREE.InstancedMesh;
  private readonly fencePostInst: THREE.InstancedMesh;
  private readonly fenceRailInst: THREE.InstancedMesh;
  private readonly stoneWallInst: THREE.InstancedMesh;
  private readonly boulderInst: THREE.InstancedMesh;
  private readonly barrelInst: THREE.InstancedMesh;
  private readonly crateInst: THREE.InstancedMesh;
  private readonly bollardInst: THREE.InstancedMesh;
  private readonly telegraphPoleInst: THREE.InstancedMesh;
  private readonly telegraphArmInst: THREE.InstancedMesh;
  private telegraphWireLines: THREE.LineSegments | null = null;

  // Hero low-poly PBR GLB props (wrecked cars, farm tractors, field generators)
  private readonly propLibrary = new PropModelLibrary(true);
  private readonly propsGroup = new THREE.Group();
  private readonly propContactShadowMat: THREE.MeshBasicMaterial;
  private propPlacements: Array<{
    kind: PropModelKind;
    x: number;
    z: number;
    yaw: number;
    scale: number;
    shadowScale: number;
  }> = [];
  private appliedPropVersion = -1;
  private propPlacementsDirty = false;

  // Feathered crater scorch decals
  private readonly craterInst: THREE.InstancedMesh;

  // Keyed groups
  private readonly flagsGroup = new THREE.Group();
  private readonly buildingsGroup = new THREE.Group();
  private readonly fortsGroup = new THREE.Group();
  private readonly wrecksGroup = new THREE.Group();

  private readonly flagVisuals = new Map<string, FlagVisual>();
  private readonly buildingVisuals = new Map<number, BuildingVisual>();
  private readonly fortVisuals = new Map<number, FortificationVisual>();
  private readonly wreckVisuals = new Map<number, WreckVisual>();

  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly rockColor = new THREE.Color(0x4c473e);
  private readonly slateColor = new THREE.Color(0x3a3732);
  private readonly borderColor = new THREE.Color(0x3d4232);
  private readonly ridgeGrassColor = new THREE.Color(0x665f44);
  private envMap: THREE.Texture | null = null;
  private animTime = 0;

  constructor() {
    this.group.name = 'terrain-root';

    // Smooth-shaded textured ground with normal mapping, GPU dual-scale anti-tiling, slope shale blend & damp sheen (0 extra draw calls!)
    this.terrainMat = new THREE.MeshStandardMaterial({
      map: this.groundTex.map,
      ...(this.groundTex.normalMap
        ? { normalMap: this.groundTex.normalMap, normalScale: new THREE.Vector2(0.85, 0.85) }
        : { bumpMap: this.groundTex.bumpMap, bumpScale: 0.36 }),
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
    });
    this.terrainMat.customProgramCacheKey = () => 'scarpline-terrain-v2';
    this.terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.uFieldMap = { value: this.fieldTex.map };
      shader.vertexShader = `varying float vWorldNormalY;\n${shader.vertexShader}`;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vWorldNormalY = objectNormal.y;`
      );
      shader.fragmentShader = `uniform sampler2D uFieldMap;\nvarying float vWorldNormalY;\n${shader.fragmentShader}`;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec2 tMicroUv = vMapUv;
          vec2 tMacroUv = mat2(0.8, -0.6, 0.6, 0.8) * vMapUv * 0.37 + vec2(0.31, 0.73);
          vec4 tMicro = texture2D(map, tMicroUv);
          vec4 tMacro = texture2D(map, tMacroUv);
          vec4 blendedGround = mix(tMicro, tMacro, 0.42);
          #ifdef USE_COLOR
            float warmth = (vColor.r - vColor.g) * 6.0;
            float darkSoil = clamp((0.14 - vColor.g) * 5.0, 0.0, 0.7);
            float mudW = clamp(warmth + darkSoil, 0.0, 0.85);
            vec4 tField = texture2D(uFieldMap, vMapUv * 0.68);
            blendedGround.rgb = mix(blendedGround.rgb, tField.rgb * 1.35, mudW * 0.65);
          #endif
          // Steep-slope dark shale/clay subsoil breakup so trenches & ridges read authentically
          float slopeMask = smoothstep(0.92, 0.62, vWorldNormalY);
          vec3 subsoil = vec3(0.30, 0.26, 0.21) * (0.82 + 0.34 * tMacro.r);
          blendedGround.rgb = mix(blendedGround.rgb, subsoil, slopeMask * 0.6);
          diffuseColor *= blendedGround;
        #endif`
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        #ifdef USE_COLOR
          float dampW = clamp((0.095 - vColor.g) * 8.0 + (vColor.b - vColor.r) * 8.0, 0.0, 1.0);
          roughnessFactor *= mix(1.0, 0.56, dampW);
        #endif`
      );
    };

    this.roadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.roadTex.map,
      bumpMap: this.roadTex.bumpMap,
      bumpScale: 0.24,
      roughness: 0.84,
      metalness: 0.05,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });

    this.netTex = createNetTexture();
    this.crossTex = createRedCrossTexture();

    this.initSuperChunks();
    this.buildFallbackBaseSurface();

    // Trench timber revetments with weathered dark plank texture
    const timberGeo = new THREE.BoxGeometry(1, 1, 1);
    const timberMat = new THREE.MeshStandardMaterial({
      color: 0x6b5c49,
      map: this.woodSandTex.woodMap,
      bumpMap: this.woodSandTex.woodMap,
      bumpScale: 0.16,
      roughness: 0.94,
    });
    this.timberInst = new THREE.InstancedMesh(timberGeo, timberMat, MAX_TRENCH_PROPS);
    this.timberInst.count = 0;
    this.timberInst.receiveShadow = true;
    this.timberInst.castShadow = false;
    this.timberInst.frustumCulled = false;

    // Mud-weathered sandbags with woven burlap texture
    const sandGeo = new THREE.BoxGeometry(1, 1, 1);
    const sandMat = new THREE.MeshStandardMaterial({
      color: 0x9c8f75,
      map: this.woodSandTex.sandbagMap,
      bumpMap: this.woodSandTex.sandbagMap,
      bumpScale: 0.2,
      roughness: 0.96,
    });
    this.sandbagInst = new THREE.InstancedMesh(sandGeo, sandMat, MAX_SANDBAGS);
    this.sandbagInst.count = 0;
    this.sandbagInst.receiveShadow = true;
    this.sandbagInst.castShadow = false;
    this.sandbagInst.frustumCulled = false;

    // Trench overhead roof slabs
    const roofGeo = new THREE.BoxGeometry(1, 1, 1);
    const roofMat = new THREE.MeshStandardMaterial({
      color: 0x635b49,
      map: this.woodSandTex.woodMap,
      bumpMap: this.woodSandTex.woodMap,
      bumpScale: 0.16,
      roughness: 0.95,
    });
    this.roofInst = new THREE.InstancedMesh(roofGeo, roofMat, MAX_NETS);
    this.roofInst.count = 0;
    this.roofInst.receiveShadow = true;
    this.roofInst.castShadow = false;
    this.roofInst.frustumCulled = false;

    // Anti-FPV Net poles & translucent canopy
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.08, 1, 6);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x3e352b,
      map: this.woodSandTex.woodMap,
      roughness: 0.92,
    });
    this.netPoleInst = new THREE.InstancedMesh(poleGeo, poleMat, MAX_NETS * 4);
    this.netPoleInst.count = 0;
    this.netPoleInst.castShadow = false;
    this.netPoleInst.frustumCulled = false;

    const netGeo = new THREE.PlaneGeometry(1, 1);
    netGeo.rotateX(-Math.PI / 2);
    const netMat = new THREE.MeshStandardMaterial({
      map: this.netTex,
      color: 0x5c6d40,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      roughness: 0.85,
      depthWrite: false,
    });
    this.netCanopyInst = new THREE.InstancedMesh(netGeo, netMat, MAX_NETS);
    this.netCanopyInst.count = 0;
    this.netCanopyInst.castShadow = false;
    this.netCanopyInst.receiveShadow = false;
    this.netCanopyInst.frustumCulled = false;

    // Barbed wire posts & coils
    const postGeo = new THREE.CylinderGeometry(0.04, 0.05, 1.1, 5);
    this.wirePostInst = new THREE.InstancedMesh(postGeo, poleMat, MAX_WIRE_COILS);
    this.wirePostInst.count = 0;
    this.wirePostInst.castShadow = false;
    this.wirePostInst.frustumCulled = false;

    const coilGeo = new THREE.TorusGeometry(0.42, 0.035, 5, 10);
    const wireMat = new THREE.MeshStandardMaterial({
      color: 0x32363a,
      roughness: 0.52,
      metalness: 0.72,
    });
    this.wireCoilInst = new THREE.InstancedMesh(coilGeo, wireMat, MAX_WIRE_COILS);
    this.wireCoilInst.count = 0;
    this.wireCoilInst.castShadow = false;
    this.wireCoilInst.frustumCulled = false;

    // Gnarled branching oak/spruce trunks with fissured bark & moss map
    const trunkGeo = buildTreeTrunkGeo();
    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.barkTex.map,
      bumpMap: this.barkTex.bumpMap,
      bumpScale: 0.28,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, MAX_TREES * 2);
    this.trunkInst.count = 0;
    this.trunkInst.castShadow = true;
    this.trunkInst.receiveShadow = true;
    this.trunkInst.frustumCulled = false;

    const stumpGeo = new THREE.CylinderGeometry(0.24, 0.34, 0.68, 7);
    stumpGeo.translate(0, 0.34, 0);
    this.stumpInst = new THREE.InstancedMesh(stumpGeo, trunkMat, MAX_TREES);
    this.stumpInst.count = 0;
    this.stumpInst.castShadow = false;
    this.stumpInst.receiveShadow = true;
    this.stumpInst.frustumCulled = false;

    // Opaque sculpted volumetric broadleaf crowns (fast crisp shadows, zero alphaTest overdraw!)
    const leafCanopyGeo = buildLeafCanopyGeo();
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.foliageTex,
      bumpMap: this.foliageTex,
      bumpScale: 0.22,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
    });
    this.broadleafCanopyInst = new THREE.InstancedMesh(leafCanopyGeo, leafMat, MAX_TREES);
    this.broadleafCanopyInst.count = 0;
    this.broadleafCanopyInst.castShadow = true;
    this.broadleafCanopyInst.receiveShadow = true;
    this.broadleafCanopyInst.frustumCulled = false;

    // Opaque sculpted drooping scalloped 3-tier European spruce/pine crowns
    const pineCanopyGeo = buildPineCanopyGeo();
    const pineMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.pineFoliageTex,
      bumpMap: this.pineFoliageTex,
      bumpScale: 0.22,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
    });
    this.pineCanopyInst = new THREE.InstancedMesh(pineCanopyGeo, pineMat, MAX_TREES);
    this.pineCanopyInst.count = 0;
    this.pineCanopyInst.castShadow = true;
    this.pineCanopyInst.receiveShadow = true;
    this.pineCanopyInst.frustumCulled = false;

    // Soft subtle canopy ground AO complementing crisp opaque directional tree shadows
    const treeShadowGeo = new THREE.PlaneGeometry(1, 1);
    treeShadowGeo.rotateX(-Math.PI / 2);
    this.treeShadowInst = new THREE.InstancedMesh(
      treeShadowGeo,
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
      MAX_TREES
    );
    this.treeShadowInst.count = 0;
    this.treeShadowInst.castShadow = false;
    this.treeShadowInst.receiveShadow = false;
    this.treeShadowInst.frustumCulled = false;

    // Sculpted opaque 2-lobe hedgerow bushes (shares leafMat to save shader compiles!)
    const bushGeo = buildBushGeo();
    this.bushInst = new THREE.InstancedMesh(bushGeo, leafMat, MAX_BUSHES);
    this.bushInst.count = 0;
    this.bushInst.castShadow = false;
    this.bushInst.receiveShadow = true;
    this.bushInst.frustumCulled = false;

    // Meadow & verge grass tufts (3-card alpha-cutout cluster, 6 tris each)
    const grassGeo = buildGrassTuftGeo();
    const grassMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.grassTuftTex,
      alphaTest: 0.28,
      transparent: false,
      depthWrite: true,
      side: THREE.DoubleSide,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.grassTuftInst = new THREE.InstancedMesh(grassGeo, grassMat, MAX_GRASS);
    this.grassTuftInst.count = 0;
    this.grassTuftInst.castShadow = false;
    this.grassTuftInst.receiveShadow = true;
    this.grassTuftInst.frustumCulled = false;

    // Weathered village fences
    const fPostGeo = new THREE.BoxGeometry(0.14, 1.15, 0.14);
    fPostGeo.translate(0, 0.55, 0);
    this.fencePostInst = new THREE.InstancedMesh(fPostGeo, timberMat, MAX_FENCE_POSTS);
    this.fencePostInst.count = 0;
    this.fencePostInst.castShadow = false;
    this.fencePostInst.receiveShadow = true;
    this.fencePostInst.frustumCulled = false;

    const fRailGeo = new THREE.BoxGeometry(1.0, 0.14, 0.08);
    this.fenceRailInst = new THREE.InstancedMesh(fRailGeo, timberMat, MAX_FENCE_RAILS);
    this.fenceRailInst.count = 0;
    this.fenceRailInst.castShadow = false;
    this.fenceRailInst.receiveShadow = true;
    this.fenceRailInst.frustumCulled = false;

    // Low weathered stone walls
    const sWallGeo = new THREE.BoxGeometry(1, 0.88, 0.44);
    sWallGeo.translate(0, 0.44, 0);
    const sWallMat = new THREE.MeshStandardMaterial({
      color: 0x7e796f,
      map: this.wallTex.plasterMap,
      ...(this.wallTex.normalMap
        ? { normalMap: this.wallTex.normalMap, normalScale: new THREE.Vector2(0.75, 0.75) }
        : { bumpMap: this.wallTex.bumpMap, bumpScale: 0.22 }),
      roughness: 0.96,
    });
    this.stoneWallInst = new THREE.InstancedMesh(sWallGeo, sWallMat, MAX_STONE_WALLS);
    this.stoneWallInst.count = 0;
    this.stoneWallInst.castShadow = true;
    this.stoneWallInst.receiveShadow = true;
    this.stoneWallInst.frustumCulled = false;

    // Scattered rocky boulders
    const boulderGeo = createJitteredBlobGeo(0.9, 0, 91, 0.65);
    const boulderMat = new THREE.MeshStandardMaterial({
      color: 0x5c5951,
      bumpMap: this.groundTex.bumpMap,
      bumpScale: 0.2,
      roughness: 0.96,
    });
    this.boulderInst = new THREE.InstancedMesh(boulderGeo, boulderMat, MAX_BOULDERS);
    this.boulderInst.count = 0;
    this.boulderInst.castShadow = false;
    this.boulderInst.receiveShadow = true;
    this.boulderInst.frustumCulled = false;

    // Yard steel barrels, wooden supply crates & roadside concrete bollards
    const barrelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.94, 10);
    barrelGeo.translate(0, 0.47, 0);
    const barrelMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.metalTex.map,
      bumpMap: this.metalTex.bumpMap,
      bumpScale: 0.14,
      roughness: 0.62,
      metalness: 0.42,
    });
    this.barrelInst = new THREE.InstancedMesh(barrelGeo, barrelMat, MAX_BARRELS);
    this.barrelInst.count = 0;
    this.barrelInst.castShadow = false;
    this.barrelInst.receiveShadow = true;
    this.barrelInst.frustumCulled = false;

    const crateGeo = new THREE.BoxGeometry(0.96, 0.62, 0.68);
    crateGeo.translate(0, 0.31, 0);
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.woodSandTex.woodMap,
      bumpMap: this.woodSandTex.woodMap,
      bumpScale: 0.16,
      roughness: 0.92,
    });
    this.crateInst = new THREE.InstancedMesh(crateGeo, crateMat, MAX_CRATES);
    this.crateInst.count = 0;
    this.crateInst.castShadow = false;
    this.crateInst.receiveShadow = true;
    this.crateInst.frustumCulled = false;

    const bollardGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.88, 6);
    bollardGeo.translate(0, 0.44, 0);
    this.bollardInst = new THREE.InstancedMesh(bollardGeo, sWallMat, MAX_BOLLARDS);
    this.bollardInst.count = 0;
    this.bollardInst.castShadow = false;
    this.bollardInst.receiveShadow = true;
    this.bollardInst.frustumCulled = false;

    // Roadside wooden telegraph poles + crossarms
    const tPoleGeo = new THREE.CylinderGeometry(0.11, 0.16, 7.6, 6);
    tPoleGeo.translate(0, 3.8, 0);
    this.telegraphPoleInst = new THREE.InstancedMesh(tPoleGeo, poleMat, MAX_TELEGRAPH_POLES);
    this.telegraphPoleInst.count = 0;
    this.telegraphPoleInst.castShadow = true;
    this.telegraphPoleInst.receiveShadow = true;
    this.telegraphPoleInst.frustumCulled = false;

    const tArmGeo = new THREE.BoxGeometry(2.1, 0.14, 0.14);
    this.telegraphArmInst = new THREE.InstancedMesh(tArmGeo, poleMat, MAX_TELEGRAPH_POLES);
    this.telegraphArmInst.count = 0;
    this.telegraphArmInst.castShadow = false;
    this.telegraphArmInst.frustumCulled = false;

    // Contact shadow material reused beneath hero GLB battlefield props
    this.propContactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.propsGroup.name = 'hero-props-root';

    // Feathered crater scorch decals (no hard flat circle!)
    const craterGeo = new THREE.PlaneGeometry(2.35, 2.35);
    craterGeo.rotateX(-Math.PI / 2);
    const craterMat = new THREE.MeshBasicMaterial({
      map: this.craterTex,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.craterInst = new THREE.InstancedMesh(craterGeo, craterMat, MAX_CRATERS);
    this.craterInst.count = 0;
    this.craterInst.frustumCulled = false;

    this.group.add(
      this.timberInst,
      this.sandbagInst,
      this.roofInst,
      this.netPoleInst,
      this.netCanopyInst,
      this.wirePostInst,
      this.wireCoilInst,
      this.trunkInst,
      this.stumpInst,
      this.broadleafCanopyInst,
      this.pineCanopyInst,
      this.treeShadowInst,
      this.bushInst,
      this.grassTuftInst,
      this.fencePostInst,
      this.fenceRailInst,
      this.stoneWallInst,
      this.boulderInst,
      this.barrelInst,
      this.crateInst,
      this.bollardInst,
      this.telegraphPoleInst,
      this.telegraphArmInst,
      this.craterInst,
      this.propsGroup,
      this.flagsGroup,
      this.buildingsGroup,
      this.fortsGroup,
      this.wrecksGroup
    );
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.envMap = tex;
    this.propLibrary.setEnvMap(tex);
    this.buildingsGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial && m.userData?.usesEnvMap) {
          m.envMap = tex;
          m.envMapIntensity = 0.85;
          m.needsUpdate = true;
        }
      }
    });
  }

  public getLoadedPropModelsCount(): number {
    return this.propLibrary.getLoadedCount();
  }

  public getTexturedPropModelsCount(): number {
    return this.propLibrary.getTexturedModelsCount();
  }

  private initSuperChunks(): void {
    // Shared index buffer across all 16 super-chunks
    const indices = new Uint32Array(SUPER_CELLS * SUPER_CELLS * 6);
    let ptr = 0;
    for (let z = 0; z < SUPER_CELLS; z++) {
      for (let x = 0; x < SUPER_CELLS; x++) {
        const a = z * SUPER_VERTS + x;
        const b = a + 1;
        const c = a + SUPER_VERTS;
        const d = c + 1;
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }
    const sharedIndex = new THREE.BufferAttribute(indices, 1);

    for (let scz = 0; scz < SUPER_CHUNKS_PER_SIDE; scz++) {
      for (let scx = 0; scx < SUPER_CHUNKS_PER_SIDE; scx++) {
        const positions = new Float32Array(SUPER_VERTS * SUPER_VERTS * 3);
        const colors = new Float32Array(SUPER_VERTS * SUPER_VERTS * 3);
        const uvs = new Float32Array(SUPER_VERTS * SUPER_VERTS * 2);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geo.setIndex(sharedIndex);

        const baseGx = scx * SUPER_CELLS;
        const baseGz = scz * SUPER_CELLS;
        for (let lz = 0; lz < SUPER_VERTS; lz++) {
          for (let lx = 0; lx < SUPER_VERTS; lx++) {
            const vi = lz * SUPER_VERTS + lx;
            const wx = Math.min(GRID_SIZE - 1, baseGx + lx) * CELL_SIZE;
            const wz = Math.min(GRID_SIZE - 1, baseGz + lz) * CELL_SIZE;
            positions[vi * 3] = wx;
            positions[vi * 3 + 1] = 0;
            positions[vi * 3 + 2] = wz;
            uvs[vi * 2] = wx / 11;
            uvs[vi * 2 + 1] = wz / 11;
            colors[vi * 3] = 0.25;
            colors[vi * 3 + 1] = 0.28;
            colors[vi * 3 + 2] = 0.16;
          }
        }
        geo.computeVertexNormals();
        geo.computeBoundingSphere();

        const mesh = new THREE.Mesh(geo, this.terrainMat);
        mesh.receiveShadow = true;
        mesh.castShadow = false;
        mesh.name = `terrain-sc-${scx}-${scz}`;

        this.superChunks.push({ mesh, geo, positions, colors, scx, scz });
        this.group.add(mesh);
        this.terrainMeshes.push(mesh);
      }
    }
  }

  public setRawTerrain(heights: Float32Array, surface: Uint8Array): void {
    this.rawHeights = heights;
    this.rawSurface = surface;
    this.lastCraterCount = -1;
    this.lastRoadCount = -1;
    this.lastDressingSig = '';
    this.rebuildAllChunks();
  }

  public getHeightAt(x: number, z: number): number {
    const arr = this.rawHeights ?? this.fallbackHeights;
    const gx = Math.max(0, Math.min(GRID_SIZE - 1.001, x / CELL_SIZE));
    const gz = Math.max(0, Math.min(GRID_SIZE - 1.001, z / CELL_SIZE));
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const tx = gx - x0;
    const tz = gz - z0;
    const i00 = z0 * GRID_SIZE + x0;
    const h00 = arr[i00];
    const h10 = arr[i00 + 1];
    const h01 = arr[i00 + GRID_SIZE];
    const h11 = arr[i00 + GRID_SIZE + 1];
    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  private buildFallbackBaseSurface(): void {
    for (let gz = 0; gz < GRID_SIZE; gz++) {
      const z = gz * CELL_SIZE;
      for (let gx = 0; gx < GRID_SIZE; gx++) {
        const x = gx * CELL_SIZE;
        const idx = gz * GRID_SIZE + gx;
        // Gentle Ostkamm ridge profile matching central elevation crest
        const cx = (x - MAP_SIZE * 0.5) / 110;
        const cz = (z - MAP_SIZE * 0.5) / 150;
        const ridge = Math.exp(-(cx * cx * 1.45 + cz * cz * 0.6)) * 5.8;
        const undul =
          Math.sin(x * 0.032) * Math.cos(z * 0.028) * 1.1 +
          Math.sin(x * 0.075 + z * 0.04) * 0.35;
        this.fallbackHeights[idx] = Math.max(0, ridge + undul + 1.4);
        this.fallbackSurface[idx] = ridge > 2.6 ? SURF_RIDGE : SURF_GRASS;
      }
    }
  }

  private rebuildFallbackFromSnapshot(snapshot: RenderSnapshot): void {
    const anchors: TerrainAnchor[] = [];
    for (const f of snapshot.flags) {
      anchors.push({ x: f.x, z: f.z, y: f.y, weight: 2.0 });
    }
    for (const b of snapshot.worldBuildings) {
      if (!b.collapsed) anchors.push({ x: b.x, z: b.z, y: b.y, weight: 1.5 });
    }
    for (const b of snapshot.buildings) {
      anchors.push({ x: b.x, z: b.z, y: b.y, weight: 1.6 });
    }
    for (const t of snapshot.trees) {
      if (t.standing) anchors.push({ x: t.x, z: t.z, y: t.y, weight: 0.7 });
    }
    for (const w of snapshot.wrecks) {
      anchors.push({ x: w.x, z: w.z, y: w.y, weight: 0.8 });
    }

    // Subsampled anchor IDW interpolation for smooth, accurate base ground
    if (anchors.length >= 6) {
      const step = 4;
      const smallN = Math.ceil(GRID_SIZE / step) + 1;
      const smallH = new Float32Array(smallN * smallN);
      for (let sz = 0; sz < smallN; sz++) {
        const z = Math.min(GRID_SIZE - 1, sz * step) * CELL_SIZE;
        for (let sx = 0; sx < smallN; sx++) {
          const x = Math.min(GRID_SIZE - 1, sx * step) * CELL_SIZE;
          let sumW = 0;
          let sumY = 0;
          for (let i = 0; i < anchors.length; i++) {
            const a = anchors[i];
            const dx = x - a.x;
            const dz = z - a.z;
            const d2 = dx * dx + dz * dz + 90;
            if (d2 > 22000) continue;
            const w = a.weight / (d2 * d2);
            sumW += w;
            sumY += w * a.y;
          }
          smallH[sz * smallN + sx] = sumW > 0 ? sumY / sumW : 1.5;
        }
      }
      for (let gz = 0; gz < GRID_SIZE; gz++) {
        const fz = gz / step;
        const z0 = Math.min(smallN - 2, Math.floor(fz));
        const tz = fz - z0;
        for (let gx = 0; gx < GRID_SIZE; gx++) {
          const fx = gx / step;
          const x0 = Math.min(smallN - 2, Math.floor(fx));
          const tx = fx - x0;
          const i00 = z0 * smallN + x0;
          const h0 = smallH[i00] + (smallH[i00 + 1] - smallH[i00]) * tx;
          const h1 = smallH[i00 + smallN] + (smallH[i00 + smallN + 1] - smallH[i00 + smallN]) * tx;
          const h = h0 + (h1 - h0) * tz;
          const idx = gz * GRID_SIZE + gx;
          this.fallbackHeights[idx] = h;
          this.fallbackSurface[idx] = h > 5.2 ? SURF_RIDGE : SURF_GRASS;
        }
      }
    }

    // Stamp roads
    for (const poly of snapshot.roadPolylines) {
      for (let i = 0; i < poly.length - 1; i++) {
        const p1 = poly[i];
        const p2 = poly[i + 1];
        const pad = 5.5;
        const minX = Math.max(0, Math.floor((Math.min(p1.x, p2.x) - pad) / CELL_SIZE));
        const maxX = Math.min(GRID_SIZE - 1, Math.ceil((Math.max(p1.x, p2.x) + pad) / CELL_SIZE));
        const minZ = Math.max(0, Math.floor((Math.min(p1.z, p2.z) - pad) / CELL_SIZE));
        const maxZ = Math.min(GRID_SIZE - 1, Math.ceil((Math.max(p1.z, p2.z) + pad) / CELL_SIZE));
        for (let gz = minZ; gz <= maxZ; gz++) {
          for (let gx = minX; gx <= maxX; gx++) {
            const { distSq } = distToSegmentSq(gx * CELL_SIZE, gz * CELL_SIZE, p1.x, p1.z, p2.x, p2.z);
            if (distSq <= 11.5) {
              this.fallbackSurface[gz * GRID_SIZE + gx] = SURF_ROAD;
            }
          }
        }
      }
    }

    this.stampFallbackFeatures(snapshot);
  }

  private stampFallbackFeatures(snapshot: RenderSnapshot): void {
    // Carve trenches
    for (const t of snapshot.trenches) {
      if (t.progress <= 0.02) continue;
      const halfW = t.width * 0.52;
      const outerW = halfW + 1.4;
      const minX = Math.max(0, Math.floor((Math.min(t.x1, t.x2) - outerW) / CELL_SIZE));
      const maxX = Math.min(GRID_SIZE - 1, Math.ceil((Math.max(t.x1, t.x2) + outerW) / CELL_SIZE));
      const minZ = Math.max(0, Math.floor((Math.min(t.z1, t.z2) - outerW) / CELL_SIZE));
      const maxZ = Math.min(GRID_SIZE - 1, Math.ceil((Math.max(t.z1, t.z2) + outerW) / CELL_SIZE));
      const depth = t.depth * Math.min(1, t.progress) * (t.collapsed ? 0.55 : 1.0);
      for (let gz = minZ; gz <= maxZ; gz++) {
        for (let gx = minX; gx <= maxX; gx++) {
          const { distSq } = distToSegmentSq(gx * CELL_SIZE, gz * CELL_SIZE, t.x1, t.z1, t.x2, t.z2);
          const d = Math.sqrt(distSq);
          const idx = gz * GRID_SIZE + gx;
          if (d <= halfW) {
            this.fallbackHeights[idx] -= depth * (1 - (d / halfW) * 0.25);
            this.fallbackSurface[idx] = SURF_TRENCH;
          } else if (d <= outerW && this.fallbackSurface[idx] !== SURF_TRENCH) {
            const lip = 1 - (d - halfW) / (outerW - halfW);
            this.fallbackHeights[idx] += 0.28 * lip * Math.min(1, t.progress);
            this.fallbackSurface[idx] = SURF_MUD;
          }
        }
      }
    }

    // Carve craters
    for (const c of snapshot.craters) {
      const r = c.radius;
      const outer = r * 1.35;
      const minX = Math.max(0, Math.floor((c.x - outer) / CELL_SIZE));
      const maxX = Math.min(GRID_SIZE - 1, Math.ceil((c.x + outer) / CELL_SIZE));
      const minZ = Math.max(0, Math.floor((c.z - outer) / CELL_SIZE));
      const maxZ = Math.min(GRID_SIZE - 1, Math.ceil((c.z + outer) / CELL_SIZE));
      for (let gz = minZ; gz <= maxZ; gz++) {
        for (let gx = minX; gx <= maxX; gx++) {
          const dx = gx * CELL_SIZE - c.x;
          const dz = gz * CELL_SIZE - c.z;
          const d = Math.sqrt(dx * dx + dz * dz);
          const idx = gz * GRID_SIZE + gx;
          if (d < r) {
            const f = 1 - (d / r) * (d / r);
            this.fallbackHeights[idx] -= c.depth * f;
            this.fallbackSurface[idx] = SURF_CRATER;
          } else if (d < outer) {
            const f = 1 - (d - r) / (outer - r);
            this.fallbackHeights[idx] += c.depth * 0.18 * f;
          }
        }
      }
    }
  }

  private getColorForCell(gx: number, gz: number, h: number, surf: number, slope: number): void {
    const wx = gx * CELL_SIZE;
    const wz = gz * CELL_SIZE;
    const micro = (hash2D(gx * 0.73, gz * 0.73) - 0.5) * 0.08;
    const macro = Math.sin(wx * 0.022 + wz * 0.015) * Math.cos(wz * 0.019 - wx * 0.012);
    const ny = 1 / Math.hypot(1, slope);

    if (surf === SURF_ROAD) {
      this.tempColor.setHex(0x454139);
    } else if (surf === SURF_TRENCH) {
      this.tempColor.setHex(0x362a1e);
      this.tempColor.multiplyScalar(0.94 + micro * 1.3);
    } else if (surf === SURF_CRATER) {
      this.tempColor.setHex(0x241d17);
      this.tempColor.multiplyScalar(0.92 + micro * 1.2);
    } else if (surf === SURF_MUD) {
      this.tempColor.setHex(0x55422f);
      this.tempColor.multiplyScalar(0.94 + micro * 1.4);
    } else if (surf === SURF_WATER) {
      this.tempColor.setHex(0x31494a);
      this.tempColor.multiplyScalar(0.98 + micro * 0.8);
    } else {
      // Deterministic rotated Eastern European agricultural field patchwork
      const cosR = 0.928; // ~21.8 deg
      const sinR = 0.371;
      const warpX = Math.sin(wz * 0.016) * 4.2;
      const warpZ = Math.cos(wx * 0.014) * 3.8;
      const rx = (wx + warpX) * cosR - (wz + warpZ) * sinR;
      const rz = (wx + warpX) * sinR + (wz + warpZ) * cosR;

      const fw = 58;
      const fd = 44;
      const fx = Math.floor(rx / fw);
      const fz = Math.floor(rz / fd);
      const fid = hash2D(fx * 3.17 + 7.1, fz * 5.23 + 1.9);

      const uInField = ((rx % fw) + fw) % fw;
      const vInField = ((rz % fd) + fd) % fd;
      const edgeDist = Math.min(uInField, fw - uInField, vInField, fd - vInField);

      if (fid < 0.28) {
        // Natural autumn olive grass
        this.tempColor.setHex(0x6e784e);
      } else if (fid < 0.54) {
        // Dry autumn straw-ochre meadow
        this.tempColor.setHex(0x948058);
      } else if (fid < 0.78) {
        // Plowed brown soil with subtle parallel furrow stripes
        this.tempColor.setHex(0x65503a);
        const furrow = Math.sin(uInField * 1.45) * 0.045;
        this.tempColor.multiplyScalar(1.0 + furrow);
      } else {
        // Sage pasture
        this.tempColor.setHex(0x66724c);
      }

      // Subtle dark hedgerow / drainage edge along field boundaries
      if (edgeDist < 2.8) {
        const hedgeT = (1 - edgeDist / 2.8) * 0.42;
        this.tempColor.lerp(this.borderColor, hedgeT);
        this.tempColor.multiplyScalar(0.9 + micro * 0.9);
      }

      // Subtle ridge crest drying into ochre-mossy stone-grass
      if (surf === SURF_RIDGE || h > 4.6) {
        const rt = Math.min(0.58, Math.max(0.16, (h - 3.6) * 0.16));
        this.tempColor.lerp(this.ridgeGrassColor, rt);
      }

      this.tempColor.multiplyScalar(1.04 + macro * 0.06 + micro);
    }

    // Rocky brownish-slate ridge slopes driven by real surface normal ny
    if (ny < 0.975 && surf !== SURF_ROAD && surf !== SURF_WATER) {
      const screeT = Math.min(0.76, (0.975 - ny) / 0.18);
      this.tempColor.lerp(this.rockColor, screeT * 0.78);
      if (ny < 0.88) {
        this.tempColor.lerp(this.slateColor, Math.min(0.54, (0.88 - ny) * 3.2));
      }
    }

    // Soft border vignette blending into olive apron
    const edgeM = Math.min(wx, wz, MAP_SIZE - wx, MAP_SIZE - wz);
    if (edgeM < 18 && surf !== SURF_ROAD) {
      const bt = (1 - Math.max(0, edgeM) / 18) * 0.62;
      this.tempColor.lerp(this.borderColor, bt);
    }
  }

  private rebuildChunk(chunkIndex: number): void {
    const cx = chunkIndex % CHUNKS_PER_SIDE;
    const cz = Math.floor(chunkIndex / CHUNKS_PER_SIDE);
    const scx = Math.floor(cx / CHUNKS_PER_SUPER);
    const scz = Math.floor(cz / CHUNKS_PER_SUPER);
    const sc = this.superChunks[scz * SUPER_CHUNKS_PER_SIDE + scx];
    if (!sc) return;

    const heights = this.rawHeights ?? this.fallbackHeights;
    const surface = this.rawSurface ?? this.fallbackSurface;

    const startGx = cx * CHUNK_CELLS;
    const startGz = cz * CHUNK_CELLS;
    const endGx = Math.min(GRID_SIZE - 1, startGx + CHUNK_CELLS);
    const endGz = Math.min(GRID_SIZE - 1, startGz + CHUNK_CELLS);
    const superBaseGx = scx * SUPER_CELLS;
    const superBaseGz = scz * SUPER_CELLS;

    for (let gz = startGz; gz <= endGz; gz++) {
      const lz = gz - superBaseGz;
      const gzUp = Math.max(0, gz - 1);
      const gzDn = Math.min(GRID_SIZE - 1, gz + 1);
      for (let gx = startGx; gx <= endGx; gx++) {
        const lx = gx - superBaseGx;
        const idx = gz * GRID_SIZE + gx;
        const h = heights[idx];
        const gxL = Math.max(0, gx - 1);
        const gxR = Math.min(GRID_SIZE - 1, gx + 1);
        const slopeX = Math.abs(heights[gz * GRID_SIZE + gxR] - heights[gz * GRID_SIZE + gxL]) / (2 * CELL_SIZE);
        const slopeZ = Math.abs(heights[gzDn * GRID_SIZE + gx] - heights[gzUp * GRID_SIZE + gx]) / (2 * CELL_SIZE);
        const slope = Math.hypot(slopeX, slopeZ);

        this.getColorForCell(gx, gz, h, surface[idx], slope);

        const vi = (lz * SUPER_VERTS + lx) * 3;
        sc.positions[vi + 1] = h;
        sc.colors[vi] = this.tempColor.r;
        sc.colors[vi + 1] = this.tempColor.g;
        sc.colors[vi + 2] = this.tempColor.b;
      }
    }

    (sc.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (sc.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    sc.geo.computeVertexNormals();
  }

  public rebuildAllChunks(): void {
    const total = CHUNKS_PER_SIDE * CHUNKS_PER_SIDE;
    const heights = this.rawHeights ?? this.fallbackHeights;
    const surface = this.rawSurface ?? this.fallbackSurface;

    for (const sc of this.superChunks) {
      const baseGx = sc.scx * SUPER_CELLS;
      const baseGz = sc.scz * SUPER_CELLS;
      for (let lz = 0; lz < SUPER_VERTS; lz++) {
        const gz = Math.min(GRID_SIZE - 1, baseGz + lz);
        const gzUp = Math.max(0, gz - 1);
        const gzDn = Math.min(GRID_SIZE - 1, gz + 1);
        for (let lx = 0; lx < SUPER_VERTS; lx++) {
          const gx = Math.min(GRID_SIZE - 1, baseGx + lx);
          const idx = gz * GRID_SIZE + gx;
          const h = heights[idx];
          const gxL = Math.max(0, gx - 1);
          const gxR = Math.min(GRID_SIZE - 1, gx + 1);
          const slopeX = Math.abs(heights[gz * GRID_SIZE + gxR] - heights[gz * GRID_SIZE + gxL]) / (2 * CELL_SIZE);
          const slopeZ = Math.abs(heights[gzDn * GRID_SIZE + gx] - heights[gzUp * GRID_SIZE + gx]) / (2 * CELL_SIZE);
          this.getColorForCell(gx, gz, h, surface[idx], Math.hypot(slopeX, slopeZ));
          const vi = (lz * SUPER_VERTS + lx) * 3;
          sc.positions[vi + 1] = h;
          sc.colors[vi] = this.tempColor.r;
          sc.colors[vi + 1] = this.tempColor.g;
          sc.colors[vi + 2] = this.tempColor.b;
        }
      }
      (sc.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (sc.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
      sc.geo.computeVertexNormals();
      sc.geo.computeBoundingSphere();
    }
    void total;
  }

  public update(snapshot: RenderSnapshot, dtSec: number, fpvActive = false): void {
    this.animTime += dtSec;

    // Build initial terrain heightmap from snapshot if raw arrays were not bound
    if (!this.hasInitializedFromSnapshot) {
      this.hasInitializedFromSnapshot = true;
      if (!this.rawHeights) {
        this.rebuildFallbackFromSnapshot(snapshot);
      }
      this.rebuildAllChunks();
      this.rebuildRoads(snapshot.roadPolylines);
      this.lastRoadCount = snapshot.roadPolylines.length;
      this.lastCraterCount = snapshot.craters.length;
      this.lastTrenchSig = this.computeTrenchSig(snapshot.trenches);
      this.updateTrenchProps(snapshot.trenches);
      this.updateCraters(snapshot.craters);
      this.updateTrees(snapshot.trees);
      this.lastTreeSig = this.computeTreeSig(snapshot.trees);
      this.buildBattlefieldDressing(snapshot);
      this.lastDressingSig = `${snapshot.roadPolylines.length}|${snapshot.worldBuildings.length}|${snapshot.trees.length}`;
    } else {
      const trenchSig = this.computeTrenchSig(snapshot.trenches);
      const cratersChanged = snapshot.craters.length !== this.lastCraterCount;
      const trenchesChanged = trenchSig !== this.lastTrenchSig;

      if (snapshot.dirtyChunkIndices.length > 0) {
        if (!this.rawHeights && (cratersChanged || trenchesChanged)) {
          this.rebuildFallbackFromSnapshot(snapshot);
        }
        const unique = new Set(snapshot.dirtyChunkIndices);
        for (const ci of unique) {
          this.rebuildChunk(ci);
        }
      } else if (!this.rawHeights && (cratersChanged || trenchesChanged)) {
        this.rebuildFallbackFromSnapshot(snapshot);
        this.rebuildAllChunks();
      }

      if (trenchesChanged) {
        this.lastTrenchSig = trenchSig;
        this.updateTrenchProps(snapshot.trenches);
      }
      if (cratersChanged) {
        this.lastCraterCount = snapshot.craters.length;
        this.updateCraters(snapshot.craters);
      }
      if (snapshot.roadPolylines.length !== this.lastRoadCount) {
        this.lastRoadCount = snapshot.roadPolylines.length;
        this.rebuildRoads(snapshot.roadPolylines);
      }
      const treeSig = this.computeTreeSig(snapshot.trees);
      if (treeSig !== this.lastTreeSig) {
        this.lastTreeSig = treeSig;
        this.updateTrees(snapshot.trees);
      }
      const dressSig = `${snapshot.roadPolylines.length}|${snapshot.worldBuildings.length}|${snapshot.trees.length}`;
      if (dressSig !== this.lastDressingSig) {
        this.lastDressingSig = dressSig;
        this.buildBattlefieldDressing(snapshot);
      }
    }

    this.updateFlags(snapshot.flags, fpvActive);
    this.updateBuildings(snapshot.buildings, snapshot.playerFaction, fpvActive);
    this.updateFortifications(snapshot.fortifications);
    this.updateWrecks(snapshot.wrecks);

    if (this.propPlacementsDirty || this.propLibrary.getLoadedVersion() !== this.appliedPropVersion) {
      this.syncHeroProps();
    }
  }

  private computeTrenchSig(trenches: TrenchSegment[]): string {
    let s = `${trenches.length}:`;
    for (let i = 0; i < trenches.length; i++) {
      const t = trenches[i];
      s += `${t.id},${Math.round(t.progress * 10)},${t.collapsed ? 1 : 0},${t.hasRoof ? 1 : 0},${t.hasAntiFpvNet && t.antiFpvCharges > 0 ? 1 : 0}|`;
    }
    return s;
  }

  private computeTreeSig(trees: TreeState[]): string {
    let standing = 0;
    let angleSum = 0;
    for (let i = 0; i < trees.length; i++) {
      if (trees[i].standing) standing++;
      else angleSum += Math.round(trees[i].fallAngle * 10);
    }
    return `${trees.length}:${standing}:${angleSum}`;
  }

  private rebuildRoads(polylines: Vec2[][]): void {
    if (this.roadMesh) {
      this.group.remove(this.roadMesh);
      this.roadMesh.geometry.dispose();
      this.roadMesh = null;
    }

    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    const halfWidth = 3.65;

    for (let polyIdx = 0; polyIdx < polylines.length; polyIdx++) {
      const poly = polylines[polyIdx];
      if (poly.length < 2) continue;
      const yLift = polyIdx > 0 ? 0.095 : 0.08;

      // 1. Clean consecutive duplicates and build vertex list
      const clean: Vec2[] = [poly[0]];
      for (let i = 1; i < poly.length; i++) {
        const prev = clean[clean.length - 1];
        if (Math.hypot(poly[i].x - prev.x, poly[i].z - prev.z) >= 0.2) {
          clean.push(poly[i]);
        }
      }
      if (clean.length < 2) continue;

      // 2. Compute per-segment unit normals
      const segNormals: Vec2[] = [];
      for (let i = 0; i < clean.length - 1; i++) {
        const dx = clean[i + 1].x - clean[i].x;
        const dz = clean[i + 1].z - clean[i].z;
        const len = Math.hypot(dx, dz) || 1;
        segNormals.push({ x: -dz / len, z: dx / len });
      }

      // 3. Compute clamped miter offsets at each original vertex
      const leftPts: Vec2[] = [];
      const rightPts: Vec2[] = [];
      for (let i = 0; i < clean.length; i++) {
        const p = clean[i];
        let mx: number;
        let mz: number;
        let scale = halfWidth;

        if (i === 0) {
          mx = segNormals[0].x;
          mz = segNormals[0].z;
        } else if (i === clean.length - 1) {
          const last = segNormals[segNormals.length - 1];
          mx = last.x;
          mz = last.z;
        } else {
          const n0 = segNormals[i - 1];
          const n1 = segNormals[i];
          const bx = n0.x + n1.x;
          const bz = n0.z + n1.z;
          const blen = Math.hypot(bx, bz);
          if (blen < 1e-4) {
            mx = n1.x;
            mz = n1.z;
          } else {
            mx = bx / blen;
            mz = bz / blen;
            const cosHalf = Math.max(0.55, mx * n0.x + mz * n0.z);
            scale = halfWidth / cosHalf;
          }
        }
        leftPts.push({ x: p.x + mx * scale, z: p.z + mz * scale });
        rightPts.push({ x: p.x - mx * scale, z: p.z - mz * scale });
      }

      // 4. Emit connected UV-mapped quad strips subdivided along terrain height
      let cumDist = 0;
      for (let i = 0; i < clean.length - 1; i++) {
        const cA = clean[i];
        const cB = clean[i + 1];
        const segLen = Math.hypot(cB.x - cA.x, cB.z - cA.z);
        const steps = Math.max(1, Math.ceil(segLen / 3.5));

        const lA = leftPts[i];
        const lB = leftPts[i + 1];
        const rA = rightPts[i];
        const rB = rightPts[i + 1];

        for (let s = 0; s < steps; s++) {
          const t0 = s / steps;
          const t1 = (s + 1) / steps;
          const v0 = (cumDist + segLen * t0) / 14;
          const v1 = (cumDist + segLen * t1) / 14;

          const l1x = lA.x + (lB.x - lA.x) * t0;
          const l1z = lA.z + (lB.z - lA.z) * t0;
          const r1x = rA.x + (rB.x - rA.x) * t0;
          const r1z = rA.z + (rB.z - rA.z) * t0;
          const l2x = lA.x + (lB.x - lA.x) * t1;
          const l2z = lA.z + (lB.z - lA.z) * t1;
          const r2x = rA.x + (rB.x - rA.x) * t1;
          const r2z = rA.z + (rB.z - rA.z) * t1;

          const baseV = pos.length / 3;
          pos.push(
            l1x, this.getHeightAt(l1x, l1z) + yLift, l1z,
            r1x, this.getHeightAt(r1x, r1z) + yLift, r1z,
            l2x, this.getHeightAt(l2x, l2z) + yLift, l2z,
            r2x, this.getHeightAt(r2x, r2z) + yLift, r2z
          );
          uvs.push(0, v0, 1, v0, 0, v1, 1, v1);
          idx.push(baseV, baseV + 2, baseV + 1, baseV + 1, baseV + 2, baseV + 3);
        }
        cumDist += segLen;
      }
    }

    if (pos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      this.roadMesh = new THREE.Mesh(geo, this.roadMat);
      this.roadMesh.receiveShadow = true;
      this.roadMesh.castShadow = false;
      this.roadMesh.renderOrder = 1;
      this.group.add(this.roadMesh);
    }
  }

  private updateTrenchProps(trenches: TrenchSegment[]): void {
    let timberN = 0;
    let bagN = 0;
    let roofN = 0;
    let poleN = 0;
    let netN = 0;

    for (const t of trenches) {
      if (t.progress <= 0.05) continue;
      const dx = t.x2 - t.x1;
      const dz = t.z2 - t.z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.5) continue;
      const yaw = Math.atan2(dx, dz);
      const ux = dx / len;
      const uz = dz / len;
      const nx = -uz;
      const nz = ux;
      const mx = (t.x1 + t.x2) * 0.5;
      const mz = (t.z1 + t.z2) * 0.5;
      const baseY = this.getHeightAt(mx, mz);
      const halfW = t.width * 0.5;
      const wallH = (t.collapsed ? 0.6 : 1.05) * Math.min(1, t.progress);

      // Left and right timber revetment plank walls
      for (const side of [-1, 1]) {
        if (timberN >= MAX_TRENCH_PROPS) break;
        const wx = mx + nx * side * (halfW - 0.1);
        const wz = mz + nz * side * (halfW - 0.1);
        this.dummy.position.set(wx, baseY + wallH * 0.45, wz);
        this.dummy.rotation.set(0, yaw, side * (t.collapsed ? 0.28 : 0.06));
        this.dummy.scale.set(0.14, wallH, len);
        this.dummy.updateMatrix();
        this.timberInst.setMatrixAt(timberN++, this.dummy.matrix);
      }

      // Sandbag parapet along facing side (or both sides slightly)
      const faceDot = t.facingX * nx + t.facingZ * nz;
      const fSide = faceDot >= 0 ? 1 : -1;
      const bagSteps = Math.max(2, Math.floor(len / 1.45));
      for (let i = 0; i < bagSteps && bagN < MAX_SANDBAGS; i++) {
        const s = ((i + 0.5) / bagSteps - 0.5) * len;
        const bx = mx + ux * s + nx * fSide * (halfW + 0.35);
        const bz = mz + uz * s + nz * fSide * (halfW + 0.35);
        const by = this.getHeightAt(bx, bz);
        this.dummy.position.set(bx, by + 0.18 * Math.min(1, t.progress), bz);
        this.dummy.rotation.set(0, yaw + (hash2D(bx, bz) - 0.5) * 0.2, 0);
        this.dummy.scale.set(0.55, 0.32, 1.05);
        this.dummy.updateMatrix();
        this.sandbagInst.setMatrixAt(bagN++, this.dummy.matrix);
      }

      // Duckboard wooden floor planks
      if (timberN < MAX_TRENCH_PROPS && !t.collapsed) {
        this.dummy.position.set(mx, baseY + 0.04, mz);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.set(t.width * 0.62, 0.07, len * 0.94);
        this.dummy.updateMatrix();
        this.timberInst.setMatrixAt(timberN++, this.dummy.matrix);
      }

      // Overhead timber roof cover
      if (t.hasRoof && !t.collapsed && roofN < MAX_NETS) {
        this.dummy.position.set(mx, baseY + 1.55, mz);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.set(t.width + 0.85, 0.32, Math.min(len, 5.2));
        this.dummy.updateMatrix();
        this.roofInst.setMatrixAt(roofN++, this.dummy.matrix);
      }

      // Anti-FPV Drone Net overhead canopy
      if (t.hasAntiFpvNet && t.antiFpvCharges > 0 && netN < MAX_NETS) {
        const netY = baseY + 2.65;
        this.dummy.position.set(mx, netY, mz);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.set(t.width + 1.8, 1, len + 0.6);
        this.dummy.updateMatrix();
        this.netCanopyInst.setMatrixAt(netN++, this.dummy.matrix);

        const corners: [number, number][] = [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ];
        for (const [cx, cz] of corners) {
          if (poleN >= MAX_NETS * 4) break;
          const px = mx + nx * cx * (halfW + 0.85) + ux * cz * (len * 0.46);
          const pz = mz + nz * cx * (halfW + 0.85) + uz * cz * (len * 0.46);
          const py = this.getHeightAt(px, pz);
          this.dummy.position.set(px, py + 1.35, pz);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(1, 2.75, 1);
          this.dummy.updateMatrix();
          this.netPoleInst.setMatrixAt(poleN++, this.dummy.matrix);
        }
      }
    }

    this.timberInst.count = timberN;
    this.timberInst.instanceMatrix.needsUpdate = true;
    this.sandbagInst.count = bagN;
    this.sandbagInst.instanceMatrix.needsUpdate = true;
    this.roofInst.count = roofN;
    this.roofInst.instanceMatrix.needsUpdate = true;
    this.netCanopyInst.count = netN;
    this.netCanopyInst.instanceMatrix.needsUpdate = true;
    this.netPoleInst.count = poleN;
    this.netPoleInst.instanceMatrix.needsUpdate = true;
  }

  private updateTrees(trees: TreeState[]): void {
    let trunkN = 0;
    let broadN = 0;
    let pineN = 0;
    let shadN = 0;
    let stumpN = 0;

    // Natural European autumn-forest tint palettes multiplying neutral-sage/spruce foliage maps
    const broadleafTints = [0x6b7c46, 0x7a884d, 0x5c6e3f, 0x9b894c, 0x9c6e42];
    const pineTints = [0x506b4a, 0x5b7652, 0x4b634e];

    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      const seedA = hash2D(t.x * 1.13, t.z * 0.91);
      const seedB = hash2D(t.z * 0.77, t.x * 1.37);

      if (t.standing) {
        if (trunkN >= MAX_TREES * 2 || shadN >= MAX_TREES) continue;

        const isPine = seedA >= 0.6;
        if (isPine && pineN >= MAX_TREES) continue;
        if (!isPine && broadN >= MAX_TREES) continue;

        // Gnarled branching dark-bark trunk
        const trunkH = t.height * (0.5 + seedA * 0.14);
        const tiltX = (seedA - 0.5) * 0.08;
        const tiltZ = (seedB - 0.5) * 0.08;
        const trunkRad = t.radius * (isPine ? 1.05 : 1.18);
        this.dummy.position.set(t.x, t.y - 0.12, t.z);
        this.dummy.rotation.set(tiltX, seedA * Math.PI * 2, tiltZ);
        this.dummy.scale.set(trunkRad, trunkH, trunkRad);
        this.dummy.updateMatrix();
        this.trunkInst.setMatrixAt(trunkN++, this.dummy.matrix);

        // Subtle ground contact AO complementing crisp opaque directional crown shadows
        const shRad = t.radius * (isPine ? 6.2 + seedB * 1.6 : 7.8 + seedB * 2.0);
        this.dummy.position.set(t.x, t.y + 0.07, t.z);
        this.dummy.rotation.set(0, seedA * Math.PI, 0);
        this.dummy.scale.set(shRad, 1, shRad);
        this.dummy.updateMatrix();
        this.treeShadowInst.setMatrixAt(shadN++, this.dummy.matrix);

        const topX = t.x + Math.sin(tiltZ) * trunkH * 0.32;
        const topZ = t.z + Math.sin(tiltX) * trunkH * 0.32;
        const rBase = Math.max(1.5, t.radius * 4.5);
        const shadeVar = 0.88 + seedB * 0.22;

        if (isPine) {
          // Sculpted scalloped 3-tier spruce/pine crown draped naturally over the upper trunk
          this.dummy.position.set(topX, t.y + trunkH * 0.78, topZ);
          this.dummy.rotation.set(tiltX * 0.6, seedB * Math.PI * 2, tiltZ * 0.6);
          this.dummy.scale.set(rBase * 1.12, rBase * 1.28, rBase * 1.12);
          this.dummy.updateMatrix();
          this.pineCanopyInst.setMatrixAt(pineN, this.dummy.matrix);
          const hex = pineTints[Math.floor(seedB * pineTints.length) % pineTints.length];
          this.tempColor.setHex(hex).multiplyScalar(shadeVar);
          this.pineCanopyInst.setColorAt(pineN, this.tempColor);
          pineN++;
        } else {
          // Sculpted opaque 3-lobe broadleaf oak/birch/autumn crown seated on forked limbs
          this.dummy.position.set(topX, t.y + trunkH * 0.94, topZ);
          this.dummy.rotation.set(tiltX * 0.5, seedA * Math.PI * 2, tiltZ * 0.5);
          this.dummy.scale.set(rBase * 1.05, rBase * 0.96, rBase * 1.05);
          this.dummy.updateMatrix();
          this.broadleafCanopyInst.setMatrixAt(broadN, this.dummy.matrix);
          const hex = broadleafTints[Math.floor((seedA / 0.6) * broadleafTints.length) % broadleafTints.length];
          this.tempColor.setHex(hex).multiplyScalar(shadeVar);
          this.broadleafCanopyInst.setColorAt(broadN, this.tempColor);
          broadN++;
        }
      } else {
        if (stumpN < MAX_TREES) {
          this.dummy.position.set(t.x, t.y - 0.05, t.z);
          this.dummy.rotation.set(0, t.fallDir, 0);
          this.dummy.scale.set(t.radius * 1.25, 1, t.radius * 1.25);
          this.dummy.updateMatrix();
          this.stumpInst.setMatrixAt(stumpN++, this.dummy.matrix);
        }
        // Fallen splintered log lying on ground
        if (t.fallAngle > 0.2 && trunkN < MAX_TREES * 2) {
          this.dummy.position.set(t.x, t.y + t.radius * 0.26, t.z);
          this.dummy.rotation.set(Math.PI * 0.48, t.fallDir, 0);
          this.dummy.scale.set(t.radius * 0.88, t.height * 0.58, t.radius * 0.88);
          this.dummy.updateMatrix();
          this.trunkInst.setMatrixAt(trunkN++, this.dummy.matrix);
        }
      }
    }

    this.trunkInst.count = trunkN;
    this.trunkInst.instanceMatrix.needsUpdate = true;
    this.broadleafCanopyInst.count = broadN;
    this.broadleafCanopyInst.instanceMatrix.needsUpdate = true;
    if (this.broadleafCanopyInst.instanceColor) this.broadleafCanopyInst.instanceColor.needsUpdate = true;
    this.pineCanopyInst.count = pineN;
    this.pineCanopyInst.instanceMatrix.needsUpdate = true;
    if (this.pineCanopyInst.instanceColor) this.pineCanopyInst.instanceColor.needsUpdate = true;
    this.treeShadowInst.count = shadN;
    this.treeShadowInst.instanceMatrix.needsUpdate = true;
    this.stumpInst.count = stumpN;
    this.stumpInst.instanceMatrix.needsUpdate = true;
  }

  private isNearRoad(x: number, z: number, polylines: Vec2[][], minDist: number): boolean {
    const minSq = minDist * minDist;
    for (const poly of polylines) {
      for (let i = 0; i < poly.length - 1; i++) {
        const { distSq } = distToSegmentSq(x, z, poly[i].x, poly[i].z, poly[i + 1].x, poly[i + 1].z);
        if (distSq < minSq) return true;
      }
    }
    return false;
  }

  private isInsideBuilding(x: number, z: number, snapshot: RenderSnapshot, pad: number): boolean {
    for (const wb of snapshot.worldBuildings) {
      const dx = x - wb.x;
      const dz = z - wb.z;
      const r = Math.hypot(wb.width, wb.depth) * 0.52 + pad;
      if (dx * dx + dz * dz < r * r) return true;
    }
    for (const b of snapshot.buildings) {
      const dx = x - b.x;
      const dz = z - b.z;
      const r = b.radius + pad + 2;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private isInsideOtherBuilding(
    x: number,
    z: number,
    snapshot: RenderSnapshot,
    skipBuildingId: number,
    pad: number
  ): boolean {
    for (const wb of snapshot.worldBuildings) {
      const dx = x - wb.x;
      const dz = z - wb.z;
      const r = Math.hypot(wb.width, wb.depth) * 0.52 + pad;
      if (dx * dx + dz * dz < r * r) return true;
    }
    for (const b of snapshot.buildings) {
      if (b.id === skipBuildingId) continue;
      const dx = x - b.x;
      const dz = z - b.z;
      const r = b.radius + pad + 1.5;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private buildBattlefieldDressing(snapshot: RenderSnapshot): void {
    const roads = snapshot.roadPolylines;
    let bushN = 0;
    let grassN = 0;
    let fPostN = 0;
    let fRailN = 0;
    let wallN = 0;
    let boulderN = 0;
    let barrelN = 0;
    let crateN = 0;
    let bollardN = 0;
    let tPoleN = 0;
    const wireVerts: number[] = [];

    const grassTints = [0xdce2c4, 0xd6d4b2, 0xcad4b0, 0xddd8ba];
    const barrelTints = [0x556045, 0x7a5542, 0x4d6272, 0x43484c];
    const crateTints = [0xb4966e, 0x6b7454, 0x8c7052];

    const pushGrass = (gx: number, gz: number, minS: number, maxS: number): void => {
      if (grassN >= MAX_GRASS) return;
      if (gx < 6 || gx > MAP_SIZE - 6 || gz < 6 || gz > MAP_SIZE - 6) return;
      if (this.isNearRoad(gx, gz, roads, 3.85)) return;
      const gy = this.getHeightAt(gx, gz);
      const lo = Math.max(0.64, minS);
      const hi = Math.min(1.05, maxS);
      const s = lo + hash2D(gx * 1.7, gz * 1.3) * Math.max(0.08, hi - lo);
      this.dummy.position.set(gx, gy - 0.04, gz);
      this.dummy.rotation.set(0, hash2D(gz * 2.1, gx * 0.9) * Math.PI * 2, 0);
      this.dummy.scale.set(s * 1.05, s * (0.72 + hash2D(gx, gz) * 0.34), s * 1.05);
      this.dummy.updateMatrix();
      this.grassTuftInst.setMatrixAt(grassN, this.dummy.matrix);
      const gHex = grassTints[Math.floor(hash2D(gx * 0.6, gz * 0.8) * grassTints.length) % grassTints.length];
      this.tempColor.setHex(gHex).multiplyScalar(0.9 + hash2D(gz, gx) * 0.16);
      this.grassTuftInst.setColorAt(grassN, this.tempColor);
      grassN++;
    };

    // 1. Undergrowth bushes & grass tufts clustered organically near woodlines & hedgerows
    const bushPalette = [0x5e6e3e, 0x6f7c46, 0x826f44, 0x56663a];
    for (let i = 0; i < snapshot.trees.length; i++) {
      const t = snapshot.trees[i];
      if (!t.standing) continue;
      const h0 = hash2D(t.x * 2.1, t.z * 1.9);
      const count = h0 > 0.48 ? 2 : 1;
      for (let k = 0; k < count && bushN < MAX_BUSHES; k++) {
        const ang = hash2D(t.x + k * 7.3, t.z - k * 3.1) * Math.PI * 2;
        const dist = 2.2 + hash2D(t.z + k * 2.9, t.x + k * 5.7) * 4.8;
        const bx = t.x + Math.cos(ang) * dist;
        const bz = t.z + Math.sin(ang) * dist;
        if (bx < 8 || bx > MAP_SIZE - 8 || bz < 8 || bz > MAP_SIZE - 8) continue;
        if (this.isNearRoad(bx, bz, roads, 4.6) || this.isInsideBuilding(bx, bz, snapshot, 1.5)) continue;

        const by = this.getHeightAt(bx, bz);
        const s = 0.78 + hash2D(bx, bz) * 0.92;
        this.dummy.position.set(bx, by - 0.04, bz);
        this.dummy.rotation.set(0, ang, 0);
        this.dummy.scale.set(s * 1.2, s * 0.95, s * 1.1);
        this.dummy.updateMatrix();
        this.bushInst.setMatrixAt(bushN, this.dummy.matrix);
        const colHex = bushPalette[Math.floor(hash2D(bx * 0.5, bz * 0.5) * bushPalette.length) % bushPalette.length];
        this.tempColor.setHex(colHex).multiplyScalar(0.84 + hash2D(bz, bx) * 0.24);
        this.bushInst.setColorAt(bushN, this.tempColor);
        bushN++;
      }

      // Grass tufts nestled around standing tree roots
      for (let g = 0; g < 2 && grassN < MAX_GRASS; g++) {
        const ga = hash2D(t.x - g * 4.1, t.z + g * 6.3) * Math.PI * 2;
        const gd = 1.25 + hash2D(t.z + g * 1.9, t.x - g * 2.7) * 2.8;
        const gx = t.x + Math.cos(ga) * gd;
        const gz = t.z + Math.sin(ga) * gd;
        if (!this.isInsideBuilding(gx, gz, snapshot, 0.8)) {
          pushGrass(gx, gz, 0.82, 1.38);
        }
      }
    }

    // 2. Scattered rocky boulders along ridges & wooded slopes
    for (let i = 0; i < 220 && boulderN < MAX_BOULDERS; i++) {
      const bx = 18 + hash2D(i * 13.7, 5.1) * (MAP_SIZE - 36);
      const bz = 18 + hash2D(7.3, i * 19.3) * (MAP_SIZE - 36);
      const by = this.getHeightAt(bx, bz);
      if (by < 3.6 && hash2D(bx, bz) < 0.72) continue;
      if (this.isNearRoad(bx, bz, roads, 5.5) || this.isInsideBuilding(bx, bz, snapshot, 2.5)) continue;

      const s = 0.45 + hash2D(i * 3.1, bz) * 1.05;
      this.dummy.position.set(bx, by + s * 0.14, bz);
      this.dummy.rotation.set(hash2D(bx, i) * 0.5, hash2D(bz, i) * 6.28, hash2D(i, bx) * 0.4);
      this.dummy.scale.set(s * 1.25, s * 0.72, s);
      this.dummy.updateMatrix();
      this.boulderInst.setMatrixAt(boulderN++, this.dummy.matrix);
    }

    // 3. Weathered village fences, low stone walls, yard barrels/crates & plinth grass tufts
    for (let i = 0; i < snapshot.worldBuildings.length; i++) {
      const wb = snapshot.worldBuildings[i];
      const cosR = Math.cos(wb.rotation);
      const sinR = Math.sin(wb.rotation);
      const useStone = wb.id % 3 === 0;
      const side = wb.id % 2 === 0 ? 1 : -1;
      const halfSpan = wb.width * 0.5 + 3.2;
      const offZ = side * (wb.depth * 0.5 + 3.2);

      // Build run along back/side edge of building yard
      const segs = 4;
      const segLen = (halfSpan * 1.8) / segs;
      for (let s = 0; s < segs; s++) {
        const lx = -halfSpan * 0.9 + (s + 0.5) * segLen;
        const wx = wb.x + lx * cosR - offZ * sinR;
        const wz = wb.z + lx * sinR + offZ * cosR;
        if (wx < 10 || wx > MAP_SIZE - 10 || wz < 10 || wz > MAP_SIZE - 10) continue;
        if (this.isNearRoad(wx, wz, roads, 4.4)) continue;
        const wy = this.getHeightAt(wx, wz);

        if (useStone && wallN < MAX_STONE_WALLS) {
          this.dummy.position.set(wx, wy - 0.04, wz);
          this.dummy.rotation.set(0, wb.rotation, 0);
          this.dummy.scale.set(segLen * 0.96, 0.85 + hash2D(wx, wz) * 0.3, 1);
          this.dummy.updateMatrix();
          this.stoneWallInst.setMatrixAt(wallN++, this.dummy.matrix);
        } else if (fPostN < MAX_FENCE_POSTS && fRailN < MAX_FENCE_RAILS - 2) {
          const lx0 = lx - segLen * 0.5;
          const px = wb.x + lx0 * cosR - offZ * sinR;
          const pz = wb.z + lx0 * sinR + offZ * cosR;
          if (!this.isNearRoad(px, pz, roads, 4.2)) {
            this.dummy.position.set(px, this.getHeightAt(px, pz) - 0.05, pz);
            this.dummy.rotation.set(0, wb.rotation + (hash2D(px, pz) - 0.5) * 0.08, (hash2D(pz, px) - 0.5) * 0.06);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.fencePostInst.setMatrixAt(fPostN++, this.dummy.matrix);
          }
          // Twin horizontal fence rails
          for (const ry of [0.38, 0.78]) {
            this.dummy.position.set(wx, wy + ry, wz);
            this.dummy.rotation.set(0, wb.rotation, 0);
            this.dummy.scale.set(segLen, 1, 1);
            this.dummy.updateMatrix();
            this.fenceRailInst.setMatrixAt(fRailN++, this.dummy.matrix);
          }
        }
        pushGrass(wx + (hash2D(wx, wz) - 0.5) * 1.1, wz + (hash2D(wz, wx) - 0.5) * 1.1, 0.68, 1.15);
      }

      // Grass clumps hugging building plinth corners
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const lx = sx * (wb.width * 0.5 + 0.85);
          const lz = sz * (wb.depth * 0.5 + 0.85);
          pushGrass(wb.x + lx * cosR - lz * sinR, wb.z + lx * sinR + lz * cosR, 0.64, 1.1);
        }
      }

      // Yard steel barrels & wooden supply crates tucked beside buildings
      const yardSide = wb.id % 2 === 0 ? -1 : 1;
      for (let bIdx = 0; bIdx < 2 && barrelN < MAX_BARRELS; bIdx++) {
        const lx = yardSide * (wb.width * 0.5 + 0.95 + bIdx * 0.62);
        const lz = (side * (wb.depth * 0.25)) + (bIdx - 0.5) * 0.72;
        const px = wb.x + lx * cosR - lz * sinR;
        const pz = wb.z + lx * sinR + lz * cosR;
        if (this.isNearRoad(px, pz, roads, 4.15)) continue;
        this.dummy.position.set(px, this.getHeightAt(px, pz) - 0.02, pz);
        this.dummy.rotation.set(0, hash2D(px, pz) * Math.PI * 2, 0);
        this.dummy.scale.setScalar(0.92 + hash2D(pz, px) * 0.16);
        this.dummy.updateMatrix();
        this.barrelInst.setMatrixAt(barrelN, this.dummy.matrix);
        const bHex = barrelTints[(wb.id + bIdx) % barrelTints.length];
        this.tempColor.setHex(bHex);
        this.barrelInst.setColorAt(barrelN, this.tempColor);
        barrelN++;
      }

      for (let cIdx = 0; cIdx < 2 && crateN < MAX_CRATES; cIdx++) {
        const lx = -yardSide * (wb.width * 0.5 + 1.05);
        const lz = -side * (wb.depth * 0.18) + (cIdx - 0.5) * 0.96;
        const px = wb.x + lx * cosR - lz * sinR;
        const pz = wb.z + lx * sinR + lz * cosR;
        if (this.isNearRoad(px, pz, roads, 4.15)) continue;
        this.dummy.position.set(px, this.getHeightAt(px, pz) - 0.02, pz);
        this.dummy.rotation.set(0, wb.rotation + (hash2D(px, pz) - 0.5) * 0.45, 0);
        this.dummy.scale.setScalar(0.9 + hash2D(pz, px) * 0.24);
        this.dummy.updateMatrix();
        this.crateInst.setMatrixAt(crateN, this.dummy.matrix);
        const cHex = crateTints[(wb.id + cIdx) % crateTints.length];
        this.tempColor.setHex(cHex);
        this.crateInst.setColorAt(crateN, this.tempColor);
        crateN++;
      }
    }

    // 4. Roadside wooden telegraph poles + sagging catenary wires + road-verge grass & Flag B bollards
    const flagB = snapshot.flags.find((f) => f.id === 'B');
    const villageCx = flagB ? flagB.x : MAP_SIZE * 0.5;
    const villageCz = flagB ? flagB.z : MAP_SIZE * 0.5;

    for (let pIdx = 0; pIdx < roads.length; pIdx++) {
      const poly = roads[pIdx];
      let bollardAcc = 8;
      for (let i = 0; i < poly.length - 1; i++) {
        const a = poly[i];
        const b = poly[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.8) continue;
        const nx = -dz / len;
        const nz = dx / len;

        // Road-verge grass tufts
        const gSteps = Math.max(1, Math.floor(len / 8));
        for (let s = 0; s < gSteps && grassN < MAX_GRASS; s++) {
          const u = (s + 0.35 + hash2D(a.x + s, b.z) * 0.3) / gSteps;
          const side = s % 2 === 0 ? 1 : -1;
          const off = 4.05 + hash2D(b.x, a.z + s) * 2.1;
          const gx = a.x + dx * u + nx * side * off;
          const gz = a.z + dz * u + nz * side * off;
          if (!this.isInsideBuilding(gx, gz, snapshot, 0.9)) {
            pushGrass(gx, gz, 0.72, 1.32);
          }
        }

        // Flag B village roadside concrete bollards
        let bd = 16 - bollardAcc;
        while (bd < len && bollardN < MAX_BOLLARDS) {
          const u = bd / len;
          const mx = a.x + dx * u;
          const mz = a.z + dz * u;
          if (Math.hypot(mx - villageCx, mz - villageCz) < 52) {
            const side = bollardN % 2 === 0 ? 1 : -1;
            const px = mx + nx * side * 4.15;
            const pz = mz + nz * side * 4.15;
            if (!this.isInsideBuilding(px, pz, snapshot, 1.2) && !this.isNearRoad(px, pz, roads, 3.85)) {
              this.dummy.position.set(px, this.getHeightAt(px, pz) - 0.04, pz);
              this.dummy.rotation.set(0, hash2D(px, pz) * Math.PI, (hash2D(pz, px) - 0.5) * 0.08);
              this.dummy.scale.setScalar(0.92 + hash2D(px, pz) * 0.16);
              this.dummy.updateMatrix();
              this.bollardInst.setMatrixAt(bollardN++, this.dummy.matrix);
            }
          }
          bd += 16;
        }
        bollardAcc = (bollardAcc + len) % 16;
      }
    }

    const mainPoly = roads[0];
    if (mainPoly && mainPoly.length >= 2) {
      let acc = 14;
      const spacing = 30;
      let prevPole: { x: number; y: number; z: number; nx: number; nz: number } | null = null;

      for (let i = 0; i < mainPoly.length - 1 && tPoleN < MAX_TELEGRAPH_POLES; i++) {
        const a = mainPoly[i];
        const b = mainPoly[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.5) continue;
        const nx = -dz / len;
        const nz = dx / len;
        const yaw = Math.atan2(dx, dz);

        let d = spacing - acc;
        while (d < len && tPoleN < MAX_TELEGRAPH_POLES) {
          const t = d / len;
          const px = a.x + dx * t + nx * 4.8;
          const pz = a.z + dz * t + nz * 4.8;
          if (!this.isInsideBuilding(px, pz, snapshot, 1.8) && !this.isNearRoad(px, pz, roads.slice(1), 3.6)) {
            const py = this.getHeightAt(px, pz);
            this.dummy.position.set(px, py - 0.15, pz);
            this.dummy.rotation.set(0, yaw, (hash2D(px, pz) - 0.5) * 0.05);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.telegraphPoleInst.setMatrixAt(tPoleN, this.dummy.matrix);

            this.dummy.position.set(px, py + 6.9, pz);
            this.dummy.rotation.set(0, yaw, 0);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.telegraphArmInst.setMatrixAt(tPoleN, this.dummy.matrix);
            tPoleN++;

            const cur = { x: px, y: py + 6.9, z: pz, nx, nz };
            if (prevPole && Math.hypot(cur.x - prevPole.x, cur.z - prevPole.z) < 42) {
              // Dual sagging catenary wires between adjacent telegraph poles
              for (const wireOff of [-0.78, 0.78]) {
                const segs = 5;
                for (let s = 0; s < segs; s++) {
                  const u0 = s / segs;
                  const u1 = (s + 1) / segs;
                  const sag0 = Math.sin(u0 * Math.PI) * 0.95;
                  const sag1 = Math.sin(u1 * Math.PI) * 0.95;
                  wireVerts.push(
                    prevPole.x + prevPole.nx * wireOff + (cur.x + cur.nx * wireOff - (prevPole.x + prevPole.nx * wireOff)) * u0,
                    prevPole.y + (cur.y - prevPole.y) * u0 - sag0,
                    prevPole.z + prevPole.nz * wireOff + (cur.z + cur.nz * wireOff - (prevPole.z + prevPole.nz * wireOff)) * u0,
                    prevPole.x + prevPole.nx * wireOff + (cur.x + cur.nx * wireOff - (prevPole.x + prevPole.nx * wireOff)) * u1,
                    prevPole.y + (cur.y - prevPole.y) * u1 - sag1,
                    prevPole.z + prevPole.nz * wireOff + (cur.z + cur.nz * wireOff - (prevPole.z + prevPole.nz * wireOff)) * u1
                  );
                }
              }
            }
            prevPole = cur;
          }
          d += spacing;
        }
        acc = (acc + len) % spacing;
      }
    }

    // 5. Hero low-poly PBR GLB prop placements (wrecked cars, farm tractors, field generators)
    const nextProps: typeof this.propPlacements = [];
    const usedPropCoords: Array<{ x: number; z: number }> = [];
    const tooCloseToOtherProp = (x: number, z: number, minDist: number): boolean =>
      usedPropCoords.some((p) => Math.hypot(p.x - x, p.z - z) < minDist);

    // 5a. Up to 3 WRECKED_CAR props parked/abandoned along village road verges near Flag B
    if (mainPoly && mainPoly.length >= 2) {
      let carsPlaced = 0;
      for (let i = 0; i < mainPoly.length - 1 && carsPlaced < 3; i++) {
        const a = mainPoly[i];
        const b = mainPoly[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 6) continue;
        const mx = (a.x + b.x) * 0.5;
        const mz = (a.z + b.z) * 0.5;
        if (Math.hypot(mx - villageCx, mz - villageCz) > 70) continue;
        const nx = -dz / len;
        const nz = dx / len;
        const roadYaw = Math.atan2(dx, dz);

        for (const side of [carsPlaced % 2 === 0 ? 1 : -1, carsPlaced % 2 === 0 ? -1 : 1]) {
          const off = 5.4 + (carsPlaced % 2) * 1.1;
          const px = mx + nx * side * off;
          const pz = mz + nz * side * off;
          if (
            px < 16 ||
            px > MAP_SIZE - 16 ||
            pz < 16 ||
            pz > MAP_SIZE - 16 ||
            this.isNearRoad(px, pz, roads, 4.45) ||
            this.isInsideBuilding(px, pz, snapshot, 2.3) ||
            tooCloseToOtherProp(px, pz, 16)
          ) {
            continue;
          }
          nextProps.push({
            kind: 'WRECKED_CAR',
            x: px,
            z: pz,
            yaw: roadYaw + (carsPlaced % 2 === 0 ? 0.36 : -0.52),
            scale: 1.0,
            shadowScale: 4.8,
          });
          usedPropCoords.push({ x: px, z: pz });
          carsPlaced++;
          break;
        }
      }
    }

    // 5b. 2 FARM_TRACTOR props in open farmland outside village & base perimeters
    const tractorCandidates: Array<{ x: number; z: number; yaw: number }> = [
      { x: villageCx - 28, z: villageCz - 56, yaw: 0.65 },
      { x: villageCx + 34, z: villageCz + 58, yaw: -2.1 },
      { x: villageCx - 48, z: villageCz + 46, yaw: 1.3 },
      { x: villageCx + 52, z: villageCz - 44, yaw: -0.9 },
    ];
    let tractorsPlaced = 0;
    for (const baseCand of tractorCandidates) {
      if (tractorsPlaced >= 2) break;
      let placed = false;
      for (let attempt = 0; attempt < 8 && !placed; attempt++) {
        const ang = attempt * 0.78;
        const rad = attempt === 0 ? 0 : 10 + attempt * 4;
        const px = Math.max(24, Math.min(MAP_SIZE - 24, baseCand.x + Math.cos(ang) * rad));
        const pz = Math.max(24, Math.min(MAP_SIZE - 24, baseCand.z + Math.sin(ang) * rad));
        if (
          this.isNearRoad(px, pz, roads, 7.5) ||
          this.isInsideBuilding(px, pz, snapshot, 6.5) ||
          tooCloseToOtherProp(px, pz, 28)
        ) {
          continue;
        }
        nextProps.push({
          kind: 'FARM_TRACTOR',
          x: px,
          z: pz,
          yaw: baseCand.yaw,
          scale: 1.0,
          shadowScale: 4.5,
        });
        usedPropCoords.push({ x: px, z: pz });
        tractorsPlaced++;
        placed = true;
      }
    }

    // 5c. Up to 3 FIELD_GENERATOR props tucked cleanly beside West HQ / FACTORY / RESEARCH pads
    const genTargets = snapshot.buildings.filter(
      (b) => b.alive && (b.kind === 'HQ' || b.kind === 'FACTORY' || b.kind === 'RESEARCH')
    );
    // Prioritize player/WEST base pads first so base overview always showcases them
    genTargets.sort((a, b) => {
      const aw = a.faction === snapshot.playerFaction ? 0 : 1;
      const bw = b.faction === snapshot.playerFaction ? 0 : 1;
      return aw - bw;
    });
    let gensPlaced = 0;
    for (const b of genTargets) {
      if (gensPlaced >= 3) break;
      const angles = [0.65, -0.75, 2.35, -2.25, 1.57, -1.57];
      for (const ang of angles) {
        const dist = b.radius + 2.85;
        const px = b.x + Math.cos(ang) * dist;
        const pz = b.z + Math.sin(ang) * dist;
        if (
          px < 14 ||
          px > MAP_SIZE - 14 ||
          pz < 14 ||
          pz > MAP_SIZE - 14 ||
          this.isNearRoad(px, pz, roads, 4.4) ||
          this.isInsideOtherBuilding(px, pz, snapshot, b.id, 1.4) ||
          tooCloseToOtherProp(px, pz, 5.5)
        ) {
          continue;
        }
        nextProps.push({
          kind: 'FIELD_GENERATOR',
          x: px,
          z: pz,
          yaw: ang + Math.PI * 0.5,
          scale: 1.0,
          shadowScale: 2.9,
        });
        usedPropCoords.push({ x: px, z: pz });
        gensPlaced++;
        break;
      }
    }

    this.propPlacements = nextProps;
    this.propPlacementsDirty = true;

    this.bushInst.count = bushN;
    this.bushInst.instanceMatrix.needsUpdate = true;
    if (this.bushInst.instanceColor) this.bushInst.instanceColor.needsUpdate = true;
    this.grassTuftInst.count = grassN;
    this.grassTuftInst.instanceMatrix.needsUpdate = true;
    if (this.grassTuftInst.instanceColor) this.grassTuftInst.instanceColor.needsUpdate = true;
    this.boulderInst.count = boulderN;
    this.boulderInst.instanceMatrix.needsUpdate = true;
    this.fencePostInst.count = fPostN;
    this.fencePostInst.instanceMatrix.needsUpdate = true;
    this.fenceRailInst.count = fRailN;
    this.fenceRailInst.instanceMatrix.needsUpdate = true;
    this.stoneWallInst.count = wallN;
    this.stoneWallInst.instanceMatrix.needsUpdate = true;
    this.barrelInst.count = barrelN;
    this.barrelInst.instanceMatrix.needsUpdate = true;
    if (this.barrelInst.instanceColor) this.barrelInst.instanceColor.needsUpdate = true;
    this.crateInst.count = crateN;
    this.crateInst.instanceMatrix.needsUpdate = true;
    if (this.crateInst.instanceColor) this.crateInst.instanceColor.needsUpdate = true;
    this.bollardInst.count = bollardN;
    this.bollardInst.instanceMatrix.needsUpdate = true;
    this.telegraphPoleInst.count = tPoleN;
    this.telegraphPoleInst.instanceMatrix.needsUpdate = true;
    this.telegraphArmInst.count = tPoleN;
    this.telegraphArmInst.instanceMatrix.needsUpdate = true;

    if (this.telegraphWireLines) {
      this.group.remove(this.telegraphWireLines);
      this.telegraphWireLines.geometry.dispose();
      (this.telegraphWireLines.material as THREE.Material).dispose();
      this.telegraphWireLines = null;
    }
    if (wireVerts.length > 0) {
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));
      this.telegraphWireLines = new THREE.LineSegments(
        wg,
        new THREE.LineBasicMaterial({ color: 0x1c1e20, transparent: true, opacity: 0.72 })
      );
      this.group.add(this.telegraphWireLines);
    }
  }

  private syncHeroProps(): void {
    // Clear existing clones without disposing geometries/materials owned by propLibrary
    while (this.propsGroup.children.length > 0) {
      const child = this.propsGroup.children[this.propsGroup.children.length - 1];
      this.propsGroup.remove(child);
      if (child instanceof THREE.Mesh && child.userData?.ownsGeo) {
        child.geometry.dispose();
      }
    }

    for (const p of this.propPlacements) {
      const model = this.propLibrary.getModel(p.kind);
      if (!model) continue;
      const y = this.getHeightAt(p.x, p.z);
      model.position.set(p.x, y - 0.03, p.z);
      model.rotation.y = p.yaw;
      model.scale.setScalar(p.scale);
      this.propsGroup.add(model);

      const shadowGeo = new THREE.PlaneGeometry(p.shadowScale, p.shadowScale * 0.65);
      shadowGeo.rotateX(-Math.PI / 2);
      const shadowMesh = new THREE.Mesh(shadowGeo, this.propContactShadowMat);
      shadowMesh.position.set(p.x, y + 0.05, p.z);
      shadowMesh.rotation.y = p.yaw;
      shadowMesh.userData.ownsGeo = true;
      this.propsGroup.add(shadowMesh);
    }

    this.appliedPropVersion = this.propLibrary.getLoadedVersion();
    this.propPlacementsDirty = false;
  }

  private updateCraters(craters: RenderSnapshot['craters']): void {
    let n = 0;
    const start = Math.max(0, craters.length - MAX_CRATERS);
    for (let i = start; i < craters.length; i++) {
      const c = craters[i];
      const y = this.getHeightAt(c.x, c.z) + 0.08;
      this.dummy.position.set(c.x, y, c.z);
      this.dummy.rotation.set(0, hash2D(c.x, c.z) * Math.PI * 2, 0);
      this.dummy.scale.set(c.radius * 1.18, 1, c.radius * 1.18);
      this.dummy.updateMatrix();
      this.craterInst.setMatrixAt(n++, this.dummy.matrix);
    }
    this.craterInst.count = n;
    this.craterInst.instanceMatrix.needsUpdate = true;
  }

  private drawFlagSign(vis: FlagVisual, f: FlagPoint): void {
    const ctx = vis.signCtx;
    const cw = vis.signCanvas.width;
    const ch = vis.signCanvas.height;
    ctx.clearRect(0, 0, cw, ch);

    const borderCol =
      f.owner === 'WEST' ? '#3d9eff' : f.owner === 'EAST' ? '#ef4a4a' : '#e8c547';
    const fillBg =
      f.owner === 'WEST'
        ? 'rgba(12, 34, 62, 0.90)'
        : f.owner === 'EAST'
          ? 'rgba(64, 16, 16, 0.90)'
          : 'rgba(16, 20, 22, 0.88)';

    const x = 8;
    const y = 10;
    const w = cw - 16;
    const h = ch - 20;
    roundRectPath(ctx, x, y, w, h, 16);
    ctx.fillStyle = fillBg;
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = borderCol;
    ctx.stroke();

    // Small flag icon badge + uppercase label
    ctx.fillStyle = borderCol;
    ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚑', x + 20, y + 40);

    ctx.fillStyle = '#f5f2e8';
    ctx.font = '800 30px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(getFlagSignLabel(f), cw * 0.5 + 14, y + 40);

    // Live capture progress bar inside bottom of billboard
    const bx = x + 20;
    const by = y + h - 28;
    const bw = w - 40;
    const bh = 14;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(bx, by, bw, bh);

    const p = Math.max(-1, Math.min(1, f.captureProgress));
    const fillW = Math.abs(p) * bw;
    if (fillW > 1) {
      ctx.fillStyle = p >= 0 ? '#3d9eff' : '#ef4a4a';
      if (p >= 0) {
        ctx.fillRect(bx, by, fillW, bh);
      } else {
        ctx.fillRect(bx + (bw - fillW), by, fillW, bh);
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, bw, bh);

    vis.signTex.needsUpdate = true;
  }

  private updateFlags(flags: FlagPoint[], fpvActive: boolean): void {
    for (const f of flags) {
      let vis = this.flagVisuals.get(f.id);
      if (!vis) {
        const group = new THREE.Group();
        const baseGeo = new THREE.CylinderGeometry(1.1, 1.35, 0.35, 10);
        const baseMat = new THREE.MeshStandardMaterial({ color: 0x67655e, roughness: 0.9 });
        const base = new THREE.Mesh(baseGeo, baseMat);
        base.position.y = 0.17;
        base.receiveShadow = true;
        group.add(base);

        const mastGeo = new THREE.CylinderGeometry(0.11, 0.14, 10.5, 8);
        const mastMat = new THREE.MeshStandardMaterial({ color: 0x454a50, metalness: 0.7, roughness: 0.4 });
        const mast = new THREE.Mesh(mastGeo, mastMat);
        mast.position.y = 5.25;
        mast.castShadow = true;
        group.add(mast);

        const bannerGeo = new THREE.PlaneGeometry(3.8, 2.1, 4, 1);
        bannerGeo.translate(1.9, 0, 0);
        const bannerMat = new THREE.MeshStandardMaterial({
          color: 0xd9d2c0,
          side: THREE.DoubleSide,
          roughness: 0.8,
        });
        const banner = new THREE.Mesh(bannerGeo, bannerMat);
        banner.position.set(0.08, 9.2, 0);
        group.add(banner);

        const ringGeo = new THREE.RingGeometry(f.radius - 0.55, f.radius, 40);
        ringGeo.rotateX(-Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xded6be,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.y = 0.25;
        group.add(ring);

        const arcGeo = new THREE.CircleGeometry(f.radius - 0.7, 32);
        arcGeo.rotateX(-Math.PI / 2);
        const arcMat = new THREE.MeshBasicMaterial({
          color: 0x3b8eea,
          transparent: true,
          opacity: 0.12,
          depthWrite: false,
        });
        const progressArc = new THREE.Mesh(arcGeo, arcMat);
        progressArc.position.y = 0.2;
        group.add(progressArc);

        // Prominent high-DPI 3D floating flag signpost
        const signCanvas = document.createElement('canvas');
        signCanvas.width = 512;
        signCanvas.height = 128;
        const signCtx = signCanvas.getContext('2d')!;
        const signTex = new THREE.CanvasTexture(signCanvas);
        signTex.colorSpace = THREE.SRGBColorSpace;
        const signSprite = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: signTex, transparent: true, depthTest: false })
        );
        signSprite.position.set(0, 13.0, 0);
        signSprite.scale.set(12.8, 3.2, 1);
        signSprite.renderOrder = 11;
        group.add(signSprite);

        this.flagsGroup.add(group);
        vis = {
          group,
          banner,
          bannerMat,
          ringMat,
          progressArc,
          signSprite,
          signCanvas,
          signCtx,
          signTex,
          signSig: '',
          lastOwner: null,
        };
        this.flagVisuals.set(f.id, vis);
      }

      vis.group.position.set(f.x, f.y, f.z);
      vis.signSprite.visible = !fpvActive;
      vis.signSprite.position.y = 12.6 + Math.sin(this.animTime * 1.8 + f.x * 0.05) * 0.22;

      const sig = `${f.owner ?? 'N'}|${Math.round(f.captureProgress * 40)}`;
      if (vis.signSig !== sig) {
        vis.signSig = sig;
        this.drawFlagSign(vis, f);
      }

      // Animate banner flutter
      vis.banner.rotation.y = Math.sin(this.animTime * 2.4 + f.x * 0.1) * 0.22 + 0.35;
      vis.banner.position.y = 6.5 + Math.abs(f.captureProgress) * 2.7;

      const neutralCol = new THREE.Color(0xe8c547);
      const westCol = new THREE.Color(0x3d9eff);
      const eastCol = new THREE.Color(0xef4a4a);
      if (f.captureProgress >= 0) {
        this.tempColor.copy(neutralCol).lerp(westCol, Math.min(1, f.captureProgress));
      } else {
        this.tempColor.copy(neutralCol).lerp(eastCol, Math.min(1, -f.captureProgress));
      }
      vis.bannerMat.color.copy(this.tempColor);
      vis.ringMat.color.copy(this.tempColor);

      const arcMat = vis.progressArc.material as THREE.MeshBasicMaterial;
      arcMat.color.copy(this.tempColor);
      arcMat.opacity = 0.08 + Math.abs(f.captureProgress) * 0.14;
      vis.lastOwner = f.owner;
    }
  }

  private buildBaseBuildingMesh(b: BuildingState): BuildingVisual {
    const group = new THREE.Group();
    const isWest = b.faction === 'WEST';
    const factionColor = isWest ? 0x3b8eea : 0xd93e3e;
    const baseWallColor = isWest ? 0x676f52 : 0x4b554e;
    const roofColor = isWest ? 0x4f5543 : 0x373d3a;

    // Grounded contact AO shadow decal beneath every base building pad
    const aoSize = b.radius * 2.55;
    const aoGeo = new THREE.PlaneGeometry(aoSize, aoSize);
    aoGeo.rotateX(-Math.PI / 2);
    const aoDisc = new THREE.Mesh(
      aoGeo,
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      })
    );
    aoDisc.position.y = 0.04;
    group.add(aoDisc);

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x7a766c,
      map: this.wallTex.plasterMap,
      bumpMap: this.wallTex.bumpMap,
      bumpScale: 0.18,
      roughness: 0.94,
    });
    const wallMat = new THREE.MeshStandardMaterial({
      color: baseWallColor,
      map: this.metalTex.map,
      bumpMap: this.metalTex.bumpMap,
      bumpScale: 0.18,
      roughness: 0.72,
      metalness: 0.28,
      envMap: this.envMap,
      envMapIntensity: 0.85,
    });
    wallMat.userData.usesEnvMap = true;
    const roofMat = new THREE.MeshStandardMaterial({
      color: roofColor,
      map: this.metalTex.map,
      bumpMap: this.metalTex.bumpMap,
      bumpScale: 0.22,
      roughness: 0.68,
      metalness: 0.34,
      envMap: this.envMap,
      envMapIntensity: 0.85,
    });
    roofMat.userData.usesEnvMap = true;
    const tentOliveMat = new THREE.MeshStandardMaterial({
      color: isWest ? 0x6f7754 : 0x4c584a,
      map: this.tentTex.map,
      bumpMap: this.tentTex.bumpMap,
      bumpScale: 0.22,
      roughness: 0.92,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const tentMedicMat = new THREE.MeshStandardMaterial({
      color: 0xc4beb0,
      map: this.tentTex.map,
      bumpMap: this.tentTex.bumpMap,
      bumpScale: 0.22,
      roughness: 0.93,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const sandbagSkirtMat = new THREE.MeshStandardMaterial({
      color: 0x9b8f74,
      map: this.woodSandTex.sandbagMap,
      bumpMap: this.woodSandTex.sandbagMap,
      bumpScale: 0.2,
      roughness: 0.96,
    });
    const woodPoleMat = new THREE.MeshStandardMaterial({
      color: 0x5c4c3a,
      map: this.woodSandTex.woodMap,
      roughness: 0.92,
    });
    const facMat = new THREE.MeshStandardMaterial({ color: factionColor, roughness: 0.62, metalness: 0.12 });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x24282b,
      roughness: 0.62,
      metalness: 0.45,
      envMap: this.envMap,
      envMapIntensity: 0.85,
    });
    darkMat.userData.usesEnvMap = true;

    // Textured concrete foundation pad
    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(b.radius * 0.92, b.radius * 0.98, 0.36, 8),
      concreteMat
    );
    pad.position.y = 0.18;
    pad.receiveShadow = true;
    pad.castShadow = true;
    group.add(pad);

    let turret: THREE.Object3D | undefined;
    let dish: THREE.Object3D | undefined;
    let beacon: THREE.Mesh | undefined;

    const bodyScale = b.complete ? 1.0 : Math.max(0.22, b.progress);
    const bodyGroup = new THREE.Group();
    bodyGroup.scale.set(1, bodyScale, 1);

    if (b.kind === 'HQ') {
      const main = new THREE.Mesh(new THREE.BoxGeometry(8.2, 3.6, 7.2), wallMat);
      main.position.y = 2.0;
      main.castShadow = true;
      main.receiveShadow = true;
      bodyGroup.add(main);

      // Low sandbag bunker corners around HQ perimeter
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const sb = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.72, 0.65), sandbagSkirtMat);
          sb.position.set(sx * 3.1, 0.72, sz * 3.9);
          sb.castShadow = true;
          sb.receiveShadow = true;
          bodyGroup.add(sb);
        }
      }

      const upper = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.8, 4.8), roofMat);
      upper.position.set(-0.6, 4.7, -0.5);
      upper.castShadow = true;
      upper.receiveShadow = true;
      bodyGroup.add(upper);

      // Subtle dark armor band + faction stripe
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(8.35, 0.34, 7.35), facMat);
      stripe.position.y = 3.25;
      bodyGroup.add(stripe);

      // Rotating C-RAM Phalanx turret on HQ roof
      const cram = new THREE.Group();
      cram.position.set(2.2, 4.1, 1.8);
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.8, 0.8, 8), darkMat);
      cram.add(ped);
      const domeMat = new THREE.MeshStandardMaterial({
        color: 0xbac0bc,
        map: this.metalTex.map,
        roughness: 0.42,
        metalness: 0.38,
        envMap: this.envMap,
        envMapIntensity: 0.85,
      });
      domeMat.userData.usesEnvMap = true;
      const dome = new THREE.Mesh(
        new THREE.CylinderGeometry(0.48, 0.58, 1.65, 8),
        domeMat
      );
      dome.position.y = 1.1;
      dome.castShadow = true;
      cram.add(dome);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 1.9, 6), darkMat);
      barrel.rotation.x = Math.PI / 2 - 0.35;
      barrel.position.set(0, 0.85, 1.0);
      cram.add(barrel);
      bodyGroup.add(cram);
      turret = cram;
    } else if (b.kind === 'FOB') {
      const container = new THREE.Mesh(new THREE.BoxGeometry(6.4, 2.8, 4.2), wallMat);
      container.position.set(0, 1.6, 0);
      container.castShadow = true;
      container.receiveShadow = true;
      bodyGroup.add(container);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.35, 4.6), roofMat);
      roof.position.y = 3.1;
      roof.castShadow = true;
      bodyGroup.add(roof);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(6.55, 0.3, 4.35), facMat);
      stripe.position.y = 2.6;
      bodyGroup.add(stripe);
      const sbFront = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.72, 0.65), sandbagSkirtMat);
      sbFront.position.set(0, 0.7, -2.55);
      sbFront.castShadow = true;
      sbFront.receiveShadow = true;
      bodyGroup.add(sbFront);
      const crateMat = new THREE.MeshStandardMaterial({ color: 0x8f7748, map: this.woodSandTex.woodMap, roughness: 0.88 });
      for (const ox of [-1.6, -0.4, 0.8]) {
        const crate = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.75, 0.95), crateMat);
        crate.position.set(ox, 0.65, 3.0);
        crate.castShadow = true;
        bodyGroup.add(crate);
      }
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 6.2, 6), darkMat);
      mast.position.set(-2.6, 3.4, -1.6);
      mast.castShadow = true;
      bodyGroup.add(mast);
    } else if (b.kind === 'BARRACKS') {
      // Twin ribbed military olive field ridge tents with gable frames, ridge poles & sandbag skirt
      const tentLen = 6.2;
      const tentHalfW = 1.65;
      const wallH = 1.15;
      const peakH = 2.75;
      for (const oz of [-1.95, 1.95]) {
        const baseWall = new THREE.Mesh(new THREE.BoxGeometry(tentLen, wallH, tentHalfW * 2), tentOliveMat);
        baseWall.position.set(0, 0.34 + wallH * 0.5, oz);
        baseWall.castShadow = true;
        baseWall.receiveShadow = true;
        bodyGroup.add(baseWall);

        const slopeW = Math.hypot(tentHalfW + 0.18, peakH - wallH);
        const slopeAng = Math.atan2(peakH - wallH, tentHalfW + 0.18);
        for (const side of [-1, 1]) {
          const panel = new THREE.Mesh(new THREE.BoxGeometry(tentLen + 0.2, 0.12, slopeW), tentOliveMat);
          panel.position.set(0, 0.34 + wallH + (peakH - wallH) * 0.5, oz + side * (tentHalfW + 0.18) * 0.5);
          panel.rotation.x = side * slopeAng;
          panel.castShadow = true;
          panel.receiveShadow = true;
          bodyGroup.add(panel);
        }
        // Timber ridge beam + dark gable entrance flaps
        const ridge = new THREE.Mesh(new THREE.BoxGeometry(tentLen + 0.4, 0.14, 0.16), woodPoleMat);
        ridge.position.set(0, 0.34 + peakH + 0.06, oz);
        bodyGroup.add(ridge);

        const flap = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.5), darkMat);
        flap.position.set(tentLen * 0.5 + 0.04, 1.08, oz);
        flap.rotation.y = Math.PI / 2;
        bodyGroup.add(flap);

        const gShape = new THREE.Shape();
        gShape.moveTo(-tentHalfW, 0);
        gShape.lineTo(tentHalfW, 0);
        gShape.lineTo(0, peakH - wallH);
        gShape.closePath();
        const gGeo = new THREE.ShapeGeometry(gShape);
        for (const end of [-1, 1]) {
          const gMesh = new THREE.Mesh(gGeo, tentOliveMat);
          gMesh.position.set(end * tentLen * 0.5, 0.34 + wallH, oz);
          gMesh.rotation.y = end > 0 ? Math.PI / 2 : -Math.PI / 2;
          gMesh.castShadow = true;
          bodyGroup.add(gMesh);
        }
      }
      // Low sandbag perimeter skirt between & beside barracks tents
      for (const sx of [-1, 1]) {
        const skirt = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.52, 0.56), sandbagSkirtMat);
        skirt.position.set(0, 0.62, sx * 3.85);
        skirt.castShadow = true;
        skirt.receiveShadow = true;
        bodyGroup.add(skirt);
      }
      const bar = new THREE.Mesh(new THREE.BoxGeometry(6.3, 0.24, 0.55), facMat);
      bar.position.set(0, 2.7, 0);
      bodyGroup.add(bar);
    } else if (b.kind === 'FACTORY') {
      const hangar = new THREE.Mesh(new THREE.BoxGeometry(9.2, 4.2, 7.6), roofMat);
      hangar.position.y = 2.3;
      hangar.castShadow = true;
      hangar.receiveShadow = true;
      bodyGroup.add(hangar);
      // Corrugated steel sliding bay door with structural framing
      const doorMat = new THREE.MeshStandardMaterial({
        color: 0x2a2e30,
        map: this.metalTex.map,
        bumpMap: this.metalTex.bumpMap,
        bumpScale: 0.22,
        roughness: 0.6,
        metalness: 0.48,
        envMap: this.envMap,
        envMapIntensity: 0.85,
      });
      doorMat.userData.usesEnvMap = true;
      const door = new THREE.Mesh(new THREE.BoxGeometry(5.2, 3.1, 0.36), doorMat);
      door.position.set(0, 1.8, 3.74);
      bodyGroup.add(door);
      const hazard = new THREE.Mesh(
        new THREE.BoxGeometry(5.8, 0.34, 0.44),
        new THREE.MeshStandardMaterial({ color: 0xc29528, roughness: 0.68 })
      );
      hazard.position.set(0, 3.55, 3.76);
      bodyGroup.add(hazard);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.3, 0.34, 0.44), facMat);
      stripe.position.set(0, 3.9, -3.72);
      bodyGroup.add(stripe);
      for (const side of [-1, 1]) {
        const sb = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.68, 4.8), sandbagSkirtMat);
        sb.position.set(side * 4.95, 0.7, 0);
        sb.castShadow = true;
        sb.receiveShadow = true;
        bodyGroup.add(sb);
      }
    } else if (b.kind === 'RESEARCH') {
      const labMat = new THREE.MeshStandardMaterial({
        color: 0x4b555e,
        map: this.metalTex.map,
        bumpMap: this.metalTex.bumpMap,
        bumpScale: 0.16,
        roughness: 0.64,
        metalness: 0.35,
        envMap: this.envMap,
        envMapIntensity: 0.85,
      });
      labMat.userData.usesEnvMap = true;
      const lab = new THREE.Mesh(new THREE.BoxGeometry(6.2, 3.0, 5.2), labMat);
      lab.position.y = 1.7;
      lab.castShadow = true;
      lab.receiveShadow = true;
      bodyGroup.add(lab);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(6.35, 0.28, 5.35), facMat);
      stripe.position.y = 2.9;
      bodyGroup.add(stripe);
      const dishPivot = new THREE.Group();
      dishPivot.position.set(0, 3.4, 0);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 1.6, 6), darkMat);
      stem.position.y = 0.8;
      dishPivot.add(stem);
      const dishMat = new THREE.MeshStandardMaterial({
        color: 0xbac2c8,
        map: this.metalTex.map,
        roughness: 0.38,
        metalness: 0.42,
        envMap: this.envMap,
        envMapIntensity: 0.85,
      });
      dishMat.userData.usesEnvMap = true;
      const dishMesh = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 0.35, 0.75, 12), dishMat);
      dishMesh.position.set(0, 2.0, 0.35);
      dishMesh.rotation.x = Math.PI * 0.32;
      dishMesh.castShadow = true;
      dishPivot.add(dishMesh);
      bodyGroup.add(dishPivot);
      dish = dishPivot;
    } else {
      // LAZARETT: weathered khaki-cream pitched military ridge tent with sandbag skirt & Red Cross panels
      const tw = 5.8;
      const td = 4.6;
      const wallH = 1.5;
      const peakH = 3.15;

      const tentBase = new THREE.Mesh(new THREE.BoxGeometry(tw, wallH, td), tentMedicMat);
      tentBase.position.y = 0.34 + wallH * 0.5;
      tentBase.castShadow = true;
      tentBase.receiveShadow = true;
      bodyGroup.add(tentBase);

      const halfD = td * 0.5 + 0.22;
      const rise = peakH - wallH;
      const slopeLen = Math.hypot(halfD, rise);
      const slopeAng = Math.atan2(rise, halfD);
      for (const side of [-1, 1]) {
        const roofPlane = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.32, 0.14, slopeLen), tentMedicMat);
        roofPlane.position.set(0, 0.34 + wallH + rise * 0.5, side * halfD * 0.5);
        roofPlane.rotation.x = side * slopeAng;
        roofPlane.castShadow = true;
        roofPlane.receiveShadow = true;
        bodyGroup.add(roofPlane);
      }
      // Gable triangles
      const gShape = new THREE.Shape();
      gShape.moveTo(-td * 0.5, 0);
      gShape.lineTo(td * 0.5, 0);
      gShape.lineTo(0, rise);
      gShape.closePath();
      const gGeo = new THREE.ShapeGeometry(gShape);
      for (const end of [-1, 1]) {
        const gMesh = new THREE.Mesh(gGeo, tentMedicMat);
        gMesh.position.set(end * tw * 0.5, 0.34 + wallH, 0);
        gMesh.rotation.y = end > 0 ? Math.PI / 2 : -Math.PI / 2;
        gMesh.castShadow = true;
        bodyGroup.add(gMesh);
      }
      // Wooden ridge beam
      const ridgeBeam = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.5, 0.16, 0.18), woodPoleMat);
      ridgeBeam.position.y = 0.34 + peakH + 0.08;
      bodyGroup.add(ridgeBeam);

      // Dark olive entrance flap
      const entryFlap = new THREE.Mesh(new THREE.PlaneGeometry(1.45, 1.4), tentOliveMat);
      entryFlap.position.set(0, 0.34 + 0.7, td * 0.5 + 0.04);
      bodyGroup.add(entryFlap);

      // Low sandbag base skirt around perimeter
      for (const sz of [-1, 1]) {
        const skirt = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.65, 0.52, 0.55), sandbagSkirtMat);
        skirt.position.set(0, 0.58, sz * (td * 0.5 + 0.28));
        skirt.castShadow = true;
        skirt.receiveShadow = true;
        bodyGroup.add(skirt);
      }

      // Weathered Red Cross panels on pitched roof & entrance gable
      const roofCrossMat = new THREE.MeshStandardMaterial({
        map: this.crossTex,
        color: 0xd8d3c8,
        roughness: 0.9,
      });
      const frontRoofCross = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), roofCrossMat);
      frontRoofCross.position.set(0, 0.34 + wallH + rise * 0.52 + 0.09, halfD * 0.48);
      frontRoofCross.rotation.x = -Math.PI / 2 + slopeAng;
      bodyGroup.add(frontRoofCross);

      const backRoofCross = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), roofCrossMat);
      backRoofCross.position.set(0, 0.34 + wallH + rise * 0.52 + 0.09, -halfD * 0.48);
      backRoofCross.rotation.x = -Math.PI / 2 - slopeAng;
      bodyGroup.add(backRoofCross);

      const sideCross = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), roofCrossMat);
      sideCross.position.set(tw * 0.5 + 0.05, 0.34 + 1.05, 0);
      sideCross.rotation.y = Math.PI / 2;
      bodyGroup.add(sideCross);
    }

    group.add(bodyGroup);

    // Cut-off / supply warning beacon
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff9b28 });
    beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 6), beaconMat);
    beacon.position.set(b.radius * 0.55, 5.2, b.radius * 0.55);
    beacon.visible = false;
    group.add(beacon);

    // Compact world HP bar
    const hpBg = new THREE.Mesh(
      new THREE.PlaneGeometry(5.4, 0.55),
      new THREE.MeshBasicMaterial({ color: 0x101315, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
    );
    hpBg.position.set(0, 6.2, 0);
    hpBg.rotation.x = -Math.PI / 4;
    hpBg.visible = false;
    const hpFill = new THREE.Mesh(
      new THREE.PlaneGeometry(5.1, 0.34),
      new THREE.MeshBasicMaterial({ color: factionColor, side: THREE.DoubleSide })
    );
    hpFill.position.z = 0.02;
    hpBg.add(hpFill);
    group.add(hpBg);

    return {
      group,
      kind: b.kind,
      faction: b.faction,
      complete: b.complete,
      progressBucket: Math.floor(b.progress * 10),
      connected: b.connectedToDepot,
      turret,
      dish,
      beacon,
      hpFill,
    };
  }

  private drawBuildingSign(vis: BuildingVisual, b: BuildingState): void {
    const ctx = vis.signCtx;
    const canvas = vis.signCanvas;
    const tex = vis.signTex;
    if (!ctx || !canvas || !tex) return;

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    const isWest = b.faction === 'WEST';
    const accent = !b.complete ? '#f2c94c' : !b.connectedToDepot && b.kind !== 'HQ' ? '#ff9b28' : isWest ? '#3d9eff' : '#ef4a4a';
    const bg = isWest ? 'rgba(12, 24, 42, 0.86)' : 'rgba(42, 16, 16, 0.86)';

    const x = 8;
    const y = 10;
    const w = cw - 16;
    const h = ch - 20;
    roundRectPath(ctx, x, y, w, h, 14);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = accent;
    ctx.stroke();

    // Crisp left accent bar inside pill
    ctx.save();
    ctx.clip();
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 12, h);
    ctx.restore();

    const baseLabel = getBuildingSignLabel(b.kind);
    const label = !b.complete ? `${baseLabel} ${Math.round(b.progress * 100)}%` : baseLabel;

    ctx.fillStyle = b.kind === 'HQ' ? '#ffd866' : '#f0efe6';
    ctx.font = '800 32px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cw * 0.5 + 6, y + h * 0.5);

    tex.needsUpdate = true;
  }

  private updateBuildings(buildings: BuildingState[], playerFaction: BuildingState['faction'], fpvActive: boolean): void {
    const aliveIds = new Set<number>();
    for (const b of buildings) {
      if (!b.alive) continue;
      aliveIds.add(b.id);
      let vis = this.buildingVisuals.get(b.id);
      const bucket = Math.floor(b.progress * 10);
      if (
        !vis ||
        vis.kind !== b.kind ||
        vis.faction !== b.faction ||
        vis.complete !== b.complete ||
        (!b.complete && vis.progressBucket !== bucket)
      ) {
        if (vis) {
          this.buildingsGroup.remove(vis.group);
          if (vis.signTex) vis.signTex.dispose();
          if (vis.signSprite) (vis.signSprite.material as THREE.SpriteMaterial).dispose();
        }
        vis = this.buildBaseBuildingMesh(b);
        if (b.faction === playerFaction) {
          const signCanvas = document.createElement('canvas');
          signCanvas.width = 320;
          signCanvas.height = 84;
          const signCtx = signCanvas.getContext('2d')!;
          const signTex = new THREE.CanvasTexture(signCanvas);
          signTex.colorSpace = THREE.SRGBColorSpace;
          const signSprite = new THREE.Sprite(
            new THREE.SpriteMaterial({ map: signTex, transparent: true, depthTest: false })
          );
          signSprite.position.set(0, b.kind === 'HQ' ? 7.9 : b.kind === 'FACTORY' ? 6.8 : 5.9, 0);
          signSprite.scale.set(8.2, 2.15, 1);
          signSprite.renderOrder = 10;
          vis.group.add(signSprite);
          vis.signSprite = signSprite;
          vis.signCanvas = signCanvas;
          vis.signCtx = signCtx;
          vis.signTex = signTex;
          vis.signSig = '';
        }
        this.buildingVisuals.set(b.id, vis);
        this.buildingsGroup.add(vis.group);
      }

      vis.group.position.set(b.x, b.y, b.z);
      if (vis.signSprite) {
        vis.signSprite.visible = !fpvActive;
        const sSig = `${b.complete ? 1 : 0}|${Math.floor(b.progress * 10)}|${b.connectedToDepot ? 1 : 0}`;
        if (vis.signSig !== sSig) {
          vis.signSig = sSig;
          this.drawBuildingSign(vis, b);
        }
      }
      if (vis.turret) {
        vis.turret.rotation.y = this.animTime * 0.55 + b.id;
      }
      if (vis.dish) {
        vis.dish.rotation.y = this.animTime * 0.9 + b.id * 1.4;
      }
      if (vis.beacon) {
        const showWarn = b.complete && !b.connectedToDepot && b.kind !== 'HQ';
        vis.beacon.visible = showWarn && Math.sin(this.animTime * 6.0) > 0;
      }
      if (vis.hpFill && vis.hpFill.parent) {
        const ratio = Math.max(0, Math.min(1, b.hp / Math.max(1, b.maxHp)));
        vis.hpFill.parent.visible = ratio < 0.99 || !b.complete;
        vis.hpFill.scale.x = Math.max(0.01, b.complete ? ratio : b.progress);
      }
    }

    for (const [id, vis] of this.buildingVisuals) {
      if (!aliveIds.has(id)) {
        this.buildingsGroup.remove(vis.group);
        if (vis.signTex) vis.signTex.dispose();
        if (vis.signSprite) (vis.signSprite.material as THREE.SpriteMaterial).dispose();
        this.buildingVisuals.delete(id);
      }
    }
  }

  private updateFortifications(forts: FortificationState[]): void {
    const aliveIds = new Set<number>();
    let wireN = 0;

    for (const f of forts) {
      if (!f.alive) continue;
      if (f.kind === 'BARBED_WIRE') {
        // Instanced barbed wire coils & X-posts
        const count = 4;
        for (let i = 0; i < count && wireN < MAX_WIRE_COILS; i++) {
          const offset = (i - (count - 1) * 0.5) * 1.3;
          const wx = f.x + Math.cos(f.rotation) * offset;
          const wz = f.z - Math.sin(f.rotation) * offset;
          const wy = this.getHeightAt(wx, wz);

          this.dummy.position.set(wx, wy + 0.44, wz);
          this.dummy.rotation.set(0, f.rotation, 0);
          this.dummy.scale.set(1, f.complete ? 1 : Math.max(0.3, f.progress), 1);
          this.dummy.updateMatrix();
          this.wireCoilInst.setMatrixAt(wireN, this.dummy.matrix);

          this.dummy.position.set(wx, wy + 0.5, wz);
          this.dummy.rotation.set(0.3, f.rotation, 0.35);
          this.dummy.scale.set(1, f.complete ? 1 : 0.4, 1);
          this.dummy.updateMatrix();
          this.wirePostInst.setMatrixAt(wireN, this.dummy.matrix);
          wireN++;
        }
        continue;
      }

      aliveIds.add(f.id);
      let vis = this.fortVisuals.get(f.id);
      const hasCharges = f.charges > 0;
      if (!vis || vis.complete !== f.complete || vis.hasCharges !== hasCharges) {
        if (vis) this.fortsGroup.remove(vis.group);
        const group = new THREE.Group();
        const scaleY = f.complete ? 1 : Math.max(0.35, f.progress);
        const facColor = f.faction === 'WEST' ? 0x3b8eea : 0xd93e3e;

        if (f.kind === 'MG_NEST') {
          const berm = new THREE.Mesh(
            new THREE.CylinderGeometry(1.9, 2.2, 1.0 * scaleY, 10, 1, true),
            new THREE.MeshStandardMaterial({
              color: 0xcabca0,
              map: this.woodSandTex.sandbagMap,
              bumpMap: this.woodSandTex.sandbagMap,
              bumpScale: 0.16,
              side: THREE.DoubleSide,
              roughness: 0.96,
            })
          );
          berm.position.y = 0.5 * scaleY;
          berm.castShadow = true;
          group.add(berm);
          const gun = new THREE.Mesh(
            new THREE.BoxGeometry(0.28, 0.25, 1.8),
            new THREE.MeshStandardMaterial({ color: 0x262a2e, metalness: 0.65, roughness: 0.42 })
          );
          gun.position.set(0, 1.05 * scaleY, 0.8);
          group.add(gun);
          const tag = new THREE.Mesh(
            new THREE.BoxGeometry(0.7, 0.16, 0.2),
            new THREE.MeshBasicMaterial({ color: facColor })
          );
          tag.position.set(0, 1.02 * scaleY, -1.7);
          group.add(tag);
        } else if (f.kind === 'BUNKER') {
          const concMat = new THREE.MeshStandardMaterial({
            color: 0x807d75,
            map: this.wallTex.plasterMap,
            bumpMap: this.wallTex.bumpMap,
            bumpScale: 0.2,
            roughness: 0.95,
          });
          const walls = new THREE.Mesh(new THREE.BoxGeometry(4.6, 2.0 * scaleY, 4.2), concMat);
          walls.position.y = 1.0 * scaleY;
          walls.castShadow = true;
          walls.receiveShadow = true;
          group.add(walls);
          const slit = new THREE.Mesh(
            new THREE.BoxGeometry(2.6, 0.42, 0.35),
            new THREE.MeshBasicMaterial({ color: 0x111315 })
          );
          slit.position.set(0, 1.35 * scaleY, 2.05);
          group.add(slit);
          const cap = new THREE.Mesh(new THREE.BoxGeometry(5.1, 0.5, 4.7), concMat);
          cap.position.y = 2.15 * scaleY;
          cap.castShadow = true;
          group.add(cap);
          const stripe = new THREE.Mesh(new THREE.BoxGeometry(4.75, 0.25, 4.35), new THREE.MeshBasicMaterial({ color: facColor }));
          stripe.position.y = 1.9 * scaleY;
          group.add(stripe);
        } else if (f.kind === 'ANTI_FPV_NET') {
          const poleMat = new THREE.MeshStandardMaterial({ color: 0x4b4236, roughness: 0.88 });
          const r = f.radius * 0.72;
          for (const [px, pz] of [
            [-r, -r],
            [r, -r],
            [-r, r],
            [r, r],
          ]) {
            const p = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 3.6 * scaleY, 6), poleMat);
            p.position.set(px, 1.8 * scaleY, pz);
            group.add(p);
          }
          if (hasCharges) {
            const canopy = new THREE.Mesh(
              new THREE.PlaneGeometry(f.radius * 1.55, f.radius * 1.55),
              new THREE.MeshStandardMaterial({
                map: this.netTex,
                color: 0x6f814b,
                transparent: true,
                opacity: 0.62,
                side: THREE.DoubleSide,
                depthWrite: false,
              })
            );
            canopy.rotation.x = -Math.PI / 2;
            canopy.position.y = 3.55 * scaleY;
            group.add(canopy);
          }
        }

        vis = { group, kind: f.kind, complete: f.complete, alive: true, hasCharges };
        this.fortVisuals.set(f.id, vis);
        this.fortsGroup.add(vis.group);
      }

      vis.group.position.set(f.x, f.y, f.z);
      vis.group.rotation.y = f.rotation;
    }

    this.wireCoilInst.count = wireN;
    this.wireCoilInst.instanceMatrix.needsUpdate = true;
    this.wirePostInst.count = wireN;
    this.wirePostInst.instanceMatrix.needsUpdate = true;

    for (const [id, vis] of this.fortVisuals) {
      if (!aliveIds.has(id)) {
        this.fortsGroup.remove(vis.group);
        this.fortVisuals.delete(id);
      }
    }
  }

  private updateWrecks(wrecks: WreckState[]): void {
    const aliveIds = new Set<number>();
    for (const w of wrecks) {
      aliveIds.add(w.id);
      let vis = this.wreckVisuals.get(w.id);
      if (!vis) {
        const group = new THREE.Group();
        const scorchMat = new THREE.MeshStandardMaterial({
          color: 0x262320,
          roughness: 0.96,
          metalness: 0.2,
          flatShading: true,
        });
        const rustMat = new THREE.MeshStandardMaterial({
          color: 0x453022,
          roughness: 0.92,
          flatShading: true,
        });
        const isBig = w.kind === 'LEOPARD_2A7V' || w.kind === 'T90';
        const hull = new THREE.Mesh(
          new THREE.BoxGeometry(isBig ? 3.5 : 2.8, isBig ? 1.25 : 1.15, isBig ? 6.2 : 5.1),
          scorchMat
        );
        hull.position.y = 0.62;
        hull.castShadow = true;
        hull.receiveShadow = true;
        group.add(hull);

        if (w.kind !== 'SUPPLY_LORRY' && w.kind !== 'AMMO_TRUCK') {
          const turret = new THREE.Mesh(
            new THREE.BoxGeometry(isBig ? 2.5 : 1.8, 0.85, isBig ? 2.8 : 2.1),
            rustMat
          );
          turret.position.set(0.55, 1.35, -0.35);
          turret.rotation.set(0.18, 0.72, -0.14);
          group.add(turret);
        }
        vis = { group, x: w.x, y: w.y, z: w.z };
        this.wreckVisuals.set(w.id, vis);
        this.wrecksGroup.add(group);
      }
      vis.group.position.set(w.x, w.y, w.z);
      vis.group.rotation.y = w.facing;
    }

    for (const [id, vis] of this.wreckVisuals) {
      if (!aliveIds.has(id)) {
        this.wrecksGroup.remove(vis.group);
        this.wreckVisuals.delete(id);
      }
    }
  }

  public dispose(): void {
    for (const sc of this.superChunks) {
      sc.geo.dispose();
    }
    this.terrainMat.dispose();
    this.roadMat.dispose();
    this.propContactShadowMat.dispose();
    this.netTex.dispose();
    this.crossTex.dispose();
    while (this.propsGroup.children.length > 0) {
      const child = this.propsGroup.children[this.propsGroup.children.length - 1];
      this.propsGroup.remove(child);
      if (child instanceof THREE.Mesh && child.userData?.ownsGeo) {
        child.geometry.dispose();
      }
    }
    this.propLibrary.dispose();
    for (const vis of this.flagVisuals.values()) {
      vis.signTex.dispose();
      (vis.signSprite.material as THREE.SpriteMaterial).dispose();
    }
    this.flagVisuals.clear();
    for (const vis of this.buildingVisuals.values()) {
      vis.signTex?.dispose();
      if (vis.signSprite) (vis.signSprite.material as THREE.SpriteMaterial).dispose();
    }
    this.buildingVisuals.clear();
    this.roadMesh?.geometry.dispose();
    if (this.telegraphWireLines) {
      this.telegraphWireLines.geometry.dispose();
      (this.telegraphWireLines.material as THREE.Material).dispose();
    }
    const disposedMats = new Set<THREE.Material>();
    for (const inst of [
      this.timberInst,
      this.sandbagInst,
      this.roofInst,
      this.netPoleInst,
      this.netCanopyInst,
      this.wirePostInst,
      this.wireCoilInst,
      this.trunkInst,
      this.stumpInst,
      this.broadleafCanopyInst,
      this.pineCanopyInst,
      this.treeShadowInst,
      this.bushInst,
      this.grassTuftInst,
      this.fencePostInst,
      this.fenceRailInst,
      this.stoneWallInst,
      this.boulderInst,
      this.barrelInst,
      this.crateInst,
      this.bollardInst,
      this.telegraphPoleInst,
      this.telegraphArmInst,
      this.craterInst,
    ]) {
      inst.geometry.dispose();
      const mat = inst.material as THREE.Material;
      if (!disposedMats.has(mat)) {
        disposedMats.add(mat);
        mat.dispose();
      }
    }
  }
}
