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
import type { QualityPreset } from './api';
import { BaseBuildingModelLibrary, ModelLibrary, PropModelLibrary } from './modelLibrary';
import {
  createBarkTextures,
  createBirchBarkTextures,
  createBotanicalFoliageTextures,
  createBuildingWallTextures,
  createCobblestoneTextures,
  createConcretePadTextures,
  createContactShadowTexture,
  createCorrugatedMetalTextures,
  createCraterDecalTexture,
  createFieldTextures,
  createForestTextures,
  createGravelTextures,
  createGroundTextures,
  createRoadTextures,
  createWoodSandbagTextures,
  setTextureMaxAnisotropy,
} from './textures';

// Surface IDs matching heightmap.ts SURFACE_CODE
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

const ROAD_CORE_HALF_W = 3.25;
const ROAD_SKIRT_HALF_W = 4.05;
const ROAD_CROWN_LIFT = 0.028;
const ROAD_EDGE_LIFT = 0.012;
const ROAD_SKIRT_DROP = -0.12;
const PLAZA_CENTER_X = 192;
const PLAZA_CENTER_Z = 192;
const PLAZA_RADIUS = 10.6;

const MAX_TRENCH_PROPS = 4096;
const MAX_SANDBAGS = 4096;
const MAX_NETS = 512;
const MAX_WIRE_COILS = 1024;
const MAX_TREES = 1024;
const MAX_CRATERS = 512;
const MAX_BUSHES = 1400;
const MAX_GRASS_AAA = 20000;
const MAX_GRASS_STANDARD = 8000;
const MAX_GRASS_KOMPAKT = 750;
const MAX_FENCE_POSTS = 640;
const MAX_FENCE_RAILS = 640;
const MAX_STONE_WALLS = 256;
const MAX_BOULDERS = 384;
const MAX_TELEGRAPH_POLES = 96;
const MAX_BARRELS = 160;
const MAX_CRATES = 160;
const MAX_BOLLARDS = 80;
const MAX_CURBS = 640;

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
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  progressArc: THREE.Mesh;
  lastOwner: string | null;
  terrainSig: number;
}

interface BuildingVisual {
  group: THREE.Group;
  kind: BuildingState['kind'];
  faction: BuildingState['faction'];
  complete: boolean;
  progressBucket: number;
  connected: boolean;
  usedGlb: boolean;
  turret?: THREE.Object3D;
  dish?: THREE.Object3D;
  beacon?: THREE.Mesh;
  hpFill?: THREE.Mesh;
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
  kind: WreckState['kind'];
  usedGlb: boolean;
  x: number;
  y: number;
  z: number;
}

function hash2D(x: number, z: number): number {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2D(x: number, z: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < 3; i++) {
    sum += valueNoise2D(x * freq + i * 19.7, z * freq - i * 11.3) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

function createJitteredBlobGeo(radius: number, detail: number, seed: number, scaleY = 1): THREE.DodecahedronGeometry {
  const geo = new THREE.DodecahedronGeometry(radius, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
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

/**
 * Builds a multi-branch skeletal tapered trunk (`12-16` forked limbs + root flare buttresses, ~360-480 tris).
 * Normalized height `0..1` (canopy limbs extend to ~`1.32`).
 */
function buildSkeletalTrunkGeo(style: 'broadleaf' | 'birch' | 'spruce'): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const pushBranch = (
    rBot: number,
    rTop: number,
    len: number,
    radialSegs: number,
    ox: number,
    oy: number,
    oz: number,
    rotX: number,
    rotY: number,
    rotZ: number
  ) => {
    const c = new THREE.CylinderGeometry(rTop, rBot, len, radialSegs, 1, true);
    c.translate(0, len * 0.5, 0);
    c.rotateX(rotX);
    c.rotateZ(rotZ);
    c.rotateY(rotY);
    c.translate(ox, oy, oz);
    parts.push(c);
  };

  if (style === 'spruce') {
    // Tall straight spire trunk + 4 flared surface roots + 12 tiered bough ribs
    pushBranch(0.32, 0.2, 0.42, 7, 0, 0, 0, 0, 0, 0.02);
    pushBranch(0.2, 0.11, 0.52, 6, 0.01, 0.4, 0, 0.02, 0, -0.02);
    pushBranch(0.11, 0.03, 0.48, 5, 0, 0.9, 0.01, -0.01, 0, 0.01);

    for (let r = 0; r < 4; r++) {
      const ang = (r / 4) * Math.PI * 2 + 0.35;
      pushBranch(0.14, 0.04, 0.36, 4, 0, 0.18, 0, 0, ang, 1.15);
    }
    // 12 radial skeletal spruce bough branches across 3 whorls
    for (let w = 0; w < 3; w++) {
      const wy = 0.45 + w * 0.28;
      const bLen = 0.55 - w * 0.12;
      for (let k = 0; k < 4; k++) {
        const ang = (k / 4) * Math.PI * 2 + w * 0.78;
        pushBranch(0.055 - w * 0.01, 0.018, bLen, 4, 0, wy, 0, 0, ang, 1.28);
      }
    }
    return mergeNormalizedGeos(parts);
  }

  const slender = style === 'birch';
  const rScale = slender ? 0.74 : 1.0;

  // Flared root buttresses gripping ground
  for (let r = 0; r < 4; r++) {
    const ang = (r / 4) * Math.PI * 2 + (slender ? 0.2 : 0.55);
    pushBranch(0.18 * rScale, 0.05 * rScale, 0.34, 4, 0, 0.18, 0, 0, ang, 1.18);
  }

  // Lower & upper curved primary stem
  pushBranch(0.36 * rScale, 0.22 * rScale, 0.48, 8, 0, 0, 0, 0.02, 0, 0.04);
  pushBranch(0.22 * rScale, 0.14 * rScale, 0.44, 7, 0.02, 0.46, 0.01, -0.03, 0, -0.04);

  // 5 primary boughs + 10 secondary forked limbs (15 skeletal branches total!)
  const primaryCount = 5;
  for (let i = 0; i < primaryCount; i++) {
    const ang = (i / primaryCount) * Math.PI * 2 + (slender ? 0.65 : 0.28);
    const startY = 0.68 + (i % 3) * 0.09;
    const tilt = slender ? 0.48 + (i % 2) * 0.16 : 0.62 + (i % 2) * 0.18;
    const bLen = slender ? 0.62 + (i % 2) * 0.14 : 0.58 + (i % 2) * 0.16;

    pushBranch(0.11 * rScale, 0.052 * rScale, bLen, 5, 0, startY, 0, 0, ang, tilt);

    // Compute primary branch tip for secondary forked twigs
    const tipR = Math.sin(tilt) * bLen * 0.85;
    const tipY = startY + Math.cos(tilt) * bLen * 0.85;
    const tipX = -Math.sin(tilt) * Math.cos(ang) * bLen * 0.85;
    const tipZ = Math.sin(tilt) * Math.sin(ang) * bLen * 0.85;
    void tipR;

    for (const forkSign of [-1, 1]) {
      const subAng = ang + forkSign * (0.48 + (i % 2) * 0.12);
      const subTilt = tilt + 0.18 * forkSign + 0.12;
      pushBranch(0.046 * rScale, 0.018 * rScale, bLen * 0.62, 4, tipX, tipY, tipZ, 0, subAng, subTilt);
    }
  }

  // Central leader crown limb
  pushBranch(0.11 * rScale, 0.03 * rScale, 0.56, 5, 0, 0.86, 0, 0.08, 0.4, 0.1);

  return mergeNormalizedGeos(parts);
}

/** Creates a curved 2x2 botanical foliage leaf-spray card (8 tris, organic dome arch instead of flat plane). */
function makeCurvedFoliageCard(w: number, h: number, arch = 0.22, uvRotateRad = 0): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(w, h, 2, 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = x / Math.max(0.001, w * 0.5);
    const ny = y / Math.max(0.001, h * 0.5);
    // Gentle convex bow + drooping tip so card catches light organically from all camera angles
    const zCurve = arch * (1 - nx * nx * 0.65 - ny * ny * 0.55);
    pos.setZ(i, zCurve);
  }

  if (Math.abs(uvRotateRad) > 1e-4) {
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const c = Math.cos(uvRotateRad);
    const s = Math.sin(uvRotateRad);
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i) - 0.5;
      const v = uv.getY(i) - 0.5;
      uv.setXY(i, u * c - v * s + 0.5, u * s + v * c + 0.5);
    }
    uv.needsUpdate = true;
  }

  geo.computeVertexNormals();
  return geo;
}

/** Recomputes smooth outward radial spherical normals so foliage clusters shade like lush volumetric crowns with ZERO black backfaces. */
function applySphericalNormals(geo: THREE.BufferGeometry, centerY: number, upBias = 0.28): void {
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

/** Bakes smooth vertical + radial AO gradient into vertex colors so inner crown pockets stay rich and outer tips catch warm sunlight. */
function bakeCrownAo(geo: THREE.BufferGeometry, centerY: number, yMin: number, yMax: number, maxR: number): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  const span = Math.max(0.001, yMax - yMin);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const yt = Math.max(0, Math.min(1, (y - yMin) / span));
    const rt = Math.max(0, Math.min(1, Math.hypot(x, (y - centerY) * 0.85, z) / Math.max(0.1, maxR)));
    const ao = 0.52 + yt * 0.34 + rt * 0.24;
    cols[i * 3] = ao;
    cols[i * 3 + 1] = ao;
    cols[i * 3 + 2] = ao;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}

/**
 * Builds curved 28-34 botanical alpha-card canopies (Oak, Birch, Beech, Norway Spruce)
 * with outward radial normal transfer & baked crown AO — zero clay blobs, zero black cards!
 */
function buildBotanicalCanopyGeo(species: 'oak' | 'birch' | 'beech' | 'spruce'): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const goldenAngle = 2.399963229728653;

  if (species === 'spruce') {
    // 34 tiered drooping spruce boughs arranged in 6 spiral whorls up to pointed conifer spire
    const whorls = [
      { y: -0.45, r: 0.72, count: 8, w: 1.05, h: 1.15, pitch: 0.92 },
      { y: -0.05, r: 0.62, count: 7, w: 0.94, h: 1.05, pitch: 0.85 },
      { y: 0.32, r: 0.48, count: 6, w: 0.82, h: 0.92, pitch: 0.76 },
      { y: 0.68, r: 0.34, count: 5, w: 0.7, h: 0.82, pitch: 0.64 },
      { y: 0.98, r: 0.2, count: 4, w: 0.56, h: 0.68, pitch: 0.48 },
      { y: 1.24, r: 0.08, count: 4, w: 0.42, h: 0.58, pitch: 0.28 },
    ];
    let idx = 0;
    for (const wh of whorls) {
      for (let k = 0; k < wh.count; k++) {
        const h1 = hash2D(idx * 1.9 + 13, wh.y * 7.1);
        const ang = (k / wh.count) * Math.PI * 2 + wh.y * 2.1 + (h1 - 0.5) * 0.28;
        // Rotate UV by -0.68 rad (-39 deg) so diagonal leaf_spruce.png bough sprays straight outward!
        const card = makeCurvedFoliageCard(wh.w, wh.h, 0.16, -0.68);
        card.translate(0, wh.h * 0.34, 0);
        card.rotateX(wh.pitch + (h1 - 0.5) * 0.16);
        card.rotateZ((hash2D(idx * 3.1, 19) - 0.5) * 0.32);
        card.rotateY(ang);
        card.translate(Math.sin(ang) * wh.r * 0.55, wh.y, Math.cos(ang) * wh.r * 0.55);
        parts.push(card);
        idx++;
      }
    }
    const geo = mergeNormalizedGeos(parts);
    applySphericalNormals(geo, 0.35, 0.32);
    bakeCrownAo(geo, 0.35, -0.85, 1.65, 1.35);
    return geo;
  }

  // Deciduous broadleaf species: Oak (wide sturdy dome), Birch (tall airy), Beech (lush full)
  const cardCount = species === 'birch' ? 28 : 32;
  const rx = species === 'birch' ? 0.78 : species === 'oak' ? 1.06 : 0.98;
  const ry = species === 'birch' ? 1.08 : species === 'oak' ? 0.84 : 0.92;
  const baseCardSz = species === 'birch' ? 1.08 : 1.18;

  for (let i = 0; i < cardCount; i++) {
    const t = (i + 0.5) / cardCount; // 0 (bottom) .. 1 (top)
    const phi = Math.acos(1 - 1.72 * t); // distribute across upper & side hemisphere
    const theta = i * goldenAngle;
    const hA = hash2D(i * 2.7 + (species === 'birch' ? 41 : species === 'beech' ? 83 : 17), t * 11.3);
    const hB = hash2D(t * 17.1, i * 4.3 + 9);

    const shellR = 0.48 + hA * 0.54;
    const px = Math.sin(phi) * Math.cos(theta) * rx * shellR;
    const py = Math.cos(phi) * ry * shellR + 0.12;
    const pz = Math.sin(phi) * Math.sin(theta) * rx * shellR;

    const cScale = baseCardSz * (0.76 + hB * 0.44);
    const card = makeCurvedFoliageCard(cScale, cScale * 1.04, 0.24, 0);
    // Orient spray outward from crown core + organic roll variation
    const yaw = Math.atan2(px, pz) + (hA - 0.5) * 0.75;
    const pitch = (0.35 + (1 - t) * 0.65) + (hB - 0.5) * 0.45;
    card.rotateX(pitch);
    card.rotateZ((hA - 0.5) * 1.1);
    card.rotateY(yaw);
    card.translate(px, py, pz);
    parts.push(card);
  }

  // Add 4 interior horizontal umbrella-canopy cards so top-down RTS view never sees empty holes
  for (let c = 0; c < 4; c++) {
    const ang = (c / 4) * Math.PI * 2 + 0.4;
    const topCard = makeCurvedFoliageCard(baseCardSz * 1.18, baseCardSz * 1.18, 0.26, 0);
    topCard.rotateX(-Math.PI * 0.36);
    topCard.rotateY(ang);
    topCard.translate(Math.cos(ang) * 0.26, ry * 0.42 + c * 0.08, Math.sin(ang) * 0.26);
    parts.push(topCard);
  }

  const geo = mergeNormalizedGeos(parts);
  applySphericalNormals(geo, 0.12, 0.32);
  bakeCrownAo(geo, 0.12, -0.75, 1.35, 1.55);
  return geo;
}

/** Multi-card botanical hedgerow shrub (10 curved oak leaf-spray cards, radial normals, seated at y=0). */
function buildBotanicalBushGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2 + hash2D(i * 3.1, 7.2) * 0.35;
    const rad = i < 3 ? 0.12 : 0.32 + hash2D(i * 1.7, 13.4) * 0.18;
    const sz = i < 3 ? 0.92 : 0.78 + hash2D(11.2, i * 2.3) * 0.22;
    const card = makeCurvedFoliageCard(sz, sz * 0.88, 0.18, 0);
    card.translate(0, sz * 0.34, 0);
    card.rotateX(i < 3 ? 0.28 : 0.62 + hash2D(i, 5) * 0.28);
    card.rotateY(ang);
    card.translate(Math.sin(ang) * rad, 0.04, Math.cos(ang) * rad);
    parts.push(card);
  }
  const geo = mergeNormalizedGeos(parts);
  applySphericalNormals(geo, 0.28, 0.35);
  bakeCrownAo(geo, 0.28, 0.0, 0.98, 0.88);
  return geo;
}

/** 3-card crossed meadow grass tuft (6 tris) anchored flush at y=0 with upward normals and root-to-tip AO. */
function buildGrassTuftGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const p = new THREE.PlaneGeometry(0.92, 0.74);
    p.translate(0, 0.37, 0);
    p.rotateY((i / 3) * Math.PI);
    parts.push(p);
  }
  const geo = mergeNormalizedGeos(parts);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    nrm.setXYZ(i, 0, 1, 0);
    const yt = Math.max(0, Math.min(1, pos.getY(i) / 0.74));
    const ao = 0.78 + yt * 0.34;
    cols[i * 3] = ao;
    cols[i * 3 + 1] = ao;
    cols[i * 3 + 2] = ao;
  }
  nrm.needsUpdate = true;
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}

/**
 * Enhances botanical foliage & grass materials with:
 * - Preserved outward/upward `vNormal` on BOTH front and back faces (`DoubleSide` must NOT negate
 *   `(0, 1, 0)` grass normals into `(0, -1, 0)` pitch-black blades or invert radial crown normals!)
 * - GPU wind vertex sway + optional smooth distance fade
 * - View-space backlit subsurface leaf glow
 */
function applyBotanicalFoliageShader(
  mat: THREE.MeshStandardMaterial,
  windUniform: { value: number },
  swayAmp: number,
  cacheKey: string,
  fadeMaxDist = 0
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.uniforms.uSwayAmp = { value: swayAmp };
    shader.uniforms.uFadeMaxDist = { value: fadeMaxDist };

    shader.vertexShader = `
      uniform float uWindTime;
      uniform float uSwayAmp;
      uniform float uFadeMaxDist;
      varying float vCrownTip;
      ${shader.vertexShader}
    `;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vCrownTip = clamp(position.y * 0.75 + 0.35, 0.0, 1.0);
      vec3 instPos = vec3(0.0);
      #ifdef USE_INSTANCING
        instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      #endif
      float windPhase = uWindTime * 1.65 + instPos.x * 0.14 + instPos.z * 0.11;
      float gust = sin(windPhase) * 0.65 + sin(windPhase * 2.17 + 1.3) * 0.35;
      float hMask = clamp(position.y + 0.45, 0.0, 2.0);
      transformed.x += gust * uSwayAmp * hMask;
      transformed.z += cos(windPhase * 0.85) * uSwayAmp * 0.6 * hMask;
      if (uFadeMaxDist > 1.0) {
        vec4 wCenter = modelMatrix * vec4(instPos, 1.0);
        float camDist = length(cameraPosition - wCenter.xyz);
        float distScale = 1.0 - smoothstep(uFadeMaxDist * 0.62, uFadeMaxDist, camDist);
        transformed *= distScale;
      }`
    );

    shader.fragmentShader = `
      varying float vCrownTip;
      ${shader.fragmentShader}
    `;
    // CRITICAL: Keep transferred spherical/upward vNormal unflipped on back faces so grass blades
    // and double-sided canopy cards NEVER flip normals straight into the ground and render black!
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>
      normal = normalize( vNormal );
      nonPerturbedNormal = normal;`
    );
    // Gentle backlit subsurface leaf translucency + subtle warm wrap fill so foliage stays vibrant
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      vec3 sunViewDir = normalize((viewMatrix * vec4(0.755, 0.438, 0.488, 0.0)).xyz);
      float backLight = pow(clamp(dot(normalize(vViewPosition), -sunViewDir), 0.0, 1.0), 2.5);
      reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.34, 0.38, 0.16) * (0.14 + backLight * 0.42) * vCrownTip;`
    );
  };
}

/** 128x128 neutral woven tactical flag cloth texture (multiplied by faction/neutral color). */
function createWovenFlagTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#e8e4da';
    ctx.fillRect(0, 0, w, h);

    // Subtle fabric fold shading & cross-weave grain
    for (let x = 0; x < w; x += 2) {
      const wave = Math.sin((x / w) * Math.PI * 5.0) * 14;
      const g = Math.max(0, Math.min(255, Math.round(224 + wave)));
      ctx.fillStyle = `rgb(${g},${g - 3},${g - 8})`;
      ctx.fillRect(x, 0, 2, h);
    }
    ctx.fillStyle = 'rgba(28, 28, 30, 0.14)';
    for (let y = 0; y < h; y += 3) {
      ctx.fillRect(0, y, w, 1);
    }

    // Crisp military stitched hem & subtle hoist reinforcement sleeve
    ctx.fillStyle = 'rgba(24, 24, 26, 0.28)';
    ctx.fillRect(0, 0, 9, h);
    ctx.strokeStyle = 'rgba(30, 28, 24, 0.34)';
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, w - 4, h - 4);

    // Subtle tactical center chevron / band so neutral gold flag reads crisp
    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.fillRect(10, h * 0.42, w - 14, h * 0.16);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Merges static compound pad/barrier/mast meshes sharing a material to slash base draw calls across all presets. */
function mergeStaticCompoundGroup(root: THREE.Group): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();

  interface Bucket {
    material: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    geos: THREE.BufferGeometry[];
  }
  const buckets = new Map<string, Bucket>();
  const origMeshes: THREE.Mesh[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || Array.isArray(obj.material)) return;
    origMeshes.push(obj);
    const key = `${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material: obj.material, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, geos: [] };
      buckets.set(key, bucket);
    }
    const g = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    }
    relMat.multiplyMatrices(invRoot, obj.matrixWorld);
    g.applyMatrix4(relMat);
    bucket.geos.push(g);
  });

  if (origMeshes.length <= 1) {
    for (const b of buckets.values()) for (const g of b.geos) g.dispose();
    return;
  }

  const mergedOut: Array<{ geo: THREE.BufferGeometry; bucket: Bucket }> = [];
  for (const bucket of buckets.values()) {
    const m = mergeGeometries(bucket.geos, false);
    for (const g of bucket.geos) g.dispose();
    if (!m) {
      for (const r of mergedOut) r.geo.dispose();
      return;
    }
    mergedOut.push({ geo: m, bucket });
  }
  for (const om of origMeshes) om.geometry.dispose();
  root.clear();
  for (const r of mergedOut) {
    const mesh = new THREE.Mesh(r.geo, r.bucket.material);
    mesh.castShadow = r.bucket.castShadow;
    mesh.receiveShadow = r.bucket.receiveShadow;
    root.add(mesh);
  }
}

export class TerrainMeshManager {
  public readonly group = new THREE.Group();
  public readonly terrainMeshes: THREE.Mesh[] = [];

  private readonly superChunks: SuperChunkEntry[] = [];
  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly rawSplatData = new Uint8Array(GRID_SIZE * GRID_SIZE * 4);
  private readonly splatTmp = new Uint8Array(GRID_SIZE * GRID_SIZE * 4);
  private readonly splatData = new Uint8Array(GRID_SIZE * GRID_SIZE * 4);
  private readonly splatTex: THREE.DataTexture;

  // Height & surface caches (GRID_SIZE x GRID_SIZE)
  private readonly fallbackHeights = new Float32Array(GRID_SIZE * GRID_SIZE);
  private readonly fallbackSurface = new Uint8Array(GRID_SIZE * GRID_SIZE);
  private rawHeights: Float32Array | null = null;
  private rawSurface: Uint8Array | null = null;
  private cachedRoadPolylines: Vec2[][] = [];
  private hasInitializedFromSnapshot = false;
  private terrainGeoVersion = 0;
  private lastTrenchSig = '';
  private lastCraterCount = -1;
  private lastRoadCount = -1;
  private lastTreeSig = '';
  private lastDressingSig = '';
  private qualityPreset: QualityPreset = 'AAA';
  private totalGrassPlaced = 0;
  private totalBushesPlaced = 0;
  private readonly flagClothTex = createWovenFlagTexture();

  // Roads, Flag B Plaza & Granite Curbs
  private roadMesh: THREE.Mesh | null = null;
  private plazaMesh: THREE.Mesh | null = null;
  private readonly roadMat: THREE.MeshStandardMaterial;
  private readonly plazaMat: THREE.MeshStandardMaterial;
  private readonly curbInst: THREE.InstancedMesh;

  // Procedural + 1024px Photo-Backed PBR Textures
  private readonly groundTex = createGroundTextures();
  private readonly fieldTex = createFieldTextures();
  private readonly forestTex = createForestTextures();
  private readonly gravelTex = createGravelTextures();
  private readonly cobbleTex = createCobblestoneTextures();
  private readonly concretePadTex = createConcretePadTextures();
  private readonly roadTex = createRoadTextures();
  private readonly wallTex = createBuildingWallTextures();
  private readonly woodSandTex = createWoodSandbagTextures();
  private readonly metalTex = createCorrugatedMetalTextures();
  private readonly barkTex = createBarkTextures();
  private readonly birchBarkTex = createBirchBarkTextures();
  private readonly botanicalTex = createBotanicalFoliageTextures();
  private readonly craterTex = createCraterDecalTexture();
  private readonly contactShadowTex = createContactShadowTexture();

  // Shared GPU wind clock uniform for botanical trees, bushes & 20k grass tufts
  private readonly windTimeUniform = { value: 0 };

  // Instanced trench & fortification props
  private readonly timberInst: THREE.InstancedMesh;
  private readonly sandbagInst: THREE.InstancedMesh;
  private readonly roofInst: THREE.InstancedMesh;
  private readonly netPoleInst: THREE.InstancedMesh;
  private readonly netCanopyInst: THREE.InstancedMesh;
  private readonly wirePostInst: THREE.InstancedMesh;
  private readonly wireCoilInst: THREE.InstancedMesh;
  private readonly netTex: THREE.CanvasTexture;

  // 4-Species Botanical Trees (Skeletal trunks + curved botanical alpha-card crowns)
  private readonly darkTrunkInst: THREE.InstancedMesh;
  private readonly birchTrunkInst: THREE.InstancedMesh;
  private readonly spruceTrunkInst: THREE.InstancedMesh;
  private readonly oakCanopyInst: THREE.InstancedMesh;
  private readonly birchCanopyInst: THREE.InstancedMesh;
  private readonly beechCanopyInst: THREE.InstancedMesh;
  private readonly spruceCanopyInst: THREE.InstancedMesh;
  private readonly foliageMats: THREE.MeshStandardMaterial[] = [];
  private readonly treeShadowInst: THREE.InstancedMesh;
  private readonly stumpInst: THREE.InstancedMesh;

  // Undergrowth bushes, 20k grass tufts & battlefield dressing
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
  private readonly microShadowInsts: THREE.InstancedMesh[] = [];

  // Hero GLB Libraries: Props, Base Buildings & Vehicle Wrecks
  private readonly propLibrary = new PropModelLibrary(true);
  private readonly baseBuildingLibrary = new BaseBuildingModelLibrary(true);
  private readonly wreckModelLibrary = new ModelLibrary(true);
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
  private appliedBaseVersion = -1;
  private appliedWreckVersion = -1;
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
  private readonly rockColor = new THREE.Color(0x5b554b);
  private readonly slateColor = new THREE.Color(0x46423b);
  private readonly borderColor = new THREE.Color(0x444938);
  private readonly ridgeGrassColor = new THREE.Color(0x7c7456);
  private envMap: THREE.Texture | null = null;
  private animTime = 0;

  constructor() {
    this.group.name = 'terrain-root';

    this.splatTex = new THREE.DataTexture(this.splatData, GRID_SIZE, GRID_SIZE, THREE.RGBAFormat);
    this.splatTex.flipY = false;
    this.splatTex.magFilter = THREE.LinearFilter;
    this.splatTex.minFilter = THREE.LinearFilter;
    this.splatTex.wrapS = THREE.ClampToEdgeWrapping;
    this.splatTex.wrapT = THREE.ClampToEdgeWrapping;
    this.splatTex.needsUpdate = true;

    // 4-layer 1024px PBR terrain shader + rainwater puddle specular reflection (10 samplers total -> safe on Mac & SwiftShader)
    this.terrainMat = new THREE.MeshStandardMaterial({
      map: this.groundTex.map,
      normalMap: this.groundTex.normalMap,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughnessMap: this.groundTex.roughnessMap,
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.02,
    });
    this.terrainMat.customProgramCacheKey = () => 'scarpline-terrain-pbr-v5';
    this.terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.uFieldMap = { value: this.fieldTex.map };
      shader.uniforms.uForestMap = { value: this.forestTex.map };
      shader.uniforms.uGravelMap = { value: this.gravelTex.map };
      shader.uniforms.uSplatMap = { value: this.splatTex };
      shader.uniforms.uMapSize = { value: MAP_SIZE };

      shader.vertexShader = `
        varying float vWorldNormalY;
        varying vec2 vTerrainWorldXZ;
        ${shader.vertexShader}
      `;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vWorldNormalY = objectNormal.y;
        vTerrainWorldXZ = position.xz;`
      );

      shader.fragmentShader = `
        uniform sampler2D uFieldMap;
        uniform sampler2D uForestMap;
        uniform sampler2D uGravelMap;
        uniform sampler2D uSplatMap;
        uniform float uMapSize;
        varying float vWorldNormalY;
        varying vec2 vTerrainWorldXZ;
        float gPuddleMask;
        float terrainOrgNoise(vec2 p) {
          float n1 = sin(p.x * 0.13 + cos(p.y * 0.11) * 1.6) * cos(p.y * 0.12 - sin(p.x * 0.09) * 1.4);
          float n2 = sin(p.x * 0.31 - p.y * 0.27 + 1.7) * cos(p.y * 0.29 + p.x * 0.23 - 0.9);
          return n1 * 0.65 + n2 * 0.35;
        }
        ${shader.fragmentShader}
      `;

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          // Subtle world-space organic fBM warp so splat borders never read as straight grid lines
          float warpA = terrainOrgNoise(vTerrainWorldXZ);
          float warpB = terrainOrgNoise(vTerrainWorldXZ * 1.37 + vec2(37.4, -21.9));
          vec2 splatUv = clamp(
            (vTerrainWorldXZ + vec2(warpA, warpB) * 3.2) / uMapSize,
            vec2(0.002),
            vec2(0.998)
          );
          vec4 splat = texture2D(uSplatMap, splatUv);

          // Crisp 1024px micro tile + rotated macro breakup (eliminates tiling repeats)
          vec2 tMicroUv = vMapUv;
          vec2 tMacroUv = mat2(0.8, -0.6, 0.6, 0.8) * vMapUv * 0.41 + vec2(0.27, 0.61);
          vec3 colMeadow = mix(texture2D(map, tMicroUv).rgb, texture2D(map, tMacroUv).rgb, 0.34);
          vec3 colField = texture2D(uFieldMap, tMicroUv * 0.92).rgb * 1.18;
          vec3 colForest = texture2D(uForestMap, tMicroUv * 0.95).rgb * 1.14;
          vec3 colGravel = texture2D(uGravelMap, tMicroUv * 1.25).rgb * 1.08;

          // Height- and organic-noise modulated feathered transitions across all 4 ground layers
          float edgeGrain = warpB * 0.11;
          float hField = (colField.r - colMeadow.g) * 0.24;
          float hForest = (colForest.g - colMeadow.g) * 0.22;
          float hGravel = (colGravel.r - 0.5) * 0.22;

          float wField = smoothstep(0.10, 0.78, splat.r + edgeGrain + hField);
          float wForest = smoothstep(0.10, 0.76, splat.g - edgeGrain * 0.8 + hForest);
          float slopeMask = smoothstep(0.93, 0.64, vWorldNormalY);
          float wGravel = clamp(smoothstep(0.14, 0.76, splat.b + hGravel) + slopeMask * 0.68, 0.0, 0.92);

          vec3 groundRgb = mix(colMeadow, colField, wField * 0.84);
          groundRgb = mix(groundRgb, colForest, wForest * 0.78);
          groundRgb = mix(groundRgb, colGravel, wGravel * 0.80);

          // Standing rainwater puddles inside trench bottoms, craters, mud basins & wet hollows
          float pNoise = sin(vTerrainWorldXZ.x * 0.47 + cos(vTerrainWorldXZ.y * 0.39) * 1.7) * 0.5 + 0.5;
          float pNoise2 = cos(vTerrainWorldXZ.y * 0.91 - vTerrainWorldXZ.x * 0.63) * 0.5 + 0.5;
          float puddleRaw = splat.a * (0.62 + 0.38 * pNoise * pNoise2) * smoothstep(0.92, 0.985, vWorldNormalY);
          gPuddleMask = smoothstep(0.46, 0.74, puddleRaw);
          groundRgb *= mix(1.0, 0.52, gPuddleMask);

          diffuseColor.rgb *= groundRgb;
        #endif`
      );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.075, gPuddleMask);`
      );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize(mix(normal, normalize(vNormal), gPuddleMask * 0.94));`
      );
    };

    // OPAQUE crowned asphalt road material (depthWrite: true, NO renderOrder=1 overdraw, full 1024px PBR!)
    this.roadMat = new THREE.MeshStandardMaterial({
      color: 0xd8d8d8,
      map: this.roadTex.map,
      normalMap: this.roadTex.normalMap,
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughnessMap: this.roadTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.04,
      transparent: false,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    // Dedicated Flag B European cobblestone village plaza material
    this.plazaMat = new THREE.MeshStandardMaterial({
      color: 0xc8c2b6,
      map: this.cobbleTex.map,
      normalMap: this.cobbleTex.normalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: this.cobbleTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.04,
      transparent: false,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.netTex = createNetTexture();

    this.initSuperChunks();
    this.buildFallbackBaseSurface();

    // Village granite roadside curbs (unit Z length = 1.0, scaled flush per road segment)
    const curbGeo = new THREE.BoxGeometry(0.24, 0.18, 1.0);
    curbGeo.translate(0, 0.06, 0);
    const curbMat = new THREE.MeshStandardMaterial({
      color: 0x9b968c,
      map: this.wallTex.plasterMap,
      normalMap: this.wallTex.plasterNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.9,
    });
    this.curbInst = new THREE.InstancedMesh(curbGeo, curbMat, MAX_CURBS);
    this.curbInst.count = 0;
    this.curbInst.castShadow = true;
    this.curbInst.receiveShadow = true;
    this.curbInst.frustumCulled = false;

    // Trench timber revetments with weathered dark plank texture
    const timberGeo = new THREE.BoxGeometry(1, 1, 1);
    const timberMat = new THREE.MeshStandardMaterial({
      color: 0x76644f,
      map: this.wallTex.timberMap,
      normalMap: this.wallTex.timberNormalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: this.wallTex.timberRoughnessMap,
      roughness: 1.0,
    });
    this.timberInst = new THREE.InstancedMesh(timberGeo, timberMat, MAX_TRENCH_PROPS);
    this.timberInst.count = 0;
    this.timberInst.receiveShadow = true;
    this.timberInst.castShadow = true;
    this.timberInst.frustumCulled = false;

    // Mud-weathered sandbags with woven burlap texture
    const sandGeo = new THREE.BoxGeometry(1, 1, 1);
    const sandMat = new THREE.MeshStandardMaterial({
      color: 0xa4967b,
      map: this.woodSandTex.sandbagMap,
      bumpMap: this.woodSandTex.sandbagMap,
      bumpScale: 0.2,
      roughness: 0.96,
    });
    this.sandbagInst = new THREE.InstancedMesh(sandGeo, sandMat, MAX_SANDBAGS);
    this.sandbagInst.count = 0;
    this.sandbagInst.receiveShadow = true;
    this.sandbagInst.castShadow = true;
    this.sandbagInst.frustumCulled = false;

    // Trench overhead roof slabs
    const roofGeo = new THREE.BoxGeometry(1, 1, 1);
    const roofMat = new THREE.MeshStandardMaterial({
      color: 0x6b604e,
      map: this.wallTex.timberMap,
      normalMap: this.wallTex.timberNormalMap,
      roughness: 0.94,
    });
    this.roofInst = new THREE.InstancedMesh(roofGeo, roofMat, MAX_NETS);
    this.roofInst.count = 0;
    this.roofInst.receiveShadow = true;
    this.roofInst.castShadow = true;
    this.roofInst.frustumCulled = false;

    // Anti-FPV Net poles & translucent canopy
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.08, 1, 6);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x453b30,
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
      opacity: 0.62,
      side: THREE.DoubleSide,
      roughness: 0.85,
      depthWrite: false,
    });
    this.netCanopyInst = new THREE.InstancedMesh(netGeo, netMat, MAX_NETS);
    this.netCanopyInst.count = 0;
    this.netCanopyInst.castShadow = false;
    this.netCanopyInst.receiveShadow = false;
    this.netCanopyInst.userData.noAO = true;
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
      roughness: 0.48,
      metalness: 0.74,
    });
    this.wireCoilInst = new THREE.InstancedMesh(coilGeo, wireMat, MAX_WIRE_COILS);
    this.wireCoilInst.count = 0;
    this.wireCoilInst.castShadow = false;
    this.wireCoilInst.frustumCulled = false;

    // 4-Species Skeletal Branching Tree Trunks (Oak/Beech dark bark, Silver Birch white bark, Spruce)
    const darkBarkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.barkTex.map,
      normalMap: this.barkTex.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughness: 0.95,
      metalness: 0.0,
    });
    const birchBarkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.birchBarkTex.map,
      normalMap: this.birchBarkTex.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughness: 0.9,
      metalness: 0.0,
    });

    this.darkTrunkInst = new THREE.InstancedMesh(buildSkeletalTrunkGeo('broadleaf'), darkBarkMat, MAX_TREES * 2);
    this.darkTrunkInst.count = 0;
    this.darkTrunkInst.castShadow = true;
    this.darkTrunkInst.receiveShadow = true;
    this.darkTrunkInst.frustumCulled = false;

    this.birchTrunkInst = new THREE.InstancedMesh(buildSkeletalTrunkGeo('birch'), birchBarkMat, MAX_TREES);
    this.birchTrunkInst.count = 0;
    this.birchTrunkInst.castShadow = true;
    this.birchTrunkInst.receiveShadow = true;
    this.birchTrunkInst.frustumCulled = false;

    this.spruceTrunkInst = new THREE.InstancedMesh(buildSkeletalTrunkGeo('spruce'), darkBarkMat, MAX_TREES);
    this.spruceTrunkInst.count = 0;
    this.spruceTrunkInst.castShadow = true;
    this.spruceTrunkInst.receiveShadow = true;
    this.spruceTrunkInst.frustumCulled = false;

    const stumpGeo = new THREE.CylinderGeometry(0.24, 0.36, 0.68, 7);
    stumpGeo.translate(0, 0.34, 0);
    this.stumpInst = new THREE.InstancedMesh(stumpGeo, darkBarkMat, MAX_TREES);
    this.stumpInst.count = 0;
    this.stumpInst.castShadow = true;
    this.stumpInst.receiveShadow = true;
    this.stumpInst.frustumCulled = false;

    // 4-Species Curved Botanical Alpha-Card Canopies (16px alpha-bleed atlases + radial normal transfer + backlit translucency + wind sway)
    const makeBotanicalCanopyMat = (tex: THREE.Texture, swayAmp: number, key: string): THREE.MeshStandardMaterial => {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: tex,
        alphaTest: 0.35,
        alphaToCoverage: true,
        transparent: false,
        depthWrite: true,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.0,
      });
      applyBotanicalFoliageShader(mat, this.windTimeUniform, swayAmp, key);
      this.foliageMats.push(mat);
      return mat;
    };

    const oakMat = makeBotanicalCanopyMat(this.botanicalTex.oak, 0.045, 'scarpline-foliage-oak-v1');
    const birchMat = makeBotanicalCanopyMat(this.botanicalTex.birch, 0.062, 'scarpline-foliage-birch-v1');
    const beechMat = makeBotanicalCanopyMat(this.botanicalTex.oak, 0.048, 'scarpline-foliage-beech-v1');
    const spruceMat = makeBotanicalCanopyMat(this.botanicalTex.spruce, 0.032, 'scarpline-foliage-spruce-v1');

    this.oakCanopyInst = new THREE.InstancedMesh(buildBotanicalCanopyGeo('oak'), oakMat, MAX_TREES);
    this.oakCanopyInst.count = 0;
    this.oakCanopyInst.castShadow = true;
    this.oakCanopyInst.receiveShadow = true;
    this.oakCanopyInst.frustumCulled = false;

    this.birchCanopyInst = new THREE.InstancedMesh(buildBotanicalCanopyGeo('birch'), birchMat, MAX_TREES);
    this.birchCanopyInst.count = 0;
    this.birchCanopyInst.castShadow = true;
    this.birchCanopyInst.receiveShadow = true;
    this.birchCanopyInst.frustumCulled = false;

    this.beechCanopyInst = new THREE.InstancedMesh(buildBotanicalCanopyGeo('beech'), beechMat, MAX_TREES);
    this.beechCanopyInst.count = 0;
    this.beechCanopyInst.castShadow = true;
    this.beechCanopyInst.receiveShadow = true;
    this.beechCanopyInst.frustumCulled = false;

    this.spruceCanopyInst = new THREE.InstancedMesh(buildBotanicalCanopyGeo('spruce'), spruceMat, MAX_TREES);
    this.spruceCanopyInst.count = 0;
    this.spruceCanopyInst.castShadow = true;
    this.spruceCanopyInst.receiveShadow = true;
    this.spruceCanopyInst.frustumCulled = false;

    // Subtle canopy ground AO decal (tagged noAO = true!)
    const treeShadowGeo = new THREE.PlaneGeometry(1, 1);
    treeShadowGeo.rotateX(-Math.PI / 2);
    this.treeShadowInst = new THREE.InstancedMesh(
      treeShadowGeo,
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        opacity: 0.24,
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
    this.treeShadowInst.userData.noAO = true;
    this.treeShadowInst.frustumCulled = false;

    // Botanical multi-card hedgerow bushes
    this.bushInst = new THREE.InstancedMesh(buildBotanicalBushGeo(), oakMat, MAX_BUSHES);
    this.bushInst.count = 0;
    this.bushInst.castShadow = true;
    this.bushInst.receiveShadow = true;
    this.bushInst.frustumCulled = false;

    // Dense 20k Instanced Meadow & Verge Grass Tufts (`grass_tuft.png` + wind sway + distance fade + noAO)
    const grassGeo = buildGrassTuftGeo();
    const grassMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.botanicalTex.grass,
      alphaTest: 0.35,
      alphaToCoverage: true,
      transparent: false,
      depthWrite: true,
      side: THREE.DoubleSide,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
    });
    applyBotanicalFoliageShader(grassMat, this.windTimeUniform, 0.075, 'scarpline-grass-tuft-v1', 155.0);
    this.foliageMats.push(grassMat);
    this.grassTuftInst = new THREE.InstancedMesh(grassGeo, grassMat, MAX_GRASS_AAA);
    this.grassTuftInst.count = 0;
    this.grassTuftInst.castShadow = false;
    this.grassTuftInst.receiveShadow = true;
    this.grassTuftInst.userData.noAO = true;
    this.grassTuftInst.frustumCulled = false;

    // Weathered village fences
    const fPostGeo = new THREE.BoxGeometry(0.14, 1.15, 0.14);
    fPostGeo.translate(0, 0.55, 0);
    this.fencePostInst = new THREE.InstancedMesh(fPostGeo, timberMat, MAX_FENCE_POSTS);
    this.fencePostInst.count = 0;
    this.fencePostInst.castShadow = true;
    this.fencePostInst.receiveShadow = true;
    this.fencePostInst.frustumCulled = false;

    const fRailGeo = new THREE.BoxGeometry(1.0, 0.14, 0.08);
    this.fenceRailInst = new THREE.InstancedMesh(fRailGeo, timberMat, MAX_FENCE_RAILS);
    this.fenceRailInst.count = 0;
    this.fenceRailInst.castShadow = true;
    this.fenceRailInst.receiveShadow = true;
    this.fenceRailInst.frustumCulled = false;

    // Low weathered stone walls
    const sWallGeo = new THREE.BoxGeometry(1, 0.88, 0.44);
    sWallGeo.translate(0, 0.44, 0);
    const sWallMat = new THREE.MeshStandardMaterial({
      color: 0x857f74,
      map: this.cobbleTex.map,
      normalMap: this.cobbleTex.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: this.cobbleTex.roughnessMap,
      roughness: 1.0,
    });
    this.stoneWallInst = new THREE.InstancedMesh(sWallGeo, sWallMat, MAX_STONE_WALLS);
    this.stoneWallInst.count = 0;
    this.stoneWallInst.castShadow = true;
    this.stoneWallInst.receiveShadow = true;
    this.stoneWallInst.frustumCulled = false;

    // Scattered rocky boulders with gravel PBR relief
    const boulderGeo = createJitteredBlobGeo(0.9, 1, 91, 0.65);
    const boulderMat = new THREE.MeshStandardMaterial({
      color: 0x767168,
      map: this.gravelTex.map,
      normalMap: this.gravelTex.normalMap,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughness: 0.94,
    });
    this.boulderInst = new THREE.InstancedMesh(boulderGeo, boulderMat, MAX_BOULDERS);
    this.boulderInst.count = 0;
    this.boulderInst.castShadow = true;
    this.boulderInst.receiveShadow = true;
    this.boulderInst.frustumCulled = false;

    // Yard steel barrels, wooden supply crates & roadside concrete bollards
    const barrelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.94, 12);
    barrelGeo.translate(0, 0.47, 0);
    const barrelMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.metalTex.map,
      bumpMap: this.metalTex.bumpMap,
      bumpScale: 0.14,
      roughness: 0.56,
      metalness: 0.48,
    });
    this.barrelInst = new THREE.InstancedMesh(barrelGeo, barrelMat, MAX_BARRELS);
    this.barrelInst.count = 0;
    this.barrelInst.castShadow = true;
    this.barrelInst.receiveShadow = true;
    this.barrelInst.frustumCulled = false;

    const crateGeo = new THREE.BoxGeometry(0.96, 0.62, 0.68);
    crateGeo.translate(0, 0.31, 0);
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.woodSandTex.woodMap,
      bumpMap: this.woodSandTex.woodMap,
      bumpScale: 0.16,
      roughness: 0.9,
    });
    this.crateInst = new THREE.InstancedMesh(crateGeo, crateMat, MAX_CRATES);
    this.crateInst.count = 0;
    this.crateInst.castShadow = true;
    this.crateInst.receiveShadow = true;
    this.crateInst.frustumCulled = false;

    const bollardGeo = new THREE.CylinderGeometry(0.11, 0.13, 0.88, 8);
    bollardGeo.translate(0, 0.44, 0);
    this.bollardInst = new THREE.InstancedMesh(bollardGeo, curbMat, MAX_BOLLARDS);
    this.bollardInst.count = 0;
    this.bollardInst.castShadow = true;
    this.bollardInst.receiveShadow = true;
    this.bollardInst.frustumCulled = false;

    // Roadside wooden telegraph poles + crossarms
    const tPoleGeo = new THREE.CylinderGeometry(0.11, 0.16, 7.6, 8);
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

    // Track micro shadow casters controlled by QualityPreset (enabled in AAA, disabled in STANDARD/KOMPAKT)
    this.microShadowInsts.push(
      this.timberInst,
      this.sandbagInst,
      this.roofInst,
      this.bushInst,
      this.fencePostInst,
      this.fenceRailInst,
      this.boulderInst,
      this.barrelInst,
      this.crateInst,
      this.bollardInst,
      this.curbInst
    );

    // Contact shadow material reused beneath hero GLB battlefield props (tagged noAO = true!)
    this.propContactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.propsGroup.name = 'hero-props-root';

    // Feathered crater scorch decals (tagged noAO = true!)
    const craterGeo = new THREE.PlaneGeometry(2.35, 2.35);
    craterGeo.rotateX(-Math.PI / 2);
    const craterMat = new THREE.MeshBasicMaterial({
      map: this.craterTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.craterInst = new THREE.InstancedMesh(craterGeo, craterMat, MAX_CRATERS);
    this.craterInst.count = 0;
    this.craterInst.userData.noAO = true;
    this.craterInst.frustumCulled = false;

    this.group.add(
      this.curbInst,
      this.timberInst,
      this.sandbagInst,
      this.roofInst,
      this.netPoleInst,
      this.netCanopyInst,
      this.wirePostInst,
      this.wireCoilInst,
      this.darkTrunkInst,
      this.birchTrunkInst,
      this.spruceTrunkInst,
      this.stumpInst,
      this.oakCanopyInst,
      this.birchCanopyInst,
      this.beechCanopyInst,
      this.spruceCanopyInst,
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
    this.baseBuildingLibrary.setEnvMap(tex);
    this.wreckModelLibrary.setEnvMap(tex);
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

  public setQualityPreset(preset: QualityPreset): void {
    this.qualityPreset = preset;
    const enableMicroShadows = preset === 'AAA';
    for (const inst of this.microShadowInsts) {
      inst.castShadow = enableMicroShadows;
    }
    const useA2C = preset === 'AAA';
    for (const fm of this.foliageMats) {
      if (fm.alphaToCoverage !== useA2C) {
        fm.alphaToCoverage = useA2C;
        fm.needsUpdate = true;
      }
    }
    const grassBudget =
      preset === 'AAA' ? MAX_GRASS_AAA : preset === 'STANDARD' ? MAX_GRASS_STANDARD : MAX_GRASS_KOMPAKT;
    this.grassTuftInst.count = Math.min(this.totalGrassPlaced, grassBudget);
    this.grassTuftInst.receiveShadow = preset !== 'KOMPAKT';
    this.bushInst.count =
      preset === 'KOMPAKT' ? Math.min(this.totalBushesPlaced, 140) : this.totalBushesPlaced;
  }

  public setMaxAnisotropy(n: number): void {
    setTextureMaxAnisotropy(n);
    this.propLibrary.setMaxAnisotropy(n);
    this.baseBuildingLibrary.setMaxAnisotropy(n);
    this.wreckModelLibrary.setMaxAnisotropy(n);
  }

  public getLoadedPropModelsCount(): number {
    return this.propLibrary.getLoadedCount();
  }

  public getTexturedPropModelsCount(): number {
    return this.propLibrary.getTexturedModelsCount();
  }

  public getLoadedBaseModelsCount(): number {
    return this.baseBuildingLibrary.getLoadedCount();
  }

  private initSuperChunks(): void {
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
            // EXACT cell-center placement matching heightmap.ts `(gx + 0.5) * CELL_SIZE` (0.000m desync!)
            const gx = Math.min(GRID_SIZE - 1, baseGx + lx);
            const gz = Math.min(GRID_SIZE - 1, baseGz + lz);
            const wx = (gx + 0.5) * CELL_SIZE;
            const wz = (gz + 0.5) * CELL_SIZE;
            positions[vi * 3] = wx;
            positions[vi * 3 + 1] = 0;
            positions[vi * 3 + 2] = wz;
            uvs[vi * 2] = wx / 8.5;
            uvs[vi * 2 + 1] = wz / 8.5;
            colors[vi * 3] = 0.72;
            colors[vi * 3 + 1] = 0.76;
            colors[vi * 3 + 2] = 0.62;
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

  /** Bilinear height sample bit-for-bit aligned with `heightmap.ts:getHeightAt` (`x / CELL_SIZE - 0.5`). */
  public getHeightAt(x: number, z: number): number {
    const arr = this.rawHeights ?? this.fallbackHeights;
    const u = Math.max(0, Math.min(GRID_SIZE - 1.0001, x / CELL_SIZE - 0.5));
    const v = Math.max(0, Math.min(GRID_SIZE - 1.0001, z / CELL_SIZE - 0.5));
    const x0 = Math.floor(u);
    const z0 = Math.floor(v);
    const tx = u - x0;
    const tz = v - z0;
    const i00 = z0 * GRID_SIZE + x0;
    const h00 = arr[i00];
    const h10 = arr[i00 + 1];
    const h01 = arr[i00 + GRID_SIZE];
    const h11 = arr[i00 + GRID_SIZE + 1];
    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  /**
   * Returns the exact visual ground elevation including the crowned opaque road carriageway
   * and Flag B cobblestone crossroads plaza so soldiers, vehicles, shadows, and rings NEVER sink!
   */
  public getVisualSurfaceHeightAt(x: number, z: number): number {
    const baseH = this.getHeightAt(x, z);

    // Flag B cobblestone crossroads plaza surface
    const dPlaza = Math.hypot(x - PLAZA_CENTER_X, z - PLAZA_CENTER_Z);
    if (dPlaza <= PLAZA_RADIUS + 0.35) {
      return baseH + 0.030;
    }

    // Crowned opaque road surface
    let bestDistSq = (ROAD_CORE_HALF_W + 0.4) * (ROAD_CORE_HALF_W + 0.4);
    for (let p = 0; p < this.cachedRoadPolylines.length; p++) {
      const poly = this.cachedRoadPolylines[p];
      for (let i = 0; i < poly.length - 1; i++) {
        const { distSq } = distToSegmentSq(x, z, poly[i].x, poly[i].z, poly[i + 1].x, poly[i + 1].z);
        if (distSq < bestDistSq) bestDistSq = distSq;
      }
    }
    if (bestDistSq < (ROAD_CORE_HALF_W + 0.4) * (ROAD_CORE_HALF_W + 0.4)) {
      const d = Math.sqrt(bestDistSq);
      const t = Math.max(0, Math.min(1, d / ROAD_CORE_HALF_W));
      const lift = ROAD_CROWN_LIFT + (ROAD_EDGE_LIFT - ROAD_CROWN_LIFT) * t;
      return baseH + Math.max(0, lift);
    }

    return baseH;
  }

  private buildFallbackBaseSurface(): void {
    for (let gz = 0; gz < GRID_SIZE; gz++) {
      const z = (gz + 0.5) * CELL_SIZE;
      for (let gx = 0; gx < GRID_SIZE; gx++) {
        const x = (gx + 0.5) * CELL_SIZE;
        const idx = gz * GRID_SIZE + gx;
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
    for (const f of snapshot.flags) anchors.push({ x: f.x, z: f.z, y: f.y, weight: 2.0 });
    for (const b of snapshot.worldBuildings) {
      if (!b.collapsed) anchors.push({ x: b.x, z: b.z, y: b.y, weight: 1.5 });
    }
    for (const b of snapshot.buildings) anchors.push({ x: b.x, z: b.z, y: b.y, weight: 1.6 });
    for (const t of snapshot.trees) {
      if (t.standing) anchors.push({ x: t.x, z: t.z, y: t.y, weight: 0.7 });
    }
    for (const w of snapshot.wrecks) anchors.push({ x: w.x, z: w.z, y: w.y, weight: 0.8 });

    if (anchors.length >= 6) {
      const step = 4;
      const smallN = Math.ceil(GRID_SIZE / step) + 1;
      const smallH = new Float32Array(smallN * smallN);
      for (let sz = 0; sz < smallN; sz++) {
        const z = (Math.min(GRID_SIZE - 1, sz * step) + 0.5) * CELL_SIZE;
        for (let sx = 0; sx < smallN; sx++) {
          const x = (Math.min(GRID_SIZE - 1, sx * step) + 0.5) * CELL_SIZE;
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
            const { distSq } = distToSegmentSq((gx + 0.5) * CELL_SIZE, (gz + 0.5) * CELL_SIZE, p1.x, p1.z, p2.x, p2.z);
            if (distSq <= 13.5) {
              this.fallbackSurface[gz * GRID_SIZE + gx] = SURF_ROAD;
            }
          }
        }
      }
    }

    this.stampFallbackFeatures(snapshot);
  }

  private stampFallbackFeatures(snapshot: RenderSnapshot): void {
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
          const { distSq } = distToSegmentSq((gx + 0.5) * CELL_SIZE, (gz + 0.5) * CELL_SIZE, t.x1, t.z1, t.x2, t.z2);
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

    for (const c of snapshot.craters) {
      const r = c.radius;
      const outer = r * 1.35;
      const minX = Math.max(0, Math.floor((c.x - outer) / CELL_SIZE));
      const maxX = Math.min(GRID_SIZE - 1, Math.ceil((c.x + outer) / CELL_SIZE));
      const minZ = Math.max(0, Math.floor((c.z - outer) / CELL_SIZE));
      const maxZ = Math.min(GRID_SIZE - 1, Math.ceil((c.z + outer) / CELL_SIZE));
      for (let gz = minZ; gz <= maxZ; gz++) {
        for (let gx = minX; gx <= maxX; gx++) {
          const dx = (gx + 0.5) * CELL_SIZE - c.x;
          const dz = (gz + 0.5) * CELL_SIZE - c.z;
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

  private readonly biomeMeadowCol = new THREE.Color(0x8e986e);
  private readonly biomeStrawCol = new THREE.Color(0xb09d74);
  private readonly biomeSoilCol = new THREE.Color(0x856d51);
  private readonly biomeForestCol = new THREE.Color(0x75845c);

  /**
   * Computes both smooth organic macro vertex colors AND 4-channel PBR terrain splatmap weights
   * (`R=field/mud/trench`, `G=forest floor`, `B=gravel/rock/base yard`, `A=rainwater puddle wetness`).
   * Uses continuous multi-octave fBM biomes so farmland, meadow, forest, and mud blend organically
   * with zero rectangular checkerboard borders!
   */
  private computeCellColorAndSplat(gx: number, gz: number, h: number, surf: number, slope: number): void {
    const wx = (gx + 0.5) * CELL_SIZE;
    const wz = (gz + 0.5) * CELL_SIZE;
    const micro = (hash2D(gx * 0.73, gz * 0.73) - 0.5) * 0.05;
    const macro = Math.sin(wx * 0.022 + wz * 0.015) * Math.cos(wz * 0.019 - wx * 0.012);
    const ny = 1 / Math.hypot(1, slope);

    let splatR = 0; // field / churned mud / trench
    let splatG = 0; // forest floor / hedgerow loam
    let splatB = 0; // crushed gravel / rock / base apron
    let splatA = 0; // wet rainwater puddle mask

    // Base compound gravel yards around West (52,192) & East (332,192) HQs + Depots
    const dWestBase = Math.hypot(wx - 52, wz - 192);
    const dEastBase = Math.hypot(wx - 332, wz - 192);
    const baseGravel = Math.max(
      Math.max(0, 1 - Math.max(0, dWestBase - 14) / 22),
      Math.max(0, 1 - Math.max(0, dEastBase - 14) / 22)
    );
    splatB = Math.max(splatB, baseGravel * 0.85);

    if (surf === SURF_ROAD) {
      this.tempColor.setHex(0x6e6a62);
      splatB = 0.82;
      splatA = 0.35;
    } else if (surf === SURF_TRENCH) {
      this.tempColor.setHex(0x524232);
      this.tempColor.multiplyScalar(0.94 + micro * 1.1);
      splatR = 0.96;
      splatA = 0.92; // standing rainwater puddles in trench bottoms!
    } else if (surf === SURF_CRATER) {
      this.tempColor.setHex(0x3a3026);
      this.tempColor.multiplyScalar(0.92 + micro * 1.1);
      splatR = 0.95;
      splatA = 0.88;
    } else if (surf === SURF_MUD) {
      this.tempColor.setHex(0x6a543c);
      this.tempColor.multiplyScalar(0.95 + micro * 1.2);
      splatR = 0.92;
      splatA = 0.85;
    } else if (surf === SURF_WATER) {
      this.tempColor.setHex(0x385254);
      splatR = 0.4;
      splatA = 1.0;
    } else {
      // Smooth multi-octave organic European landscape biomes (ZERO rigid rectangular grid blocks!)
      const warpX = (fbm2D(wx * 0.0085 + 2.3, wz * 0.0085 - 4.1) - 0.5) * 34;
      const warpZ = (fbm2D(wx * 0.0085 - 6.7, wz * 0.0085 + 5.9) - 0.5) * 34;
      const ox = wx + warpX;
      const oz = wz + warpZ;

      const nSoil = fbm2D(ox * 0.0115 + 3.1, oz * 0.0115 - 2.4);
      const nStraw = fbm2D(ox * 0.0135 - 7.3, oz * 0.0135 + 5.2);
      const nForest = fbm2D(ox * 0.0125 + 11.7, oz * 0.0125 + 8.9);

      const wStraw = smoothstep01(0.42, 0.72, nStraw);
      const wSoil = smoothstep01(0.47, 0.73, nSoil);
      const wForest = smoothstep01(0.46, 0.74, nForest);

      // Blend organically: olive meadow -> dry autumn straw -> plowed farmland loam -> woodland floor
      this.tempColor.copy(this.biomeMeadowCol);
      this.tempColor.lerp(this.biomeStrawCol, wStraw * 0.68);
      this.tempColor.lerp(this.biomeSoilCol, wSoil * 0.76);
      this.tempColor.lerp(this.biomeForestCol, wForest * 0.62);

      // Subtle organic plow furrow ripple inside rich soil zones
      if (wSoil > 0.25) {
        const furrow = Math.sin((wx * 0.928 - wz * 0.371) * 1.15) * 0.032 * wSoil;
        this.tempColor.multiplyScalar(1.0 + furrow);
      }

      splatR = Math.max(splatR, wSoil * 0.86 + wStraw * 0.14);
      splatG = Math.max(splatG, wForest * 0.84 + (1 - wSoil) * 0.12);
      splatA = Math.max(splatA, wSoil * 0.34);

      if (surf === SURF_RIDGE || h > 4.6) {
        const rt = Math.min(0.48, Math.max(0.12, (h - 3.6) * 0.14));
        this.tempColor.lerp(this.ridgeGrassColor, rt);
        splatB = Math.max(splatB, rt * 0.42);
      }

      // Damp low hollows collect subtle rainwater glints
      if (h < 1.9) {
        splatA = Math.max(splatA, Math.min(0.75, (1.9 - h) * 0.85));
      }

      this.tempColor.multiplyScalar(1.03 + macro * 0.045 + micro);
    }

    if (ny < 0.972 && surf !== SURF_ROAD && surf !== SURF_WATER) {
      const screeT = Math.min(0.76, (0.972 - ny) / 0.18);
      this.tempColor.lerp(this.rockColor, screeT * 0.65);
      splatB = Math.max(splatB, screeT * 0.9);
      if (ny < 0.88) {
        this.tempColor.lerp(this.slateColor, Math.min(0.45, (0.88 - ny) * 2.8));
      }
    }

    const edgeM = Math.min(wx, wz, MAP_SIZE - wx, MAP_SIZE - wz);
    if (edgeM < 18 && surf !== SURF_ROAD) {
      const bt = (1 - Math.max(0, edgeM) / 18) * 0.48;
      this.tempColor.lerp(this.borderColor, bt);
    }

    const sOff = (gz * GRID_SIZE + gx) * 4;
    this.rawSplatData[sOff] = Math.max(0, Math.min(255, Math.round(splatR * 255)));
    this.rawSplatData[sOff + 1] = Math.max(0, Math.min(255, Math.round(splatG * 255)));
    this.rawSplatData[sOff + 2] = Math.max(0, Math.min(255, Math.round(splatB * 255)));
    this.rawSplatData[sOff + 3] = Math.max(0, Math.min(255, Math.round(splatA * 255)));
  }

  /** Multi-pass separable box blur (radius = 3 texels x 2 passes ≈ smooth Gaussian) on RGBA splatmap. */
  private blurSplatMap(passes = 2, radius = 3): void {
    const N = GRID_SIZE;
    this.splatData.set(this.rawSplatData);
    const invSpan = 1 / (radius * 2 + 1);

    for (let pass = 0; pass < passes; pass++) {
      // Horizontal pass: splatData -> splatTmp
      for (let z = 0; z < N; z++) {
        const row = z * N;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let aSum = 0;
        for (let k = -radius; k <= radius; k++) {
          const sx = k < 0 ? 0 : k >= N ? N - 1 : k;
          const o = (row + sx) * 4;
          rSum += this.splatData[o];
          gSum += this.splatData[o + 1];
          bSum += this.splatData[o + 2];
          aSum += this.splatData[o + 3];
        }
        for (let x = 0; x < N; x++) {
          const dst = (row + x) * 4;
          this.splatTmp[dst] = Math.round(rSum * invSpan);
          this.splatTmp[dst + 1] = Math.round(gSum * invSpan);
          this.splatTmp[dst + 2] = Math.round(bSum * invSpan);
          this.splatTmp[dst + 3] = Math.round(aSum * invSpan);

          const outX = x - radius < 0 ? 0 : x - radius;
          const inX = x + radius + 1 >= N ? N - 1 : x + radius + 1;
          const oOut = (row + outX) * 4;
          const oIn = (row + inX) * 4;
          rSum += this.splatData[oIn] - this.splatData[oOut];
          gSum += this.splatData[oIn + 1] - this.splatData[oOut + 1];
          bSum += this.splatData[oIn + 2] - this.splatData[oOut + 2];
          aSum += this.splatData[oIn + 3] - this.splatData[oOut + 3];
        }
      }

      // Vertical pass: splatTmp -> splatData
      for (let x = 0; x < N; x++) {
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let aSum = 0;
        for (let k = -radius; k <= radius; k++) {
          const sz = k < 0 ? 0 : k >= N ? N - 1 : k;
          const o = (sz * N + x) * 4;
          rSum += this.splatTmp[o];
          gSum += this.splatTmp[o + 1];
          bSum += this.splatTmp[o + 2];
          aSum += this.splatTmp[o + 3];
        }
        for (let z = 0; z < N; z++) {
          const dst = (z * N + x) * 4;
          this.splatData[dst] = Math.round(rSum * invSpan);
          this.splatData[dst + 1] = Math.round(gSum * invSpan);
          this.splatData[dst + 2] = Math.round(bSum * invSpan);
          this.splatData[dst + 3] = Math.round(aSum * invSpan);

          const outZ = z - radius < 0 ? 0 : z - radius;
          const inZ = z + radius + 1 >= N ? N - 1 : z + radius + 1;
          const oOut = (outZ * N + x) * 4;
          const oIn = (inZ * N + x) * 4;
          rSum += this.splatTmp[oIn] - this.splatTmp[oOut];
          gSum += this.splatTmp[oIn + 1] - this.splatTmp[oOut + 1];
          bSum += this.splatTmp[oIn + 2] - this.splatTmp[oOut + 2];
          aSum += this.splatTmp[oIn + 3] - this.splatTmp[oOut + 3];
        }
      }
    }
    this.splatTex.needsUpdate = true;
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

        this.computeCellColorAndSplat(gx, gz, h, surface[idx], slope);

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
    this.terrainGeoVersion++;
  }

  public rebuildAllChunks(): void {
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
          this.computeCellColorAndSplat(gx, gz, h, surface[idx], Math.hypot(slopeX, slopeZ));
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
    this.blurSplatMap(2, 3);
    this.terrainGeoVersion++;
  }

  public update(snapshot: RenderSnapshot, dtSec: number, fpvActive = false): void {
    if (!snapshot.paused) {
      this.animTime += dtSec;
      this.windTimeUniform.value = this.animTime;
    }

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
      let terrainDeformed = false;

      if (snapshot.dirtyChunkIndices.length > 0) {
        terrainDeformed = true;
        if (!this.rawHeights && (cratersChanged || trenchesChanged)) {
          this.rebuildFallbackFromSnapshot(snapshot);
        }
        const unique = new Set(snapshot.dirtyChunkIndices);
        for (const ci of unique) {
          this.rebuildChunk(ci);
        }
        this.blurSplatMap(2, 3);
      } else if (!this.rawHeights && (cratersChanged || trenchesChanged)) {
        terrainDeformed = true;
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
      // Always rebuild roads when terrain deforms (craters/trenches) OR polylines change!
      if (snapshot.roadPolylines.length !== this.lastRoadCount || terrainDeformed) {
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

  /**
   * Builds 5-vertex-wide crowned OPAQUE roads sampled every 1.5m (zero bridging/floating!),
   * trims incoming splines cleanly at the Flag B crossroads plaza radius (zero colliding ribbons!),
   * builds the dedicated Flag B cobblestone plaza, and places 3D granite village curbs.
   */
  private rebuildRoads(polylines: Vec2[][]): void {
    this.cachedRoadPolylines = polylines;

    if (this.roadMesh) {
      this.group.remove(this.roadMesh);
      this.roadMesh.geometry.dispose();
      this.roadMesh = null;
    }
    if (this.plazaMesh) {
      this.group.remove(this.plazaMesh);
      this.plazaMesh.geometry.dispose();
      this.plazaMesh = null;
    }

    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    let curbN = 0;

    // Cross-section profile: [lateral offset, vertical lift above terrain, texture U]
    const profile: Array<[number, number, number]> = [
      [-ROAD_SKIRT_HALF_W, ROAD_SKIRT_DROP, 0.0],
      [-ROAD_CORE_HALF_W, ROAD_EDGE_LIFT, 0.11],
      [0.0, ROAD_CROWN_LIFT, 0.5],
      [ROAD_CORE_HALF_W, ROAD_EDGE_LIFT, 0.89],
      [ROAD_SKIRT_HALF_W, ROAD_SKIRT_DROP, 1.0],
    ];
    const cols = profile.length;
    const plazaTrimR = PLAZA_RADIUS - 0.35;

    for (let polyIdx = 0; polyIdx < polylines.length; polyIdx++) {
      const poly = polylines[polyIdx];
      if (poly.length < 2) continue;

      const clean: Vec2[] = [poly[0]];
      for (let i = 1; i < poly.length; i++) {
        const prev = clean[clean.length - 1];
        if (Math.hypot(poly[i].x - prev.x, poly[i].z - prev.z) >= 0.2) {
          clean.push(poly[i]);
        }
      }
      if (clean.length < 2) continue;

      // Dense centerline sampling every ~1.5m (matching CELL_SIZE)
      const samples: Array<{ x: number; z: number; nx: number; nz: number; dist: number; inPlaza: boolean }> = [];
      let cumDist = 0;
      for (let i = 0; i < clean.length - 1; i++) {
        const a = clean[i];
        const b = clean[i + 1];
        const segLen = Math.hypot(b.x - a.x, b.z - a.z);
        const steps = Math.max(1, Math.ceil(segLen / CELL_SIZE));
        const dx = (b.x - a.x) / segLen;
        const dz = (b.z - a.z) / segLen;
        const nx = -dz;
        const nz = dx;

        for (let s = 0; s <= steps; s++) {
          if (i > 0 && s === 0) continue;
          const t = s / steps;
          const sx = a.x + (b.x - a.x) * t;
          const sz = a.z + (b.z - a.z) * t;
          const dCenter = Math.hypot(sx - PLAZA_CENTER_X, sz - PLAZA_CENTER_Z);
          samples.push({
            x: sx,
            z: sz,
            nx,
            nz,
            dist: cumDist + segLen * t,
            inPlaza: dCenter < plazaTrimR,
          });
        }
        cumDist += segLen;
      }

      // Smooth vertex normals across bend transitions
      for (let i = 1; i < samples.length - 1; i++) {
        const bx = samples[i - 1].nx + samples[i + 1].nx;
        const bz = samples[i - 1].nz + samples[i + 1].nz;
        const bl = Math.hypot(bx, bz);
        if (bl > 1e-4) {
          samples[i].nx = bx / bl;
          samples[i].nz = bz / bl;
        }
      }

      // Emit contiguous runs outside the Flag B cobblestone plaza so roads never overlap at the junction
      let runStart = -1;
      const flushRun = (startIdx: number, endIdx: number) => {
        if (endIdx - startIdx < 1) return;
        const baseVertexOffset = pos.length / 3;
        const rowCount = endIdx - startIdx + 1;

        for (let r = startIdx; r <= endIdx; r++) {
          const sp = samples[r];
          const vCoord = sp.dist / 12.5;
          for (let c = 0; c < cols; c++) {
            const [lat, lift, uCoord] = profile[c];
            const vx = sp.x + sp.nx * lat;
            const vz = sp.z + sp.nz * lat;
            const vy = this.getHeightAt(vx, vz) + lift;
            pos.push(vx, vy, vz);
            uvs.push(uCoord, vCoord);
          }

          // Continuous flush village granite curbs along every road edge segment within 56m of Flag B
          if (r < endIdx && curbN < MAX_CURBS - 2) {
            const spNext = samples[r + 1];
            const midX = (sp.x + spNext.x) * 0.5;
            const midZ = (sp.z + spNext.z) * 0.5;
            const dVill = Math.hypot(midX - PLAZA_CENTER_X, midZ - PLAZA_CENTER_Z);
            if (dVill > PLAZA_RADIUS + 0.35 && dVill < 56) {
              for (const side of [-1, 1]) {
                const latOff = side * (ROAD_CORE_HALF_W + 0.08);
                const ax = sp.x + sp.nx * latOff;
                const az = sp.z + sp.nz * latOff;
                const bx = spNext.x + spNext.nx * latOff;
                const bz = spNext.z + spNext.nz * latOff;
                const segDx = bx - ax;
                const segDz = bz - az;
                const segLen = Math.hypot(segDx, segDz);
                if (segLen < 0.05) continue;
                const cx = (ax + bx) * 0.5;
                const cz = (az + bz) * 0.5;
                const cy = this.getHeightAt(cx, cz);
                this.dummy.position.set(cx, cy, cz);
                this.dummy.rotation.set(0, Math.atan2(segDx, segDz), 0);
                this.dummy.scale.set(1, 1, segLen + 0.08);
                this.dummy.updateMatrix();
                this.curbInst.setMatrixAt(curbN++, this.dummy.matrix);
              }
            }
          }
        }

        for (let r = 0; r < rowCount - 1; r++) {
          const rowA = baseVertexOffset + r * cols;
          const rowB = baseVertexOffset + (r + 1) * cols;
          for (let c = 0; c < cols - 1; c++) {
            const a = rowA + c;
            const b = rowA + c + 1;
            const d = rowB + c;
            const e = rowB + c + 1;
            idx.push(a, d, b, b, d, e);
          }
        }
      };

      for (let i = 0; i < samples.length; i++) {
        if (!samples[i].inPlaza) {
          if (runStart === -1) runStart = i;
        } else if (runStart !== -1) {
          // Extend one step into plaza edge so road tucks flush beneath cobblestone apron
          flushRun(runStart, Math.min(samples.length - 1, i));
          runStart = -1;
        }
      }
      if (runStart !== -1) {
        flushRun(runStart, samples.length - 1);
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
      this.group.add(this.roadMesh);
    }

    // Dedicated Flag B European Cobblestone Village Plaza (zero road ribbon overlap!)
    const plazaSegs = 32;
    const plazaGeo = new THREE.CylinderGeometry(PLAZA_RADIUS, PLAZA_RADIUS + 0.55, 0.16, plazaSegs, 1, false);
    const pUv = plazaGeo.attributes.uv as THREE.BufferAttribute;
    const pPos = plazaGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pPos.count; i++) {
      // Planar world-scaled cobblestone UVs (~2.4m per tile)
      pUv.setXY(i, pPos.getX(i) / 2.4, pPos.getZ(i) / 2.4);
    }
    pUv.needsUpdate = true;
    this.plazaMesh = new THREE.Mesh(plazaGeo, this.plazaMat);
    const plazaY = this.getHeightAt(PLAZA_CENTER_X, PLAZA_CENTER_Z);
    this.plazaMesh.position.set(PLAZA_CENTER_X, plazaY - 0.05, PLAZA_CENTER_Z);
    this.plazaMesh.receiveShadow = true;
    this.plazaMesh.castShadow = false;
    this.group.add(this.plazaMesh);

    this.curbInst.count = curbN;
    this.curbInst.instanceMatrix.needsUpdate = true;
    this.terrainGeoVersion++;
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

      if (timberN < MAX_TRENCH_PROPS && !t.collapsed) {
        this.dummy.position.set(mx, baseY + 0.04, mz);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.set(t.width * 0.62, 0.07, len * 0.94);
        this.dummy.updateMatrix();
        this.timberInst.setMatrixAt(timberN++, this.dummy.matrix);
      }

      if (t.hasRoof && !t.collapsed && roofN < MAX_NETS) {
        this.dummy.position.set(mx, baseY + 1.55, mz);
        this.dummy.rotation.set(0, yaw, 0);
        this.dummy.scale.set(t.width + 0.85, 0.32, Math.min(len, 5.2));
        this.dummy.updateMatrix();
        this.roofInst.setMatrixAt(roofN++, this.dummy.matrix);
      }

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

  /** Renders 4 European woodland species (Oak, Silver Birch, Autumn Beech, Norway Spruce) with skeletal trunks & botanical cards. */
  private updateTrees(trees: TreeState[]): void {
    let darkTrunkN = 0;
    let birchTrunkN = 0;
    let spruceTrunkN = 0;
    let oakN = 0;
    let birchN = 0;
    let beechN = 0;
    let spruceN = 0;
    let shadN = 0;
    let stumpN = 0;

    // Subtle per-tree organic tint variations multiplying the crisp 1024px botanical atlases
    const oakTints = [0xcad69e, 0xb8c88c, 0xd4d298];
    const birchTints = [0xf0e8b8, 0xe8d490, 0xdbe0a4];
    const beechTints = [0xd89d60, 0xc9824c, 0xd6b462];
    const spruceTints = [0xb6ccb4, 0xa8c2a8, 0xc2d4b8];

    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      const seedA = hash2D(t.x * 1.13, t.z * 0.91);
      const seedB = hash2D(t.z * 0.77, t.x * 1.37);

      if (t.standing) {
        if (shadN >= MAX_TREES) continue;

        // 4 species split: 32% Oak, 20% Silver Birch, 16% Autumn Beech, 32% Norway Spruce
        const species: 'oak' | 'birch' | 'beech' | 'spruce' =
          seedA < 0.32 ? 'oak' : seedA < 0.52 ? 'birch' : seedA < 0.68 ? 'beech' : 'spruce';

        const trunkH = t.height * (species === 'spruce' ? 0.68 : species === 'birch' ? 0.62 : 0.54 + seedB * 0.1);
        const tiltX = (seedA - 0.5) * 0.07;
        const tiltZ = (seedB - 0.5) * 0.07;
        const trunkRad = t.radius * (species === 'birch' ? 0.92 : species === 'spruce' ? 1.0 : 1.14);

        this.dummy.position.set(t.x, t.y - 0.12, t.z);
        this.dummy.rotation.set(tiltX, seedA * Math.PI * 2, tiltZ);
        this.dummy.scale.set(trunkRad, trunkH, trunkRad);
        this.dummy.updateMatrix();

        if (species === 'birch' && birchTrunkN < MAX_TREES) {
          this.birchTrunkInst.setMatrixAt(birchTrunkN++, this.dummy.matrix);
        } else if (species === 'spruce' && spruceTrunkN < MAX_TREES) {
          this.spruceTrunkInst.setMatrixAt(spruceTrunkN++, this.dummy.matrix);
        } else if (darkTrunkN < MAX_TREES * 2) {
          this.darkTrunkInst.setMatrixAt(darkTrunkN++, this.dummy.matrix);
        }

        // Ground canopy contact AO shadow
        const shRad = t.radius * (species === 'spruce' ? 6.0 + seedB * 1.4 : 7.6 + seedB * 1.8);
        this.dummy.position.set(t.x, t.y + 0.04, t.z);
        this.dummy.rotation.set(0, seedA * Math.PI, 0);
        this.dummy.scale.set(shRad, 1, shRad);
        this.dummy.updateMatrix();
        this.treeShadowInst.setMatrixAt(shadN++, this.dummy.matrix);

        const topX = t.x + Math.sin(tiltZ) * trunkH * 0.3;
        const topZ = t.z + Math.sin(tiltX) * trunkH * 0.3;
        const rBase = Math.max(1.85, t.radius * 4.7);
        const shadeVar = 0.88 + seedB * 0.22;

        if (species === 'spruce' && spruceN < MAX_TREES) {
          this.dummy.position.set(topX, t.y + trunkH * 0.62, topZ);
          this.dummy.rotation.set(tiltX * 0.5, seedB * Math.PI * 2, tiltZ * 0.5);
          this.dummy.scale.set(rBase * 1.05, rBase * 1.38, rBase * 1.05);
          this.dummy.updateMatrix();
          this.spruceCanopyInst.setMatrixAt(spruceN, this.dummy.matrix);
          this.tempColor.setHex(spruceTints[Math.floor(seedB * spruceTints.length) % spruceTints.length]).multiplyScalar(shadeVar);
          this.spruceCanopyInst.setColorAt(spruceN, this.tempColor);
          spruceN++;
        } else if (species === 'birch' && birchN < MAX_TREES) {
          this.dummy.position.set(topX, t.y + trunkH * 0.96, topZ);
          this.dummy.rotation.set(tiltX * 0.5, seedA * Math.PI * 2, tiltZ * 0.5);
          this.dummy.scale.set(rBase * 0.95, rBase * 1.12, rBase * 0.95);
          this.dummy.updateMatrix();
          this.birchCanopyInst.setMatrixAt(birchN, this.dummy.matrix);
          this.tempColor.setHex(birchTints[Math.floor(seedB * birchTints.length) % birchTints.length]).multiplyScalar(shadeVar);
          this.birchCanopyInst.setColorAt(birchN, this.tempColor);
          birchN++;
        } else if (species === 'beech' && beechN < MAX_TREES) {
          this.dummy.position.set(topX, t.y + trunkH * 0.96, topZ);
          this.dummy.rotation.set(tiltX * 0.5, seedA * Math.PI * 2, tiltZ * 0.5);
          this.dummy.scale.set(rBase * 1.08, rBase * 1.02, rBase * 1.08);
          this.dummy.updateMatrix();
          this.beechCanopyInst.setMatrixAt(beechN, this.dummy.matrix);
          this.tempColor.setHex(beechTints[Math.floor(seedB * beechTints.length) % beechTints.length]).multiplyScalar(shadeVar);
          this.beechCanopyInst.setColorAt(beechN, this.tempColor);
          beechN++;
        } else if (oakN < MAX_TREES) {
          this.dummy.position.set(topX, t.y + trunkH * 0.95, topZ);
          this.dummy.rotation.set(tiltX * 0.5, seedA * Math.PI * 2, tiltZ * 0.5);
          this.dummy.scale.set(rBase * 1.12, rBase * 0.98, rBase * 1.12);
          this.dummy.updateMatrix();
          this.oakCanopyInst.setMatrixAt(oakN, this.dummy.matrix);
          this.tempColor.setHex(oakTints[Math.floor(seedB * oakTints.length) % oakTints.length]).multiplyScalar(shadeVar);
          this.oakCanopyInst.setColorAt(oakN, this.tempColor);
          oakN++;
        }
      } else {
        if (stumpN < MAX_TREES) {
          this.dummy.position.set(t.x, t.y - 0.05, t.z);
          this.dummy.rotation.set(0, t.fallDir, 0);
          this.dummy.scale.set(t.radius * 1.25, 1, t.radius * 1.25);
          this.dummy.updateMatrix();
          this.stumpInst.setMatrixAt(stumpN++, this.dummy.matrix);
        }
        if (t.fallAngle > 0.2 && darkTrunkN < MAX_TREES * 2) {
          this.dummy.position.set(t.x, t.y + t.radius * 0.26, t.z);
          this.dummy.rotation.set(Math.PI * 0.48, t.fallDir, 0);
          this.dummy.scale.set(t.radius * 0.88, t.height * 0.56, t.radius * 0.88);
          this.dummy.updateMatrix();
          this.darkTrunkInst.setMatrixAt(darkTrunkN++, this.dummy.matrix);
        }
      }
    }

    this.darkTrunkInst.count = darkTrunkN;
    this.darkTrunkInst.instanceMatrix.needsUpdate = true;
    this.birchTrunkInst.count = birchTrunkN;
    this.birchTrunkInst.instanceMatrix.needsUpdate = true;
    this.spruceTrunkInst.count = spruceTrunkN;
    this.spruceTrunkInst.instanceMatrix.needsUpdate = true;

    this.oakCanopyInst.count = oakN;
    this.oakCanopyInst.instanceMatrix.needsUpdate = true;
    if (this.oakCanopyInst.instanceColor) this.oakCanopyInst.instanceColor.needsUpdate = true;

    this.birchCanopyInst.count = birchN;
    this.birchCanopyInst.instanceMatrix.needsUpdate = true;
    if (this.birchCanopyInst.instanceColor) this.birchCanopyInst.instanceColor.needsUpdate = true;

    this.beechCanopyInst.count = beechN;
    this.beechCanopyInst.instanceMatrix.needsUpdate = true;
    if (this.beechCanopyInst.instanceColor) this.beechCanopyInst.instanceColor.needsUpdate = true;

    this.spruceCanopyInst.count = spruceN;
    this.spruceCanopyInst.instanceMatrix.needsUpdate = true;
    if (this.spruceCanopyInst.instanceColor) this.spruceCanopyInst.instanceColor.needsUpdate = true;

    this.treeShadowInst.count = shadN;
    this.treeShadowInst.instanceMatrix.needsUpdate = true;
    this.stumpInst.count = stumpN;
    this.stumpInst.instanceMatrix.needsUpdate = true;
  }

  private isNearRoad(x: number, z: number, polylines: Vec2[][], minDist: number): boolean {
    if (Math.hypot(x - PLAZA_CENTER_X, z - PLAZA_CENTER_Z) < PLAZA_RADIUS + Math.max(0.5, minDist - 3.2)) {
      return true;
    }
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
      const r = Math.hypot(wb.width, wb.depth) * 0.52 + pad + 1.5;
      if (dx * dx + dz * dz < r * r) return true;
    }
    for (const b of snapshot.buildings) {
      const dx = x - b.x;
      const dz = z - b.z;
      const r = b.radius + pad + 2.2;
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
      const r = Math.hypot(wb.width, wb.depth) * 0.52 + pad + 1.5;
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

    const grassTints = [0xe4ecce, 0xe0dcb4, 0xd2deb2, 0xe8e0ba, 0xc8d4a6];
    const barrelTints = [0x556045, 0x7a5542, 0x4d6272, 0x43484c];
    const crateTints = [0xb4966e, 0x6b7454, 0x8c7052];

    const pushGrass = (gx: number, gz: number, minS: number, maxS: number): void => {
      if (grassN >= MAX_GRASS_AAA) return;
      if (gx < 6 || gx > MAP_SIZE - 6 || gz < 6 || gz > MAP_SIZE - 6) return;
      if (this.isNearRoad(gx, gz, roads, 4.15)) return;
      const gy = this.getHeightAt(gx, gz);
      if (gy < 0.7) return; // keep out of ponds
      const s = minS + hash2D(gx * 1.7, gz * 1.3) * Math.max(0.08, maxS - minS);
      this.dummy.position.set(gx, gy - 0.03, gz);
      this.dummy.rotation.set(0, hash2D(gz * 2.1, gx * 0.9) * Math.PI * 2, 0);
      this.dummy.scale.set(s * 1.05, s * (0.68 + hash2D(gx, gz) * 0.42), s * 1.05);
      this.dummy.updateMatrix();
      this.grassTuftInst.setMatrixAt(grassN, this.dummy.matrix);
      const gHex = grassTints[Math.floor(hash2D(gx * 0.6, gz * 0.8) * grassTints.length) % grassTints.length];
      this.tempColor.setHex(gHex).multiplyScalar(0.92 + hash2D(gz, gx) * 0.22);
      this.grassTuftInst.setColorAt(grassN, this.tempColor);
      grassN++;
    };

    // 1. Botanical hedgerow bushes & dense under-canopy grass tufts around woodlines
    const bushPalette = [0xa8b878, 0x98aa68, 0xb8a466, 0x8a9c5e];
    for (let i = 0; i < snapshot.trees.length; i++) {
      const t = snapshot.trees[i];
      if (!t.standing) continue;
      const h0 = hash2D(t.x * 2.1, t.z * 1.9);
      const count = h0 > 0.36 ? 3 : 2;
      for (let k = 0; k < count && bushN < MAX_BUSHES; k++) {
        const ang = hash2D(t.x + k * 7.3, t.z - k * 3.1) * Math.PI * 2;
        const dist = 2.0 + hash2D(t.z + k * 2.9, t.x + k * 5.7) * 5.2;
        const bx = t.x + Math.cos(ang) * dist;
        const bz = t.z + Math.sin(ang) * dist;
        if (bx < 8 || bx > MAP_SIZE - 8 || bz < 8 || bz > MAP_SIZE - 8) continue;
        if (this.isNearRoad(bx, bz, roads, 4.8) || this.isInsideBuilding(bx, bz, snapshot, 1.5)) continue;

        const by = this.getHeightAt(bx, bz);
        const s = 0.85 + hash2D(bx, bz) * 1.0;
        this.dummy.position.set(bx, by - 0.04, bz);
        this.dummy.rotation.set(0, ang, 0);
        this.dummy.scale.set(s * 1.25, s * 0.96, s * 1.15);
        this.dummy.updateMatrix();
        this.bushInst.setMatrixAt(bushN, this.dummy.matrix);
        const colHex = bushPalette[Math.floor(hash2D(bx * 0.5, bz * 0.5) * bushPalette.length) % bushPalette.length];
        this.tempColor.setHex(colHex).multiplyScalar(0.84 + hash2D(bz, bx) * 0.24);
        this.bushInst.setColorAt(bushN, this.tempColor);
        bushN++;
      }

      // Rich grass clusters around every standing tree base
      for (let g = 0; g < 18 && grassN < MAX_GRASS_AAA; g++) {
        const ga = hash2D(t.x - g * 4.1, t.z + g * 6.3) * Math.PI * 2;
        const gd = 1.0 + hash2D(t.z + g * 1.9, t.x - g * 2.7) * 5.6;
        const gx = t.x + Math.cos(ga) * gd;
        const gz = t.z + Math.sin(ga) * gd;
        if (!this.isInsideBuilding(gx, gz, snapshot, 0.4)) {
          pushGrass(gx, gz, 0.72, 1.28);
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
      this.dummy.position.set(bx, by + s * 0.12, bz);
      this.dummy.rotation.set(hash2D(bx, i) * 0.5, hash2D(bz, i) * 6.28, hash2D(i, bx) * 0.4);
      this.dummy.scale.set(s * 1.25, s * 0.72, s);
      this.dummy.updateMatrix();
      this.boulderInst.setMatrixAt(boulderN++, this.dummy.matrix);
    }

    // 3. Village fences, low stone walls, yard barrels/crates & garden verge grass
    for (let i = 0; i < snapshot.worldBuildings.length; i++) {
      const wb = snapshot.worldBuildings[i];
      const cosR = Math.cos(wb.rotation);
      const sinR = Math.sin(wb.rotation);
      const useStone = wb.id % 3 === 0;
      const side = wb.id % 2 === 0 ? 1 : -1;
      const halfSpan = wb.width * 0.5 + 3.4;
      const offZ = side * (wb.depth * 0.5 + 3.4);

      const segs = 4;
      const segLen = (halfSpan * 1.8) / segs;
      for (let s = 0; s < segs; s++) {
        const lx = -halfSpan * 0.9 + (s + 0.5) * segLen;
        const wx = wb.x + lx * cosR - offZ * sinR;
        const wz = wb.z + lx * sinR + offZ * cosR;
        if (wx < 10 || wx > MAP_SIZE - 10 || wz < 10 || wz > MAP_SIZE - 10) continue;
        if (this.isNearRoad(wx, wz, roads, 4.6)) continue;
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
          if (!this.isNearRoad(px, pz, roads, 4.4)) {
            this.dummy.position.set(px, this.getHeightAt(px, pz) - 0.05, pz);
            this.dummy.rotation.set(0, wb.rotation + (hash2D(px, pz) - 0.5) * 0.08, (hash2D(pz, px) - 0.5) * 0.06);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.fencePostInst.setMatrixAt(fPostN++, this.dummy.matrix);
          }
          for (const ry of [0.38, 0.78]) {
            this.dummy.position.set(wx, wy + ry, wz);
            this.dummy.rotation.set(0, wb.rotation, 0);
            this.dummy.scale.set(segLen, 1, 1);
            this.dummy.updateMatrix();
            this.fenceRailInst.setMatrixAt(fRailN++, this.dummy.matrix);
          }
        }
        for (let g = 0; g < 4; g++) {
          pushGrass(wx + (hash2D(wx + g, wz) - 0.5) * 1.8, wz + (hash2D(wz, wx + g) - 0.5) * 1.8, 0.65, 1.12);
        }
      }

      // Yard steel barrels & crates tucked cleanly beside sidewalk aprons
      const yardSide = wb.id % 2 === 0 ? -1 : 1;
      for (let bIdx = 0; bIdx < 2 && barrelN < MAX_BARRELS; bIdx++) {
        const lx = yardSide * (wb.width * 0.5 + 1.15 + bIdx * 0.62);
        const lz = side * (wb.depth * 0.25) + (bIdx - 0.5) * 0.72;
        const px = wb.x + lx * cosR - lz * sinR;
        const pz = wb.z + lx * sinR + lz * cosR;
        if (this.isNearRoad(px, pz, roads, 4.3)) continue;
        this.dummy.position.set(px, this.getHeightAt(px, pz) + 0.06, pz);
        this.dummy.rotation.set(0, hash2D(px, pz) * Math.PI * 2, 0);
        this.dummy.scale.setScalar(0.92 + hash2D(pz, px) * 0.16);
        this.dummy.updateMatrix();
        this.barrelInst.setMatrixAt(barrelN, this.dummy.matrix);
        this.tempColor.setHex(barrelTints[(wb.id + bIdx) % barrelTints.length]);
        this.barrelInst.setColorAt(barrelN, this.tempColor);
        barrelN++;
      }

      for (let cIdx = 0; cIdx < 2 && crateN < MAX_CRATES; cIdx++) {
        const lx = -yardSide * (wb.width * 0.5 + 1.18);
        const lz = -side * (wb.depth * 0.18) + (cIdx - 0.5) * 0.96;
        const px = wb.x + lx * cosR - lz * sinR;
        const pz = wb.z + lx * sinR + lz * cosR;
        if (this.isNearRoad(px, pz, roads, 4.3)) continue;
        this.dummy.position.set(px, this.getHeightAt(px, pz) + 0.06, pz);
        this.dummy.rotation.set(0, wb.rotation + (hash2D(px, pz) - 0.5) * 0.45, 0);
        this.dummy.scale.setScalar(0.9 + hash2D(pz, px) * 0.24);
        this.dummy.updateMatrix();
        this.crateInst.setMatrixAt(crateN, this.dummy.matrix);
        this.tempColor.setHex(crateTints[(wb.id + cIdx) % crateTints.length]);
        this.crateInst.setColorAt(crateN, this.tempColor);
        crateN++;
      }
    }

    // 4. Roadside wooden telegraph poles + wires + lush road-verge grass & Flag B bollards
    const flagB = snapshot.flags.find((f) => f.id === 'B');
    const villageCx = flagB ? flagB.x : PLAZA_CENTER_X;
    const villageCz = flagB ? flagB.z : PLAZA_CENTER_Z;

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

        // Dense roadside verge grass tufts
        const gSteps = Math.max(2, Math.floor(len / 1.4));
        for (let s = 0; s < gSteps && grassN < MAX_GRASS_AAA; s++) {
          const u = (s + 0.25 + hash2D(a.x + s, b.z) * 0.5) / gSteps;
          for (const side of [-1, 1]) {
            const off = 4.25 + hash2D(b.x + side * 3, a.z + s) * 3.8;
            const gx = a.x + dx * u + nx * side * off;
            const gz = a.z + dz * u + nz * side * off;
            if (!this.isInsideBuilding(gx, gz, snapshot, 0.4)) {
              pushGrass(gx, gz, 0.65, 1.18);
            }
          }
        }

        // Village roadside bollards
        let bd = 16 - bollardAcc;
        while (bd < len && bollardN < MAX_BOLLARDS) {
          const u = bd / len;
          const mx = a.x + dx * u;
          const mz = a.z + dz * u;
          const dVill = Math.hypot(mx - villageCx, mz - villageCz);
          if (dVill < 52 && dVill > PLAZA_RADIUS + 1.5) {
            const side = bollardN % 2 === 0 ? 1 : -1;
            const px = mx + nx * side * 4.25;
            const pz = mz + nz * side * 4.25;
            if (!this.isInsideBuilding(px, pz, snapshot, 0.8) && !this.isNearRoad(px, pz, roads, 3.95)) {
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

    // 4b. Fill remaining grass tuft budget organically across open meadows & ridge slopes (up to 20,000 in AAA!)
    let rng = 20261229;
    const nextRand = (): number => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 4294967296;
    };
    const meadowAttempts = MAX_GRASS_AAA * 2;
    for (let i = 0; i < meadowAttempts && grassN < MAX_GRASS_AAA; i++) {
      const gx = 10 + nextRand() * (MAP_SIZE - 20);
      const gz = 10 + nextRand() * (MAP_SIZE - 20);
      // Natural clumped patch distribution so fields aren't uniform noise
      const clump = Math.sin(gx * 0.075) * Math.cos(gz * 0.068) + Math.sin((gx + gz) * 0.035) * 0.5;
      if (clump < -0.35 && nextRand() < 0.72) continue;
      if (this.isInsideBuilding(gx, gz, snapshot, 0.5)) continue;
      pushGrass(gx, gz, 0.58, 1.15);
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
          const px = a.x + dx * t + nx * 5.0;
          const pz = a.z + dz * t + nz * 5.0;
          if (
            Math.hypot(px - PLAZA_CENTER_X, pz - PLAZA_CENTER_Z) > PLAZA_RADIUS + 2.5 &&
            !this.isInsideBuilding(px, pz, snapshot, 1.4) &&
            !this.isNearRoad(px, pz, roads.slice(1), 3.8)
          ) {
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

    // 5. Hero PBR GLB prop placements (wrecked cars, farm tractors, field generators)
    const nextProps: typeof this.propPlacements = [];
    const usedPropCoords: Array<{ x: number; z: number }> = [];
    const tooCloseToOtherProp = (x: number, z: number, minDist: number): boolean =>
      usedPropCoords.some((p) => Math.hypot(p.x - x, p.z - z) < minDist);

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
            this.isInsideBuilding(px, pz, snapshot, 2.0) ||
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
          this.isInsideBuilding(px, pz, snapshot, 6.0) ||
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

    const genTargets = snapshot.buildings.filter(
      (b) => b.alive && (b.kind === 'HQ' || b.kind === 'FACTORY' || b.kind === 'RESEARCH')
    );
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

    this.totalBushesPlaced = bushN;
    this.bushInst.count = this.qualityPreset === 'KOMPAKT' ? Math.min(bushN, 140) : bushN;
    this.bushInst.instanceMatrix.needsUpdate = true;
    if (this.bushInst.instanceColor) this.bushInst.instanceColor.needsUpdate = true;

    this.totalGrassPlaced = grassN;
    const grassCap =
      this.qualityPreset === 'AAA'
        ? MAX_GRASS_AAA
        : this.qualityPreset === 'STANDARD'
          ? MAX_GRASS_STANDARD
          : MAX_GRASS_KOMPAKT;
    this.grassTuftInst.count = Math.min(grassN, grassCap);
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
      this.telegraphWireLines.userData.noAO = true;
      this.group.add(this.telegraphWireLines);
    }
  }

  private syncHeroProps(): void {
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
      model.position.set(p.x, y - 0.02, p.z);
      model.rotation.y = p.yaw;
      model.scale.setScalar(p.scale);
      this.propsGroup.add(model);

      const shadowGeo = new THREE.PlaneGeometry(p.shadowScale, p.shadowScale * 0.65);
      shadowGeo.rotateX(-Math.PI / 2);
      const shadowMesh = new THREE.Mesh(shadowGeo, this.propContactShadowMat);
      shadowMesh.position.set(p.x, y + 0.04, p.z);
      shadowMesh.rotation.y = p.yaw;
      shadowMesh.userData.ownsGeo = true;
      shadowMesh.userData.noAO = true;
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
      const y = this.getHeightAt(c.x, c.z) + 0.06;
      this.dummy.position.set(c.x, y, c.z);
      this.dummy.rotation.set(0, hash2D(c.x, c.z) * Math.PI * 2, 0);
      this.dummy.scale.set(c.radius * 1.18, 1, c.radius * 1.18);
      this.dummy.updateMatrix();
      this.craterInst.setMatrixAt(n++, this.dummy.matrix);
    }
    this.craterInst.count = n;
    this.craterInst.instanceMatrix.needsUpdate = true;
  }

  /** Renders crisp physical flagpole + stepped stone memorial plinth + subtle tactical capture ring (giant 3D banner Sprite removed — handled by Retina DOM TacticalPinsOverlay!). */
  private updateFlags(flags: FlagPoint[], _fpvActive: boolean): void {
    for (const f of flags) {
      let vis = this.flagVisuals.get(f.id);
      if (!vis) {
        const group = new THREE.Group();

        // Stepped stone plaza memorial plinth
        const plinthMat = new THREE.MeshStandardMaterial({
          color: 0x868176,
          map: this.wallTex.plasterMap,
          normalMap: this.wallTex.plasterNormalMap,
          roughness: 0.9,
        });
        const stepLower = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.65, 0.24, 12), plinthMat);
        stepLower.position.y = 0.12;
        stepLower.receiveShadow = true;
        stepLower.castShadow = true;
        group.add(stepLower);

        const stepUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.12, 0.36, 12), plinthMat);
        stepUpper.position.y = 0.42;
        stepUpper.receiveShadow = true;
        stepUpper.castShadow = true;
        group.add(stepUpper);

        const mastGeo = new THREE.CylinderGeometry(0.09, 0.13, 10.2, 10);
        const mastMat = new THREE.MeshStandardMaterial({ color: 0x454a50, metalness: 0.72, roughness: 0.36 });
        const mast = new THREE.Mesh(mastGeo, mastMat);
        mast.position.y = 5.5;
        mast.castShadow = true;
        group.add(mast);

        const finial = new THREE.Mesh(
          new THREE.SphereGeometry(0.18, 10, 8),
          new THREE.MeshStandardMaterial({ color: 0xc8a44a, metalness: 0.78, roughness: 0.32 })
        );
        finial.position.y = 10.68;
        group.add(finial);

        const bannerGeo = new THREE.PlaneGeometry(3.4, 1.9, 10, 4);
        bannerGeo.translate(1.7, 0, 0);
        const bPos = bannerGeo.attributes.position as THREE.BufferAttribute;
        for (let vi = 0; vi < bPos.count; vi++) {
          const bx = bPos.getX(vi);
          const by = bPos.getY(vi);
          const u = Math.max(0, Math.min(1, bx / 3.4));
          const waveZ = Math.sin(u * Math.PI * 2.6 + by * 0.65) * 0.19 * Math.pow(u, 0.75);
          const sagY = -u * u * 0.14;
          bPos.setXYZ(vi, bx, by + sagY, waveZ);
        }
        bannerGeo.computeVertexNormals();
        const bannerMat = new THREE.MeshStandardMaterial({
          color: 0xd9d2c0,
          map: this.flagClothTex,
          side: THREE.DoubleSide,
          roughness: 0.78,
          metalness: 0.04,
        });
        const banner = new THREE.Mesh(bannerGeo, bannerMat);
        banner.position.set(0.08, 9.2, 0);
        banner.castShadow = true;
        banner.receiveShadow = true;
        group.add(banner);

        // Terrain/road/plaza-conformal tactical capture ring & progress disc (ZERO slicing arcs!)
        const ringGeo = this.buildConformalRingGeo(f.x, f.z, f.radius - 0.38, f.radius, 72, 0.055);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xded6be,
          transparent: true,
          opacity: 0.32,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.userData.noAO = true;
        group.add(ring);

        const arcGeo = this.buildConformalDiscGeo(f.x, f.z, f.radius - 0.42, 5, 48, 0.042);
        const arcMat = new THREE.MeshBasicMaterial({
          color: 0x3b8eea,
          transparent: true,
          opacity: 0.05,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
        });
        const progressArc = new THREE.Mesh(arcGeo, arcMat);
        progressArc.userData.noAO = true;
        group.add(progressArc);

        this.flagsGroup.add(group);
        vis = {
          group,
          banner,
          bannerMat,
          ring,
          ringMat,
          progressArc,
          lastOwner: null,
          terrainSig: this.terrainGeoVersion,
        };
        this.flagVisuals.set(f.id, vis);
      }

      if (vis.terrainSig !== this.terrainGeoVersion) {
        vis.ring.geometry.dispose();
        vis.ring.geometry = this.buildConformalRingGeo(f.x, f.z, f.radius - 0.38, f.radius, 72, 0.055);
        vis.progressArc.geometry.dispose();
        vis.progressArc.geometry = this.buildConformalDiscGeo(f.x, f.z, f.radius - 0.42, 5, 48, 0.042);
        vis.terrainSig = this.terrainGeoVersion;
      }

      vis.group.position.set(f.x, this.getVisualSurfaceHeightAt(f.x, f.z), f.z);
      vis.banner.rotation.y = Math.sin(this.animTime * 2.4 + f.x * 0.1) * 0.22 + 0.35;
      vis.banner.position.y = 6.6 + Math.abs(f.captureProgress) * 2.7;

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
      arcMat.opacity = 0.045 + Math.abs(f.captureProgress) * 0.075;
      vis.lastOwner = f.owner;
    }
  }

  /** Builds an annulus ring whose inner & outer vertices conform directly to terrain + road + plaza elevation. */
  private buildConformalRingGeo(
    cx: number,
    cz: number,
    innerR: number,
    outerR: number,
    segs: number,
    liftM: number
  ): THREE.BufferGeometry {
    const baseY = this.getVisualSurfaceHeightAt(cx, cz);
    const positions = new Float32Array((segs + 1) * 2 * 3);
    const indices: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);

      const ix = cos * innerR;
      const iz = sin * innerR;
      const iy = this.getVisualSurfaceHeightAt(cx + ix, cz + iz) - baseY + liftM;

      const ox = cos * outerR;
      const oz = sin * outerR;
      const oy = this.getVisualSurfaceHeightAt(cx + ox, cz + oz) - baseY + liftM;

      const p0 = i * 6;
      positions[p0] = ix;
      positions[p0 + 1] = iy;
      positions[p0 + 2] = iz;
      positions[p0 + 3] = ox;
      positions[p0 + 4] = oy;
      positions[p0 + 5] = oz;

      if (i < segs) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
    return geo;
  }

  /** Builds a multi-ring radial fill disc conformally draped over terrain + roads + cobblestone plaza. */
  private buildConformalDiscGeo(
    cx: number,
    cz: number,
    radius: number,
    radialRings: number,
    segs: number,
    liftM: number
  ): THREE.BufferGeometry {
    const baseY = this.getVisualSurfaceHeightAt(cx, cz);
    const positions: number[] = [0, liftM, 0];
    const indices: number[] = [];

    for (let r = 1; r <= radialRings; r++) {
      const rad = (r / radialRings) * radius;
      for (let s = 0; s < segs; s++) {
        const ang = (s / segs) * Math.PI * 2;
        const lx = Math.cos(ang) * rad;
        const lz = Math.sin(ang) * rad;
        const ly = this.getVisualSurfaceHeightAt(cx + lx, cz + lz) - baseY + liftM;
        positions.push(lx, ly, lz);
      }
    }

    // Center fan (ring 1)
    for (let s = 0; s < segs; s++) {
      const a = 1 + s;
      const b = 1 + ((s + 1) % segs);
      indices.push(0, b, a);
    }
    // Concentric quads (rings 1..radialRings)
    for (let r = 1; r < radialRings; r++) {
      const rowA = 1 + (r - 1) * segs;
      const rowB = 1 + r * segs;
      for (let s = 0; s < segs; s++) {
        const sNext = (s + 1) % segs;
        const a = rowA + s;
        const b = rowA + sNext;
        const c = rowB + s;
        const d = rowB + sNext;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
    return geo;
  }

  /** Builds a realistic concave parabolic radar dish (`LatheGeometry` + tripod feed horn) for RESEARCH. */
  private buildConcaveRadarDish(darkMat: THREE.MeshStandardMaterial): THREE.Group {
    const dishPivot = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 1.35, 8), darkMat);
    stem.position.y = 0.68;
    stem.castShadow = true;
    dishPivot.add(stem);

    const dishMat = new THREE.MeshStandardMaterial({
      color: 0xc2cacd,
      roughness: 0.38,
      metalness: 0.44,
      side: THREE.DoubleSide,
      envMap: this.envMap,
      envMapIntensity: 0.9,
    });
    dishMat.userData.usesEnvMap = true;

    const pts: THREE.Vector2[] = [];
    for (let i = 0; i <= 8; i++) {
      const r = (i / 8) * 1.55;
      const y = (r * r) * 0.24;
      pts.push(new THREE.Vector2(r, y));
    }
    const bowlGeo = new THREE.LatheGeometry(pts, 18);
    const bowl = new THREE.Mesh(bowlGeo, dishMat);
    bowl.position.set(0, 1.65, 0.15);
    bowl.rotation.x = Math.PI * 0.36;
    bowl.castShadow = true;
    dishPivot.add(bowl);

    // Central feed horn + 3 support struts
    const horn = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 0.35, 8), darkMat);
    horn.position.set(0, 1.98, 0.72);
    horn.rotation.x = Math.PI * 0.36;
    dishPivot.add(horn);

    return dishPivot;
  }

  /** Builds a detailed rotating C-RAM Phalanx turret mounted on HQ's flat bunker roof socket. */
  private buildCramTurret(darkMat: THREE.MeshStandardMaterial): THREE.Group {
    const cram = new THREE.Group();
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.76, 0.72, 12), darkMat);
    ped.position.y = 0.36;
    ped.castShadow = true;
    cram.add(ped);

    const domeMat = new THREE.MeshStandardMaterial({
      color: 0xc4cac6,
      roughness: 0.4,
      metalness: 0.35,
      envMap: this.envMap,
      envMapIntensity: 0.9,
    });
    domeMat.userData.usesEnvMap = true;

    const domeBody = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 1.15, 14), domeMat);
    domeBody.position.y = 1.18;
    domeBody.castShadow = true;
    cram.add(domeBody);

    const domeCap = new THREE.Mesh(new THREE.SphereGeometry(0.42, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), domeMat);
    domeCap.position.y = 1.75;
    cram.add(domeCap);

    const gunPod = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.42, 0.85), darkMat);
    gunPod.position.set(0, 0.92, 0.52);
    cram.add(gunPod);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 1.75, 8), darkMat);
    barrel.rotation.x = Math.PI / 2 - 0.34;
    barrel.position.set(0, 1.18, 1.12);
    barrel.castShadow = true;
    cram.add(barrel);

    return cram;
  }

  /**
   * Builds a grounded AAA military base compound:
   * rectangular weathered concrete slab apron + Hesco bastions + Jersey barriers + floodlight mast
   * + hero PBR `.glb` from `BaseBuildingModelLibrary` + animated HQ C-RAM / Research radar dish.
   */
  private buildBaseBuildingMesh(b: BuildingState): BuildingVisual {
    const group = new THREE.Group();
    const isWest = b.faction === 'WEST';
    const factionColor = isWest ? 0x3b8eea : 0xd93e3e;

    // Grounded contact AO decal beneath compound slab (tagged noAO = true!)
    const padW = b.radius * 1.92;
    const padD = b.radius * 1.74;
    const aoGeo = new THREE.PlaneGeometry(padW + 5.2, padD + 5.2);
    aoGeo.rotateX(-Math.PI / 2);
    const aoDisc = new THREE.Mesh(
      aoGeo,
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      })
    );
    aoDisc.position.y = 0.03;
    aoDisc.userData.noAO = true;
    group.add(aoDisc);

    // Merge all static compound apron/barrier/mast meshes per material to cut ~100+ draw calls
    const compoundStaticGroup = new THREE.Group();

    // Rectangular weathered military concrete foundation apron with expansion joints & oil stains
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0xa4a096,
      map: this.concretePadTex.map,
      normalMap: this.concretePadTex.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: this.concretePadTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.04,
    });
    const padGeo = new THREE.BoxGeometry(padW, 0.28, padD);
    const padUv = padGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < padUv.count; i++) {
      padUv.setXY(i, padUv.getX(i) * (padW / 5.0), padUv.getY(i) * (padD / 5.0));
    }
    const pad = new THREE.Mesh(padGeo, concreteMat);
    pad.position.y = 0.14;
    pad.receiveShadow = true;
    pad.castShadow = true;
    compoundStaticGroup.add(pad);

    // Compact driveway apron stub leading forward toward the road
    const driveMat = new THREE.MeshStandardMaterial({
      color: 0x8e8980,
      map: this.gravelTex.map,
      normalMap: this.gravelTex.normalMap,
      roughness: 0.94,
    });
    const drive = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.12, 3.8), driveMat);
    drive.position.set(0, 0.06, padD * 0.5 + 1.6);
    drive.receiveShadow = true;
    compoundStaticGroup.add(drive);

    // Corner Hesco bastions & Jersey concrete barriers framing the compound
    const hescoMat = new THREE.MeshStandardMaterial({
      color: 0xb0a182,
      map: this.woodSandTex.sandbagMap,
      bumpMap: this.woodSandTex.sandbagMap,
      bumpScale: 0.22,
      roughness: 0.96,
    });
    const barrierMat = new THREE.MeshStandardMaterial({
      color: 0x8f8c84,
      map: this.wallTex.plasterMap,
      normalMap: this.wallTex.plasterNormalMap,
      roughness: 0.92,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x262a2e,
      roughness: 0.52,
      metalness: 0.54,
      envMap: this.envMap,
      envMapIntensity: 0.9,
    });
    darkMat.userData.usesEnvMap = true;

    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const hesco = new THREE.Mesh(new THREE.BoxGeometry(1.45, 1.18, 1.45), hescoMat);
        hesco.position.set(sx * (padW * 0.5 - 0.85), 0.28 + 0.59, sz * (padD * 0.5 - 0.85));
        hesco.castShadow = true;
        hesco.receiveShadow = true;
        compoundStaticGroup.add(hesco);
      }
      // Side concrete Jersey barriers
      const jersey = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.86, 2.8), barrierMat);
      jersey.position.set(sx * (padW * 0.5 - 0.35), 0.28 + 0.43, 0);
      jersey.castShadow = true;
      jersey.receiveShadow = true;
      compoundStaticGroup.add(jersey);
    }

    // Compound floodlight mast + small tactical faction pennant pole at corner
    const lightPole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 5.4, 6), darkMat);
    lightPole.position.set(padW * 0.5 - 1.1, 0.28 + 2.7, -padD * 0.5 + 1.1);
    lightPole.castShadow = true;
    compoundStaticGroup.add(lightPole);
    const lightHead = new THREE.Mesh(
      new THREE.BoxGeometry(0.68, 0.22, 0.26),
      new THREE.MeshStandardMaterial({ color: 0xeae4cc, emissive: 0xffe4aa, emissiveIntensity: 0.35, roughness: 0.4 })
    );
    lightHead.position.set(padW * 0.5 - 1.1, 0.28 + 5.35, -padD * 0.5 + 1.25);
    compoundStaticGroup.add(lightHead);

    // Compact faction identification flag & curb marker bar (replaces giant floating 3D sprite!)
    const facMat = new THREE.MeshStandardMaterial({
      color: factionColor,
      side: THREE.DoubleSide,
      roughness: 0.62,
      metalness: 0.12,
    });
    const curbMarker = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.14, 0.24), facMat);
    curbMarker.position.set(0, 0.26, padD * 0.5 - 0.1);
    compoundStaticGroup.add(curbMarker);

    const flagMast = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.055, 4.2, 6), darkMat);
    flagMast.position.set(-padW * 0.5 + 1.1, 0.28 + 2.1, padD * 0.5 - 1.1);
    flagMast.castShadow = true;
    compoundStaticGroup.add(flagMast);
    const facPennant = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 0.65), facMat);
    facPennant.position.set(-padW * 0.5 + 1.68, 0.28 + 3.85, padD * 0.5 - 1.1);
    compoundStaticGroup.add(facPennant);

    mergeStaticCompoundGroup(compoundStaticGroup);
    group.add(compoundStaticGroup);

    let turret: THREE.Object3D | undefined;
    let dish: THREE.Object3D | undefined;
    let beacon: THREE.Mesh | undefined;

    const bodyScale = b.complete ? 1.0 : Math.max(0.22, b.progress);
    const bodyGroup = new THREE.Group();
    bodyGroup.position.y = 0.28; // Seated flush atop the concrete apron slab
    bodyGroup.scale.set(1, bodyScale, 1);

    const glbClone = this.baseBuildingLibrary.cloneBuilding(b.kind);
    let usedGlb = false;

    if (glbClone) {
      usedGlb = true;
      // Rotate East compounds 180 deg to face West across the valley
      if (!isWest) {
        glbClone.rotation.y += Math.PI;
      }
      bodyGroup.add(glbClone);

      const normSize = (glbClone.userData.normalizedSize as THREE.Vector3 | undefined) ?? new THREE.Vector3(8, 4.5, 8);

      if (b.kind === 'HQ') {
        const cram = this.buildCramTurret(darkMat);
        cram.position.set(normSize.x * 0.16, normSize.y * 0.78, normSize.z * 0.14);
        bodyGroup.add(cram);
        turret = cram;
      } else if (b.kind === 'RESEARCH') {
        const radar = this.buildConcaveRadarDish(darkMat);
        // Place rotating dish alongside mast roof plinth so it animates crisply
        radar.position.set(-normSize.x * 0.22, normSize.y * 0.52, normSize.z * 0.18);
        bodyGroup.add(radar);
        dish = radar;
      }
    } else {
      // Lean temporary fallback box only during the ~150ms initial GLB decode
      const fallbackMat = new THREE.MeshStandardMaterial({
        color: isWest ? 0x676f52 : 0x4b554e,
        map: this.metalTex.map,
        roughness: 0.78,
        metalness: 0.25,
      });
      const fallbackW = b.radius * 1.1;
      const fallbackH = b.kind === 'HQ' ? 4.2 : b.kind === 'FACTORY' ? 4.0 : 3.2;
      const fallbackBox = new THREE.Mesh(new THREE.BoxGeometry(fallbackW, fallbackH, fallbackW * 0.85), fallbackMat);
      fallbackBox.position.y = fallbackH * 0.5;
      fallbackBox.castShadow = true;
      fallbackBox.receiveShadow = true;
      bodyGroup.add(fallbackBox);

      if (b.kind === 'HQ') {
        const cram = this.buildCramTurret(darkMat);
        cram.position.set(1.8, fallbackH, 1.4);
        bodyGroup.add(cram);
        turret = cram;
      } else if (b.kind === 'RESEARCH') {
        const radar = this.buildConcaveRadarDish(darkMat);
        radar.position.set(0, fallbackH, 0);
        bodyGroup.add(radar);
        dish = radar;
      }
    }

    group.add(bodyGroup);

    // Cut-off / supply warning beacon
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff9b28 });
    beacon = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 6), beaconMat);
    beacon.position.set(b.radius * 0.55, 5.6, b.radius * 0.55);
    beacon.visible = false;
    beacon.userData.noAO = true;
    group.add(beacon);

    // Compact world HP bar (visible only when damaged or constructing)
    const hpBg = new THREE.Mesh(
      new THREE.PlaneGeometry(5.4, 0.52),
      new THREE.MeshBasicMaterial({ color: 0x101315, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
    );
    hpBg.position.set(0, 7.2, 0);
    hpBg.rotation.x = -Math.PI / 4;
    hpBg.visible = false;
    hpBg.userData.noAO = true;
    const hpFill = new THREE.Mesh(
      new THREE.PlaneGeometry(5.1, 0.32),
      new THREE.MeshBasicMaterial({ color: factionColor, side: THREE.DoubleSide })
    );
    hpFill.position.z = 0.02;
    hpFill.userData.noAO = true;
    hpBg.add(hpFill);
    group.add(hpBg);

    return {
      group,
      kind: b.kind,
      faction: b.faction,
      complete: b.complete,
      progressBucket: Math.floor(b.progress * 10),
      connected: b.connectedToDepot,
      usedGlb,
      turret,
      dish,
      beacon,
      hpFill,
    };
  }

  private updateBuildings(
    buildings: BuildingState[],
    _playerFaction: BuildingState['faction'],
    _fpvActive: boolean
  ): void {
    const baseVer = this.baseBuildingLibrary.getLoadedVersion();
    const glbJustLoaded = baseVer !== this.appliedBaseVersion;
    if (glbJustLoaded) {
      this.appliedBaseVersion = baseVer;
    }

    const aliveIds = new Set<number>();
    for (const b of buildings) {
      if (!b.alive) continue;
      aliveIds.add(b.id);
      let vis = this.buildingVisuals.get(b.id);
      const bucket = Math.floor(b.progress * 10);
      const needsGlbUpgrade = Boolean(vis && !vis.usedGlb && glbJustLoaded);
      if (
        !vis ||
        vis.kind !== b.kind ||
        vis.faction !== b.faction ||
        vis.complete !== b.complete ||
        (!b.complete && vis.progressBucket !== bucket) ||
        needsGlbUpgrade
      ) {
        if (vis) {
          this.buildingsGroup.remove(vis.group);
        }
        vis = this.buildBaseBuildingMesh(b);
        this.buildingVisuals.set(b.id, vis);
        this.buildingsGroup.add(vis.group);
      }

      vis.group.position.set(b.x, b.y, b.z);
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
            new THREE.CylinderGeometry(1.9, 2.2, 1.0 * scaleY, 12, 1, true),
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
          berm.receiveShadow = true;
          group.add(berm);
          const gun = new THREE.Mesh(
            new THREE.BoxGeometry(0.28, 0.25, 1.8),
            new THREE.MeshStandardMaterial({ color: 0x262a2e, metalness: 0.65, roughness: 0.42 })
          );
          gun.position.set(0, 1.05 * scaleY, 0.8);
          gun.castShadow = true;
          group.add(gun);
          const tag = new THREE.Mesh(
            new THREE.BoxGeometry(0.7, 0.16, 0.2),
            new THREE.MeshBasicMaterial({ color: facColor })
          );
          tag.position.set(0, 1.02 * scaleY, -1.7);
          group.add(tag);
        } else if (f.kind === 'BUNKER') {
          const concMat = new THREE.MeshStandardMaterial({
            color: 0x8a867d,
            map: this.concretePadTex.map,
            normalMap: this.concretePadTex.normalMap,
            roughnessMap: this.concretePadTex.roughnessMap,
            roughness: 1.0,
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
          cap.receiveShadow = true;
          group.add(cap);
          const stripe = new THREE.Mesh(
            new THREE.BoxGeometry(4.75, 0.2, 4.35),
            new THREE.MeshBasicMaterial({ color: facColor })
          );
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
            p.castShadow = true;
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
            canopy.userData.noAO = true;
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

  /** Renders destroyed vehicles as charred, soot-darkened clones of their actual hero `.glb` models! */
  private updateWrecks(wrecks: WreckState[]): void {
    const wreckVer = this.wreckModelLibrary.getLoadedVersion();
    const glbJustLoaded = wreckVer !== this.appliedWreckVersion;
    if (glbJustLoaded) {
      this.appliedWreckVersion = wreckVer;
    }

    const aliveIds = new Set<number>();
    for (const w of wrecks) {
      aliveIds.add(w.id);
      let vis = this.wreckVisuals.get(w.id);
      const needsUpgrade = Boolean(vis && !vis.usedGlb && glbJustLoaded);
      if (!vis || needsUpgrade) {
        if (vis) this.wrecksGroup.remove(vis.group);

        const group = new THREE.Group();
        const glb = this.wreckModelLibrary.getModel(w.kind);
        let usedGlb = false;

        if (glb) {
          usedGlb = true;
          // Clone materials with dark charred soot/rust grading while keeping original normal/bump relief
          glb.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            obj.castShadow = true;
            obj.receiveShadow = true;
            const srcMats = Array.isArray(obj.material) ? obj.material : [obj.material];
            const charredMats = srcMats.map((m) => {
              if (m instanceof THREE.MeshStandardMaterial) {
                const cloned = m.clone();
                cloned.color.setHex(0x362d27);
                cloned.roughness = 0.94;
                cloned.metalness = 0.24;
                cloned.needsUpdate = true;
                return cloned;
              }
              return m;
            });
            obj.material = Array.isArray(obj.material) ? charredMats : charredMats[0];
          });
          // Subtle disabled hull cant
          glb.rotation.z = ((w.id % 2 === 0 ? 1 : -1) * 0.08);
          glb.position.y = -0.08;
          group.add(glb);
        } else {
          const scorchMat = new THREE.MeshStandardMaterial({
            color: 0x2a2521,
            roughness: 0.95,
            metalness: 0.2,
          });
          const isBig = w.kind === 'LEOPARD_2A7V' || w.kind === 'T90';
          const hull = new THREE.Mesh(
            new THREE.BoxGeometry(isBig ? 3.5 : 2.8, isBig ? 1.25 : 1.15, isBig ? 6.2 : 5.1),
            scorchMat
          );
          hull.position.y = 0.56;
          hull.castShadow = true;
          hull.receiveShadow = true;
          group.add(hull);
        }

        // Scorched blast halo beneath wreck (tagged noAO = true!)
        const scorchGeo = new THREE.PlaneGeometry(7.2, 8.2);
        scorchGeo.rotateX(-Math.PI / 2);
        const scorchDisc = new THREE.Mesh(
          scorchGeo,
          new THREE.MeshBasicMaterial({
            map: this.craterTex,
            transparent: true,
            opacity: 0.72,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -2,
          })
        );
        scorchDisc.position.y = 0.05;
        scorchDisc.userData.noAO = true;
        group.add(scorchDisc);

        vis = { group, kind: w.kind, usedGlb, x: w.x, y: w.y, z: w.z };
        this.wreckVisuals.set(w.id, vis);
        this.wrecksGroup.add(group);
      }

      vis.group.position.set(w.x, this.getVisualSurfaceHeightAt(w.x, w.z), w.z);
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
    this.splatTex.dispose();
    this.terrainMat.dispose();
    this.roadMat.dispose();
    this.plazaMat.dispose();
    this.propContactShadowMat.dispose();
    this.netTex.dispose();
    this.flagClothTex.dispose();
    while (this.propsGroup.children.length > 0) {
      const child = this.propsGroup.children[this.propsGroup.children.length - 1];
      this.propsGroup.remove(child);
      if (child instanceof THREE.Mesh && child.userData?.ownsGeo) {
        child.geometry.dispose();
      }
    }
    this.propLibrary.dispose();
    this.baseBuildingLibrary.dispose();
    this.wreckModelLibrary.dispose();
    this.flagVisuals.clear();
    this.buildingVisuals.clear();
    this.fortVisuals.clear();
    this.wreckVisuals.clear();
    this.roadMesh?.geometry.dispose();
    this.plazaMesh?.geometry.dispose();
    if (this.telegraphWireLines) {
      this.telegraphWireLines.geometry.dispose();
      (this.telegraphWireLines.material as THREE.Material).dispose();
    }
    const disposedMats = new Set<THREE.Material>();
    for (const inst of [
      this.curbInst,
      this.timberInst,
      this.sandbagInst,
      this.roofInst,
      this.netPoleInst,
      this.netCanopyInst,
      this.wirePostInst,
      this.wireCoilInst,
      this.darkTrunkInst,
      this.birchTrunkInst,
      this.spruceTrunkInst,
      this.stumpInst,
      this.oakCanopyInst,
      this.birchCanopyInst,
      this.beechCanopyInst,
      this.spruceCanopyInst,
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
