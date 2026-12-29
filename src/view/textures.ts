import * as THREE from 'three';
import { FOLIAGE_ASSETS, TEXTURE_ASSETS } from '../assets/manifest';

let currentMaxAnisotropy = 4;
const registeredAnisoTextures = new Set<THREE.Texture>();

/**
 * Updates anisotropy dynamically across all cached terrain, road, architecture, and foliage
 * textures (e.g. `16` on Apple Silicon AAA, `8` Standard, `2` Kompakt).
 */
export function setTextureMaxAnisotropy(n: number): void {
  const clamped = Math.max(1, Math.min(16, Math.floor(n)));
  currentMaxAnisotropy = clamped;
  for (const tex of registeredAnisoTextures) {
    if (tex.anisotropy !== clamped) {
      tex.anisotropy = clamped;
      tex.needsUpdate = true;
    }
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashPeriodic(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function periodicNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hashPeriodic(x0, y0, period, seed);
  const n10 = hashPeriodic(x0 + 1, y0, period, seed);
  const n01 = hashPeriodic(x0, y0 + 1, period, seed);
  const n11 = hashPeriodic(x0 + 1, y0 + 1, period, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function periodicFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += periodicNoise(u, v, p, seed + i * 97) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

function configureTexture(canvas: HTMLCanvasElement, isColor: boolean, repeat = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = currentMaxAnisotropy;
  tex.needsUpdate = true;
  registeredAnisoTextures.add(tex);
  return tex;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

interface PhotoUpgradeOpts {
  /** Target mean luminance (0..255) for textures multiplied by vertex/material tint colors. */
  targetMeanLum?: number;
  /** Keep texture closer to neutral grayscale luminance when multiplied by strong vertex colors (0..1). */
  desaturate?: number;
  /** Sobel edge/relief strength multiplier for the paired bump map. */
  bumpStrength?: number;
  /** Sobel tangent-space normal map strength multiplier. */
  normalStrength?: number;
  /** Roughness range [minRoughness, maxRoughness] in 0..1 derived from luminance + micro-edge variation. */
  roughnessRange?: [number, number];
  /** Optional post-draw hook for painting road lane markings, grime, etc. */
  postDraw?: (ctx: CanvasRenderingContext2D, size: number) => void;
  /** Optional post-draw hook on roughness canvas (e.g. damp road wheel ruts / puddles). */
  postRoughnessDraw?: (ctx: CanvasRenderingContext2D, size: number) => void;
}

/**
 * Generates a tile-seamless tangent-space RGB Sobel normal map from an ImageData buffer
 * directly into `normalCanvas` for crisp directional micro-shading.
 */
function writeSobelNormalMap(
  src: Uint8ClampedArray,
  size: number,
  normalCanvas: HTMLCanvasElement,
  strength: number
): void {
  const nCtx = normalCanvas.getContext('2d');
  if (!nCtx) return;

  const lum = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    lum[i] = (0.2126 * src[o] + 0.7152 * src[o + 1] + 0.0722 * src[o + 2]) / 255;
  }

  const out = nCtx.createImageData(size, size);
  const dst = out.data;
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const idxOf = (x: number, y: number) => {
    const wx = isPow2 ? x & mask : (x + size) % size;
    const wy = isPow2 ? y & mask : (y + size) % size;
    return lum[wy * size + wx];
  };

  const s = strength * 1.65;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = idxOf(x - 1, y - 1);
      const t = idxOf(x, y - 1);
      const tr = idxOf(x + 1, y - 1);
      const l = idxOf(x - 1, y);
      const r = idxOf(x + 1, y);
      const bl = idxOf(x - 1, y + 1);
      const b = idxOf(x, y + 1);
      const br = idxOf(x + 1, y + 1);

      const gx = (-tl - 2 * l - bl + tr + 2 * r + br) * s;
      const gy = (-tl - 2 * t - tr + bl + 2 * b + br) * s;
      const nx = -gx;
      const ny = gy;
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);

      const o = (y * size + x) * 4;
      dst[o] = clampByte((nx * invLen * 0.5 + 0.5) * 255);
      dst[o + 1] = clampByte((ny * invLen * 0.5 + 0.5) * 255);
      dst[o + 2] = clampByte((nz * invLen * 0.5 + 0.5) * 255);
      dst[o + 3] = 255;
    }
  }
  nCtx.putImageData(out, 0, 0);
}

/**
 * Generates a tile-seamless Sobel luminance bump map from an ImageData buffer.
 */
function writeSobelBumpMap(src: Uint8ClampedArray, size: number, bumpCanvas: HTMLCanvasElement, strength: number): void {
  const bCtx = bumpCanvas.getContext('2d');
  if (!bCtx) return;

  const lum = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    lum[i] = 0.2126 * src[o] + 0.7152 * src[o + 1] + 0.0722 * src[o + 2];
  }

  const out = bCtx.createImageData(size, size);
  const dst = out.data;
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const idxOf = (x: number, y: number) => {
    const wx = isPow2 ? x & mask : (x + size) % size;
    const wy = isPow2 ? y & mask : (y + size) % size;
    return lum[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = idxOf(x - 1, y - 1);
      const t = idxOf(x, y - 1);
      const tr = idxOf(x + 1, y - 1);
      const l = idxOf(x - 1, y);
      const c = idxOf(x, y);
      const r = idxOf(x + 1, y);
      const bl = idxOf(x - 1, y + 1);
      const b = idxOf(x, y + 1);
      const br = idxOf(x + 1, y + 1);

      const gx = -tl - 2 * l - bl + tr + 2 * r + br;
      const gy = -tl - 2 * t - tr + bl + 2 * b + br;
      const edge = Math.hypot(gx, gy) * strength * 0.14;
      const bv = clampByte(116 + (c - 128) * 0.52 + (edge - 24) * 0.9);

      const o = (y * size + x) * 4;
      dst[o] = bv;
      dst[o + 1] = bv;
      dst[o + 2] = bv;
      dst[o + 3] = 255;
    }
  }
  bCtx.putImageData(out, 0, 0);
}

/**
 * Generates a physically-motivated roughness map from photo luminance (crevices/pores rougher,
 * worn stone/tile ridges slightly smoother for realistic HDR IBL micro-glints).
 */
function writeDerivedRoughnessMap(
  src: Uint8ClampedArray,
  size: number,
  roughCanvas: HTMLCanvasElement,
  range: [number, number]
): void {
  const rCtx = roughCanvas.getContext('2d');
  if (!rCtx) return;

  const [rMin, rMax] = range;
  const out = rCtx.createImageData(size, size);
  const dst = out.data;

  // Estimate mean luminance for contrast-centered roughness mapping
  let sum = 0;
  let count = 0;
  for (let i = 0; i < src.length; i += 64) {
    sum += 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
    count++;
  }
  const mean = Math.max(16, sum / Math.max(1, count));

  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    const lum = 0.2126 * src[o] + 0.7152 * src[o + 1] + 0.0722 * src[o + 2];
    // Darker recessed pores/mortar -> higher roughness; brighter worn high-spots -> slightly lower roughness
    const norm = Math.max(0, Math.min(1, 0.5 - ((lum - mean) / Math.max(40, mean * 1.15)) * 0.55));
    const rv = clampByte((rMin + norm * (rMax - rMin)) * 255);
    dst[o] = rv;
    dst[o + 1] = rv;
    dst[o + 2] = rv;
    dst[o + 3] = 255;
  }
  rCtx.putImageData(out, 0, 0);
}

/**
 * Loads a photoreal JPG texture via `new Image()` (works identically on `data:`
 * singlefile URIs and HTTP URLs) and upgrades the cached CanvasTexture + paired
 * Sobel normal, bump & roughness maps live at native resolution (up to 1024px)
 * with zero material recreation.
 */
function upgradeTextureFromPhoto(
  url: string,
  colorCanvas: HTMLCanvasElement,
  colorTex: THREE.CanvasTexture,
  bumpCanvas: HTMLCanvasElement | null,
  bumpTex: THREE.CanvasTexture | null,
  opts: PhotoUpgradeOpts = {},
  normalCanvas?: HTMLCanvasElement | null,
  normalTex?: THREE.CanvasTexture | null,
  roughCanvas?: HTMLCanvasElement | null,
  roughTex?: THREE.CanvasTexture | null
): void {
  const img = new Image();
  img.onload = () => {
    try {
      const size = colorCanvas.width;
      const cCtx = colorCanvas.getContext('2d');
      if (!cCtx) return;

      cCtx.drawImage(img, 0, 0, size, size);
      const imgData = cCtx.getImageData(0, 0, size, size);
      const data = imgData.data;

      if (bumpCanvas && bumpTex) {
        writeSobelBumpMap(data, size, bumpCanvas, opts.bumpStrength ?? 1.0);
        bumpTex.anisotropy = currentMaxAnisotropy;
        bumpTex.needsUpdate = true;
      }
      if (normalCanvas && normalTex) {
        writeSobelNormalMap(data, size, normalCanvas, opts.normalStrength ?? 1.4);
        normalTex.anisotropy = currentMaxAnisotropy;
        normalTex.needsUpdate = true;
      }
      if (roughCanvas && roughTex) {
        writeDerivedRoughnessMap(data, size, roughCanvas, opts.roughnessRange ?? [0.72, 0.96]);
        opts.postRoughnessDraw?.(roughCanvas.getContext('2d')!, size);
        roughTex.anisotropy = currentMaxAnisotropy;
        roughTex.needsUpdate = true;
      }

      if (opts.targetMeanLum !== undefined || (opts.desaturate ?? 0) > 0) {
        let sumLum = 0;
        const step = 16;
        let samples = 0;
        for (let i = 0; i < data.length; i += 4 * step) {
          sumLum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          samples++;
        }
        const meanLum = Math.max(8, sumLum / Math.max(1, samples));
        const target = opts.targetMeanLum ?? meanLum;
        const gamma =
          opts.targetMeanLum !== undefined
            ? Math.max(0.36, Math.min(1.18, Math.log(target / 255) / Math.log(meanLum / 255)))
            : 1.0;
        const gain =
          opts.targetMeanLum !== undefined
            ? Math.min(1.35, (target / 255) / Math.pow(meanLum / 255, gamma))
            : 1.0;
        const lut = new Uint8ClampedArray(256);
        for (let v = 0; v < 256; v++) {
          lut[v] = clampByte(Math.pow(v / 255, gamma) * gain * 255);
        }

        const desat = opts.desaturate ?? 0;
        for (let i = 0; i < data.length; i += 4) {
          let r = lut[data[i]];
          let g = lut[data[i + 1]];
          let b = lut[data[i + 2]];
          if (desat > 0) {
            const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = clampByte(r + (l - r) * desat);
            g = clampByte(g + (l - g) * desat);
            b = clampByte(b + (l - b) * desat);
          }
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
        }
        cCtx.putImageData(imgData, 0, 0);
      }

      opts.postDraw?.(cCtx, size);
      colorTex.colorSpace = THREE.SRGBColorSpace;
      colorTex.anisotropy = currentMaxAnisotropy;
      colorTex.needsUpdate = true;
    } catch {
      // Keep procedural canvas fallback if image manipulation fails
    }
  };
  img.src = url;
}

export interface GroundTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap?: THREE.CanvasTexture;
  roughnessMap?: THREE.CanvasTexture;
}

export interface RoadTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface BuildingWallTextureSet {
  plasterMap: THREE.CanvasTexture;
  plasterNormalMap: THREE.CanvasTexture;
  plasterRoughnessMap: THREE.CanvasTexture;
  brickMap: THREE.CanvasTexture;
  brickNormalMap: THREE.CanvasTexture;
  brickRoughnessMap: THREE.CanvasTexture;
  timberMap: THREE.CanvasTexture;
  timberNormalMap: THREE.CanvasTexture;
  timberRoughnessMap: THREE.CanvasTexture;
  /** Legacy alias pointing to plaster bump/normal maps (never shared with brick!) */
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

export interface RoofTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface WoodSandbagTextureSet {
  woodMap: THREE.CanvasTexture;
  sandbagMap: THREE.CanvasTexture;
}

export interface WindowAtlasTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export interface BotanicalFoliageTextureSet {
  oak: THREE.Texture;
  birch: THREE.Texture;
  spruce: THREE.Texture;
  grass: THREE.Texture;
}

let cachedGround: GroundTextureSet | null = null;
let cachedField: GroundTextureSet | null = null;
let cachedForest: GroundTextureSet | null = null;
let cachedGravel: GroundTextureSet | null = null;
let cachedCobblestone: GroundTextureSet | null = null;
let cachedConcretePad: GroundTextureSet | null = null;
let cachedRoad: RoadTextureSet | null = null;
let cachedWall: BuildingWallTextureSet | null = null;
let cachedRoof: RoofTextureSet | null = null;
let cachedWoodSandbag: WoodSandbagTextureSet | null = null;
let cachedCorrugatedMetal: GroundTextureSet | null = null;
let cachedCanvasTent: GroundTextureSet | null = null;
let cachedFoliage: THREE.CanvasTexture | null = null;
let cachedPineFoliage: THREE.CanvasTexture | null = null;
let cachedSmokeAtlas: THREE.CanvasTexture | null = null;
let cachedFireballAtlas: THREE.CanvasTexture | null = null;
let cachedMuzzleFlash: THREE.CanvasTexture | null = null;
let cachedShockwave: THREE.CanvasTexture | null = null;
let cachedCrater: THREE.CanvasTexture | null = null;
let cachedContactShadow: THREE.CanvasTexture | null = null;
let cachedWindow: THREE.CanvasTexture | null = null;
let cachedWindowAtlas: WindowAtlasTextureSet | null = null;
let cachedBotanicalFoliage: BotanicalFoliageTextureSet | null = null;

function createPhotoBackedPbrSet(
  url: string,
  fallbackHex: string,
  opts: PhotoUpgradeOpts,
  size = 1024
): GroundTextureSet {
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = fallbackHex;
  cCtx.fillRect(0, 0, size, size);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d')!;
  nCtx.fillStyle = '#8080ff';
  nCtx.fillRect(0, 0, size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#d8d8d8';
  rCtx.fillRect(0, 0, size, size);

  const set: GroundTextureSet = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
    normalMap: configureTexture(normalCanvas, false, true),
    roughnessMap: configureTexture(roughCanvas, false, true),
  };

  upgradeTextureFromPhoto(
    url,
    colorCanvas,
    set.map,
    bumpCanvas,
    set.bumpMap,
    opts,
    normalCanvas,
    set.normalMap,
    roughCanvas,
    set.roughnessMap
  );
  return set;
}

/**
 * 1024x1024 seamless autumn meadow grass / damp soil / pebble grain backed by `ground_grass_mud.jpg`.
 */
export function createGroundTextures(): GroundTextureSet {
  if (cachedGround) return cachedGround;

  const size = 1024;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = '#9aa084';
  cCtx.fillRect(0, 0, size, size);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d')!;
  nCtx.fillStyle = '#8080ff';
  nCtx.fillRect(0, 0, size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#e0e0e0';
  rCtx.fillRect(0, 0, size, size);

  cachedGround = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
    normalMap: configureTexture(normalCanvas, false, true),
    roughnessMap: configureTexture(roughCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.ground_grass_mud,
    colorCanvas,
    cachedGround.map,
    bumpCanvas,
    cachedGround.bumpMap,
    {
      targetMeanLum: 186,
      desaturate: 0.08,
      bumpStrength: 1.25,
      normalStrength: 1.65,
      roughnessRange: [0.78, 0.96],
    },
    normalCanvas,
    cachedGround.normalMap,
    roughCanvas,
    cachedGround.roughnessMap
  );
  return cachedGround;
}

/**
 * 1024x1024 seamless plowed agricultural field soil backed by `ground_field.jpg`.
 */
export function createFieldTextures(): GroundTextureSet {
  if (cachedField) return cachedField;
  cachedField = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.ground_field,
    '#5e4f3b',
    {
      targetMeanLum: 148,
      desaturate: 0.06,
      bumpStrength: 1.3,
      normalStrength: 1.75,
      roughnessRange: [0.68, 0.95],
    },
    1024
  );
  return cachedField;
}

/**
 * 1024x1024 seamless European forest floor / pine needles / autumn leaf litter backed by `ground_forest.jpg`.
 */
export function createForestTextures(): GroundTextureSet {
  if (cachedForest) return cachedForest;
  cachedForest = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.ground_forest,
    '#4f553b',
    {
      targetMeanLum: 152,
      desaturate: 0.05,
      bumpStrength: 1.3,
      normalStrength: 1.7,
      roughnessRange: [0.74, 0.96],
    },
    1024
  );
  return cachedForest;
}

/**
 * 1024x1024 seamless crushed gravel / shale rock backed by `ground_gravel.jpg`.
 */
export function createGravelTextures(): GroundTextureSet {
  if (cachedGravel) return cachedGravel;
  cachedGravel = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.ground_gravel,
    '#7b766c',
    {
      targetMeanLum: 162,
      desaturate: 0.14,
      bumpStrength: 1.4,
      normalStrength: 1.95,
      roughnessRange: [0.76, 0.96],
    },
    1024
  );
  return cachedGravel;
}

/**
 * 1024x1024 seamless weathered European granite cobblestone backed by `cobblestone.jpg`.
 */
export function createCobblestoneTextures(): GroundTextureSet {
  if (cachedCobblestone) return cachedCobblestone;
  cachedCobblestone = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.cobblestone,
    '#757168',
    {
      targetMeanLum: 146,
      desaturate: 0.08,
      bumpStrength: 1.5,
      normalStrength: 2.1,
      roughnessRange: [0.58, 0.94],
    },
    1024
  );
  return cachedCobblestone;
}

/**
 * 512x512 weathered concrete military compound slab apron with expansion joints, tire tracks, and oil stains.
 */
export function createConcretePadTextures(): GroundTextureSet {
  if (cachedConcretePad) return cachedConcretePad;

  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;
  const rd = rImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const seamY = y % 128 < 3 || y % 128 > 126;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const seamX = x % 128 < 3 || x % 128 > 126;
      const slabSeed = Math.floor(x / 128) * 7 + Math.floor(y / 128) * 19;
      const slabTone = ((hashPeriodic(slabSeed, slabSeed + 3, 64, 91) - 0.5) * 18);
      const macro = periodicFbm(u, v, 5, 4, 3001);
      const grit = periodicNoise(u, v, 96, 3109);
      const oil = Math.max(0, (periodicFbm(u, v, 3, 3, 3221) - 0.67) * 3.2);
      const seam = seamX || seamY ? 1 : 0;

      const base = 136 + slabTone + (macro - 0.5) * 26 + (grit - 0.5) * 18 - oil * 34 - seam * 54;
      const o = (y * size + x) * 4;
      cd[o] = clampByte(base + 3);
      cd[o + 1] = clampByte(base + 1);
      cd[o + 2] = clampByte(base - 4);
      cd[o + 3] = 255;

      const bv = clampByte(132 + (grit - 0.5) * 58 + (macro - 0.5) * 28 - seam * 96);
      bd[o] = bv;
      bd[o + 1] = bv;
      bd[o + 2] = bv;
      bd[o + 3] = 255;

      const rv = clampByte((0.88 - oil * 0.44 + seam * 0.08 + (grit - 0.5) * 0.08) * 255);
      rd[o] = rv;
      rd[o + 1] = rv;
      rd[o + 2] = rv;
      rd[o + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const nCanvas = document.createElement('canvas');
  nCanvas.width = size;
  nCanvas.height = size;
  writeSobelNormalMap(bImg.data, size, nCanvas, 1.5);

  cachedConcretePad = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
    normalMap: configureTexture(nCanvas, false, true),
    roughnessMap: configureTexture(rCanvas, false, true),
  };
  return cachedConcretePad;
}

/**
 * 1024x1024 OPAQUE weathered dark European tarmac road PBR set (U=width 0..1, V=length).
 * Includes muddy gravel shoulders, polished worn wheel tracks, damp rain puddle sheen in
 * roughnessMap, tar cracks, and weathered broken lane markings.
 */
export function createRoadTextures(): RoadTextureSet {
  if (cachedRoad) return cachedRoad;

  const size = 1024;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = '#404244';
  cCtx.fillRect(0, 0, size, size);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d')!;
  nCtx.fillStyle = '#8080ff';
  nCtx.fillRect(0, 0, size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#cfcfcf';
  rCtx.fillRect(0, 0, size, size);

  cachedRoad = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
    normalMap: configureTexture(normalCanvas, false, true),
    roughnessMap: configureTexture(roughCanvas, false, true),
  };

  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.road_asphalt,
    colorCanvas,
    cachedRoad.map,
    bumpCanvas,
    cachedRoad.bumpMap,
    {
      targetMeanLum: 86,
      desaturate: 0.35,
      bumpStrength: 1.35,
      normalStrength: 1.75,
      roughnessRange: [0.64, 0.92],
      postDraw: (ctx, sz) => {
        const img = ctx.getImageData(0, 0, sz, sz);
        const d = img.data;
        for (let y = 0; y < sz; y++) {
          const v = y / sz;
          const edgeJitL = (periodicFbm(0.15, v, 8, 3, 811) - 0.5) * 0.04;
          const edgeJitR = (periodicFbm(0.75, v, 8, 3, 829) - 0.5) * 0.04;
          for (let x = 0; x < sz; x++) {
            const u = x / sz;
            const o = (y * sz + x) * 4;

            // Dual darkened wheel ruts along 0.31 and 0.69
            const rutL = Math.exp(-Math.pow((u - 0.31) / 0.11, 2));
            const rutR = Math.exp(-Math.pow((u - 0.69) / 0.11, 2));
            const rut = Math.max(rutL, rutR);
            const dampPatch = Math.max(0, (periodicFbm(u * 1.2, v * 2.0, 5, 3, 991) - 0.58) * 2.5) * rut;
            const rDark = 1.0 - rut * 0.16 - dampPatch * 0.24;

            let r = d[o] * rDark;
            let g = d[o + 1] * rDark;
            let b = d[o + 2] * rDark;

            // Opaque compacted gravel/earth shoulder along outer 0..14% & 86..100% (sinks smoothly into verge skirt)
            const edgeDist = u < 0.5 ? u + edgeJitL : 1 - u + edgeJitR;
            const shT = edgeDist < 0.14 ? Math.min(1, Math.max(0, (0.14 - edgeDist) / 0.085)) : 0;
            if (shT > 0) {
              const grit = periodicNoise(u, v, 96, 919);
              const mudR = 78 + (grit - 0.5) * 26;
              const mudG = 69 + (grit - 0.5) * 22;
              const mudB = 53 + (grit - 0.5) * 18;
              r = r * (1 - shT) + mudR * shT;
              g = g * (1 - shT) + mudG * shT;
              b = b * (1 - shT) + mudB * shT;
            }

            d[o] = clampByte(r);
            d[o + 1] = clampByte(g);
            d[o + 2] = clampByte(b);
            d[o + 3] = 255; // Fully opaque for depthWrite: true!
          }
        }
        ctx.putImageData(img, 0, 0);

        // Subtle weathered white edge lines & faded broken centerline dashes
        const rLocal = mulberry32(4242);
        for (const ex of [sz * 0.145, sz * 0.855]) {
          ctx.fillStyle = 'rgba(182, 178, 162, 0.22)';
          ctx.fillRect(ex - 4, 0, 8, sz);
        }
        for (let i = 0; i < 4; i++) {
          const yStart = i * (sz / 4) + sz * 0.025;
          const h = sz * 0.115;
          ctx.fillStyle = `rgba(196, 188, 158, ${0.32 + rLocal() * 0.14})`;
          ctx.fillRect(sz * 0.5 - 7, yStart, 14, h);
          for (let s = 0; s < 36; s++) {
            ctx.fillStyle = 'rgba(48, 50, 52, 0.58)';
            ctx.fillRect(sz * 0.5 - 7 + rLocal() * 14, yStart + rLocal() * h, 2 + rLocal() * 4, 3 + rLocal() * 7);
          }
        }

        // Tar-sealed asphalt cracks
        for (let c = 0; c < 18; c++) {
          let cx = sz * 0.16 + rLocal() * sz * 0.68;
          let cy = rLocal() * sz;
          ctx.strokeStyle = 'rgba(20, 21, 22, 0.68)';
          ctx.lineWidth = 1.6 + rLocal() * 1.8;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          const segs = 6 + Math.floor(rLocal() * 7);
          for (let s = 0; s < segs; s++) {
            cx += (rLocal() - 0.5) * 44;
            cy += (rLocal() - 0.5) * 42;
            ctx.lineTo(cx, cy);
          }
          ctx.stroke();
        }
      },
      postRoughnessDraw: (rCtxInner, sz) => {
        // Low roughness (glossy damp sheen) in wheel ruts & rainwater puddles; matte shoulders
        const img = rCtxInner.getImageData(0, 0, sz, sz);
        const d = img.data;
        for (let y = 0; y < sz; y++) {
          const v = y / sz;
          for (let x = 0; x < sz; x++) {
            const u = x / sz;
            const o = (y * sz + x) * 4;
            const rutL = Math.exp(-Math.pow((u - 0.31) / 0.11, 2));
            const rutR = Math.exp(-Math.pow((u - 0.69) / 0.11, 2));
            const rut = Math.max(rutL, rutR);
            const puddle = Math.max(0, (periodicFbm(u * 1.2, v * 2.0, 5, 3, 991) - 0.58) * 2.5) * rut;
            const edgeDist = Math.min(u, 1 - u);
            const shT = edgeDist < 0.14 ? 1 : 0;

            let rVal = d[o] / 255;
            rVal = rVal * (1 - rut * 0.28); // worn polished tire tracks
            rVal = rVal * (1 - puddle) + 0.14 * puddle; // specular damp puddle patches
            if (shT) rVal = Math.max(rVal, 0.94);

            const bVal = clampByte(rVal * 255);
            d[o] = bVal;
            d[o + 1] = bVal;
            d[o + 2] = bVal;
          }
        }
        rCtxInner.putImageData(img, 0, 0);
      },
    },
    normalCanvas,
    cachedRoad.normalMap,
    roughCanvas,
    cachedRoad.roughnessMap
  );
  return cachedRoad;
}

/**
 * 1024x1024 Eastern European weathered stucco/plaster, real weathered brick (`wall_brick.jpg`),
 * and weathered barn/Fachwerk timber (`wall_timber.jpg`) — each with its OWN independent
 * normalMap & roughnessMap (fixes the shared plaster normal overwrite bug!).
 */
export function createBuildingWallTextures(): BuildingWallTextureSet {
  if (cachedWall) return cachedWall;

  const plaster = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.wall_eastern,
    '#cdc6b6',
    {
      targetMeanLum: 204,
      desaturate: 0.06,
      bumpStrength: 1.35,
      normalStrength: 1.65,
      roughnessRange: [0.78, 0.96],
      postDraw: (ctx, sz) => {
        // Subtle eaves rainwater drip streaks + damp base wash preserved AFTER photo load
        const eaveGrad = ctx.createLinearGradient(0, 0, 0, sz * 0.18);
        eaveGrad.addColorStop(0, 'rgba(34, 30, 24, 0.30)');
        eaveGrad.addColorStop(1, 'rgba(34, 30, 24, 0)');
        ctx.fillStyle = eaveGrad;
        ctx.fillRect(0, 0, sz, sz * 0.18);

        const dampGrad = ctx.createLinearGradient(0, sz * 0.72, 0, sz);
        dampGrad.addColorStop(0, 'rgba(36, 40, 26, 0)');
        dampGrad.addColorStop(0.65, 'rgba(34, 38, 24, 0.18)');
        dampGrad.addColorStop(1, 'rgba(28, 30, 22, 0.38)');
        ctx.fillStyle = dampGrad;
        ctx.fillRect(0, sz * 0.72, sz, sz * 0.28);

        const rng = mulberry32(7331);
        for (let i = 0; i < 18; i++) {
          const sx = rng() * sz;
          const sw = 10 + rng() * 34;
          const sg = ctx.createLinearGradient(0, 0, 0, sz * (0.24 + rng() * 0.32));
          sg.addColorStop(0, 'rgba(42, 38, 30, 0.16)');
          sg.addColorStop(1, 'rgba(42, 38, 30, 0)');
          ctx.fillStyle = sg;
          ctx.fillRect(sx, 0, sw, sz * 0.56);
        }
      },
    },
    1024
  );

  const brick = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.wall_brick,
    '#9a6a58',
    {
      targetMeanLum: 158,
      desaturate: 0.08,
      bumpStrength: 1.6,
      normalStrength: 2.25,
      roughnessRange: [0.74, 0.97],
      postDraw: (ctx, sz) => {
        const dampGrad = ctx.createLinearGradient(0, sz * 0.76, 0, sz);
        dampGrad.addColorStop(0, 'rgba(28, 32, 22, 0)');
        dampGrad.addColorStop(1, 'rgba(26, 28, 20, 0.30)');
        ctx.fillStyle = dampGrad;
        ctx.fillRect(0, sz * 0.76, sz, sz * 0.24);
      },
    },
    1024
  );

  const timber = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.wall_timber,
    '#5c4c3b',
    {
      targetMeanLum: 126,
      desaturate: 0.04,
      bumpStrength: 1.5,
      normalStrength: 2.05,
      roughnessRange: [0.76, 0.96],
    },
    1024
  );

  cachedWall = {
    plasterMap: plaster.map,
    plasterNormalMap: plaster.normalMap!,
    plasterRoughnessMap: plaster.roughnessMap!,
    brickMap: brick.map,
    brickNormalMap: brick.normalMap!,
    brickRoughnessMap: brick.roughnessMap!,
    timberMap: timber.map,
    timberNormalMap: timber.normalMap!,
    timberRoughnessMap: timber.roughnessMap!,
    bumpMap: plaster.bumpMap,
    normalMap: plaster.normalMap!,
  };
  return cachedWall;
}

/**
 * 1024x1024 weathered terracotta / slate roof tile courses backed by `roof_tiles.jpg`
 * with full paired tangent-space normalMap and roughnessMap.
 */
export function createRoofTexture(): RoofTextureSet {
  if (cachedRoof) return cachedRoof;

  const set = createPhotoBackedPbrSet(
    TEXTURE_ASSETS.roof_tiles,
    '#7c5446',
    {
      targetMeanLum: 176,
      desaturate: 0.26,
      bumpStrength: 1.55,
      normalStrength: 2.2,
      roughnessRange: [0.64, 0.94],
    },
    1024
  );

  cachedRoof = {
    map: set.map,
    bumpMap: set.bumpMap,
    normalMap: set.normalMap!,
    roughnessMap: set.roughnessMap!,
  };
  return cachedRoof;
}

/**
 * 256x256 rough trench timber planks & woven burlap sandbags.
 */
export function createWoodSandbagTextures(): WoodSandbagTextureSet {
  if (cachedWoodSandbag) return cachedWoodSandbag;

  const size = 256;
  const wCanvas = document.createElement('canvas');
  wCanvas.width = size;
  wCanvas.height = size;
  const wCtx = wCanvas.getContext('2d')!;

  const rng = mulberry32(31415);
  const planks = 6;
  const ph = size / planks;

  for (let p = 0; p < planks; p++) {
    const py = p * ph;
    const base = 132 + (rng() - 0.5) * 30;
    wCtx.fillStyle = `rgb(${clampByte(base + 14)},${clampByte(base - 4)},${clampByte(base - 24)})`;
    wCtx.fillRect(0, py, size, ph);

    // Grain fibers
    for (let g = 0; g < 18; g++) {
      const gy = py + rng() * ph;
      wCtx.strokeStyle = rng() > 0.45 ? 'rgba(62, 46, 30, 0.34)' : 'rgba(182, 152, 114, 0.22)';
      wCtx.lineWidth = 0.8 + rng() * 1.4;
      wCtx.beginPath();
      wCtx.moveTo(0, gy);
      wCtx.bezierCurveTo(size * 0.33, gy + (rng() - 0.5) * 6, size * 0.66, gy + (rng() - 0.5) * 6, size, gy);
      wCtx.stroke();
    }

    // Plank seam
    wCtx.fillStyle = 'rgba(32, 24, 16, 0.72)';
    wCtx.fillRect(0, py, size, 3);
  }

  // Mud speckles on bottom edges
  for (let i = 0; i < 240; i++) {
    wCtx.fillStyle = 'rgba(54, 44, 30, 0.24)';
    wCtx.fillRect(rng() * size, rng() * size, 2 + rng() * 5, 1 + rng() * 3);
  }

  // --- Woven burlap sandbags ---
  const sCanvas = document.createElement('canvas');
  sCanvas.width = size;
  sCanvas.height = size;
  const sCtx = sCanvas.getContext('2d')!;

  sCtx.fillStyle = '#bfb192';
  sCtx.fillRect(0, 0, size, size);

  // Fine burlap weave
  for (let i = 0; i < size; i += 4) {
    sCtx.fillStyle = i % 8 === 0 ? 'rgba(72, 62, 42, 0.16)' : 'rgba(225, 214, 186, 0.16)';
    sCtx.fillRect(i, 0, 2, size);
    sCtx.fillRect(0, i, size, 2);
  }

  // Stacked pillow seams & creases
  const rows = 4;
  const cols = 2;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const ox = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const sx = c * cw + ox;
      const sy = r * rh;
      const grad = sCtx.createRadialGradient(
        sx + cw * 0.5,
        sy + rh * 0.45,
        rh * 0.08,
        sx + cw * 0.5,
        sy + rh * 0.5,
        cw * 0.58
      );
      grad.addColorStop(0, 'rgba(235, 224, 198, 0.24)');
      grad.addColorStop(0.7, 'rgba(130, 116, 86, 0.06)');
      grad.addColorStop(1, 'rgba(54, 46, 32, 0.58)');
      sCtx.fillStyle = grad;
      sCtx.fillRect(sx, sy, cw, rh);

      sCtx.strokeStyle = 'rgba(48, 40, 28, 0.52)';
      sCtx.lineWidth = 3;
      sCtx.strokeRect(sx + 1, sy + 1, cw - 2, rh - 2);
    }
  }

  cachedWoodSandbag = {
    woodMap: configureTexture(wCanvas, true, true),
    sandbagMap: configureTexture(sCanvas, true, true),
  };
  return cachedWoodSandbag;
}

/**
 * 256x256 feathered charred crater decal with churned wet mud rim and soft transparent edge.
 */
export function createCraterDecalTexture(): THREE.CanvasTexture {
  if (cachedCrater) return cachedCrater;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  // Radial feathered soot -> churned mud -> transparent
  const grad = ctx.createRadialGradient(half, half, 4, half, half, half * 0.96);
  grad.addColorStop(0.0, 'rgba(12, 10, 9, 0.95)');
  grad.addColorStop(0.28, 'rgba(24, 19, 15, 0.88)');
  grad.addColorStop(0.54, 'rgba(54, 41, 28, 0.72)');
  grad.addColorStop(0.76, 'rgba(66, 53, 36, 0.36)');
  grad.addColorStop(1.0, 'rgba(60, 48, 34, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Blast ejecta streaks
  const rng = mulberry32(8080);
  for (let i = 0; i < 42; i++) {
    const ang = rng() * Math.PI * 2;
    const r0 = 12 + rng() * 24;
    const r1 = 56 + rng() * 62;
    const w = 2 + rng() * 7;
    const lg = ctx.createLinearGradient(
      half + Math.cos(ang) * r0,
      half + Math.sin(ang) * r0,
      half + Math.cos(ang) * r1,
      half + Math.sin(ang) * r1
    );
    lg.addColorStop(0, rng() > 0.35 ? 'rgba(16, 13, 10, 0.45)' : 'rgba(68, 52, 34, 0.34)');
    lg.addColorStop(1, 'rgba(20, 16, 12, 0)');
    ctx.strokeStyle = lg;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(half + Math.cos(ang) * r0, half + Math.sin(ang) * r0);
    ctx.lineTo(half + Math.cos(ang) * r1, half + Math.sin(ang) * r1);
    ctx.stroke();
  }

  // Scattered dirt clods inside rim
  for (let i = 0; i < 85; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = 28 + rng() * 66;
    const rad = 1.5 + rng() * 4.5;
    const alpha = (1 - dist / 118) * 0.55;
    ctx.fillStyle = rng() > 0.5 ? `rgba(74, 58, 38, ${alpha})` : `rgba(22, 18, 14, ${alpha})`;
    ctx.beginPath();
    ctx.arc(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  cachedCrater = configureTexture(canvas, true, false);
  return cachedCrater;
}

/**
 * 128x128 soft radial black-to-transparent contact shadow blob.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  if (cachedContactShadow) return cachedContactShadow;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 2, half, half, half * 0.94);
  grad.addColorStop(0.0, 'rgba(8, 10, 7, 0.72)');
  grad.addColorStop(0.45, 'rgba(10, 12, 8, 0.44)');
  grad.addColorStop(0.78, 'rgba(10, 12, 8, 0.14)');
  grad.addColorStop(1.0, 'rgba(10, 12, 8, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  cachedContactShadow = configureTexture(canvas, true, false);
  return cachedContactShadow;
}

/**
 * 128x128 framed recessed multi-pane window texture with dusty glass and subtle sky sheen.
 */
export function createWindowTexture(): THREE.CanvasTexture {
  if (cachedWindow) return cachedWindow;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Weathered dark wooden outer sash frame
  ctx.fillStyle = '#5c564b';
  ctx.fillRect(0, 0, size, size);

  // Recessed dark interior reveal shadow border
  ctx.fillStyle = '#25231f';
  ctx.fillRect(7, 7, size - 14, size - 14);

  // Deep interior glass gradient with overcast cool sky tint
  const glassGrad = ctx.createLinearGradient(0, 12, 0, size - 12);
  glassGrad.addColorStop(0.0, '#364958');
  glassGrad.addColorStop(0.38, '#182129');
  glassGrad.addColorStop(0.76, '#0c1014');
  glassGrad.addColorStop(1.0, '#07090b');
  ctx.fillStyle = glassGrad;
  ctx.fillRect(12, 12, size - 24, size - 24);

  // Subtle draped linen curtains visible inside left & right edges
  const curtL = ctx.createLinearGradient(12, 0, 42, 0);
  curtL.addColorStop(0.0, 'rgba(130, 124, 108, 0.34)');
  curtL.addColorStop(0.6, 'rgba(92, 88, 78, 0.14)');
  curtL.addColorStop(1.0, 'rgba(40, 38, 34, 0.0)');
  ctx.fillStyle = curtL;
  ctx.fillRect(12, 12, 30, size - 24);

  const curtR = ctx.createLinearGradient(size - 12, 0, size - 42, 0);
  curtR.addColorStop(0.0, 'rgba(124, 118, 104, 0.32)');
  curtR.addColorStop(0.6, 'rgba(88, 84, 74, 0.12)');
  curtR.addColorStop(1.0, 'rgba(40, 38, 34, 0.0)');
  ctx.fillStyle = curtR;
  ctx.fillRect(size - 42, 12, 30, size - 24);

  // Subtle diagonal overcast reflection highlight across upper panes
  ctx.fillStyle = 'rgba(154, 178, 198, 0.24)';
  ctx.beginPath();
  ctx.moveTo(14, 12);
  ctx.lineTo(74, 12);
  ctx.lineTo(30, size - 16);
  ctx.lineTo(14, size - 16);
  ctx.closePath();
  ctx.fill();

  // Sharp inner wooden sash cross-mullions + subtle bevel highlight
  ctx.fillStyle = '#4e483e';
  ctx.fillRect(size * 0.5 - 4, 10, 8, size - 20);
  ctx.fillRect(10, size * 0.42 - 4, size - 20, 7);
  ctx.fillStyle = 'rgba(148, 140, 124, 0.32)';
  ctx.fillRect(size * 0.5 - 4, 10, 2, size - 20);
  ctx.fillRect(10, size * 0.42 - 4, size - 20, 1.5);

  // Corner dust grime & rain streaks at bottom sill
  const grime = ctx.createLinearGradient(0, size - 40, 0, size - 10);
  grime.addColorStop(0, 'rgba(26, 24, 19, 0)');
  grime.addColorStop(1, 'rgba(18, 16, 12, 0.72)');
  ctx.fillStyle = grime;
  ctx.fillRect(12, size - 40, size - 24, 28);

  const topAO = ctx.createLinearGradient(0, 10, 0, 30);
  topAO.addColorStop(0, 'rgba(8, 8, 8, 0.58)');
  topAO.addColorStop(1, 'rgba(8, 8, 8, 0)');
  ctx.fillStyle = topAO;
  ctx.fillRect(12, 10, size - 24, 20);

  cachedWindow = configureTexture(canvas, true, false);
  return cachedWindow;
}

/**
 * 512x512 2x2 PBR interior window atlas (`256x256` per variant):
 *   - Variant 0 (top-left, u:[0,0.5], v:[0.5,1]): Draped lace curtains + dark room depth + overcast reflection
 *   - Variant 1 (top-right, u:[0.5,1], v:[0.5,1]): Warm amber interior glow + room silhouettes + curtains
 *   - Variant 2 (bot-left, u:[0,0.5], v:[0,0.5]): Shattered battle-damaged panes + dark void + diagonal board
 *   - Variant 3 (bot-right, u:[0.5,1], v:[0,0.5]): Half-drawn interior wooden blinds / closed weathered shutters
 */
export function createWindowAtlasTexture(): WindowAtlasTextureSet {
  if (cachedWindowAtlas) return cachedWindowAtlas;

  const size = 512;
  const half = size / 2;

  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const ctx = cCanvas.getContext('2d')!;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;

  const eCanvas = document.createElement('canvas');
  eCanvas.width = size;
  eCanvas.height = size;
  const eCtx = eCanvas.getContext('2d')!;

  ctx.fillStyle = '#181a1c';
  ctx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#e0e0e0';
  rCtx.fillRect(0, 0, size, size);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  const drawSashBase = (ox: number, oy: number, warm: boolean, broken: boolean, shuttered: boolean) => {
    const pad = 12;
    const iw = half - pad * 2;
    const ih = half - pad * 2;

    // Outer recessed sash reveal
    ctx.fillStyle = '#4e483e';
    ctx.fillRect(ox, oy, half, half);
    ctx.fillStyle = '#1f1d1a';
    ctx.fillRect(ox + 6, oy + 6, half - 12, half - 12);

    // Interior room backdrop + glass depth
    const bg = ctx.createLinearGradient(ox, oy + pad, ox, oy + half - pad);
    if (warm) {
      bg.addColorStop(0.0, '#5a4a36');
      bg.addColorStop(0.35, '#9d6e38');
      bg.addColorStop(0.75, '#7e5226');
      bg.addColorStop(1.0, '#3a2614');
    } else if (broken) {
      bg.addColorStop(0.0, '#101417');
      bg.addColorStop(0.5, '#08090b');
      bg.addColorStop(1.0, '#040506');
    } else {
      bg.addColorStop(0.0, '#2d3f4d');
      bg.addColorStop(0.35, '#172027');
      bg.addColorStop(0.75, '#0c1014');
      bg.addColorStop(1.0, '#07090b');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(ox + pad, oy + pad, iw, ih);

    // Glossy glass roughness inside opening (unless broken void or shuttered)
    rCtx.fillStyle = broken ? '#c8c8c8' : shuttered ? '#d8d8d8' : '#262626';
    rCtx.fillRect(ox + pad, oy + pad, iw, ih);

    if (warm) {
      // Subtle interior lamp glow on emissive map
      const eg = eCtx.createRadialGradient(
        ox + half * 0.5,
        oy + half * 0.58,
        12,
        ox + half * 0.5,
        oy + half * 0.52,
        half * 0.44
      );
      eg.addColorStop(0.0, '#d89b48');
      eg.addColorStop(0.55, '#6e471c');
      eg.addColorStop(1.0, '#000000');
      eCtx.fillStyle = eg;
      eCtx.fillRect(ox + pad, oy + pad, iw, ih);

      // Subtle dark interior furniture silhouette at bottom
      ctx.fillStyle = 'rgba(26, 18, 12, 0.58)';
      ctx.fillRect(ox + pad + 26, oy + half - pad - 54, iw - 52, 54);
    }

    if (!broken && !shuttered) {
      // Soft draped European lace curtains on both sides
      const cL = ctx.createLinearGradient(ox + pad, 0, ox + pad + 56, 0);
      cL.addColorStop(0.0, warm ? 'rgba(220, 198, 160, 0.65)' : 'rgba(150, 144, 128, 0.48)');
      cL.addColorStop(0.65, warm ? 'rgba(176, 150, 112, 0.25)' : 'rgba(104, 100, 88, 0.16)');
      cL.addColorStop(1.0, 'rgba(40, 38, 34, 0)');
      ctx.fillStyle = cL;
      ctx.fillRect(ox + pad, oy + pad, 56, ih);

      const cR = ctx.createLinearGradient(ox + half - pad, 0, ox + half - pad - 56, 0);
      cR.addColorStop(0.0, warm ? 'rgba(214, 192, 154, 0.62)' : 'rgba(144, 138, 122, 0.44)');
      cR.addColorStop(0.65, warm ? 'rgba(168, 142, 106, 0.22)' : 'rgba(98, 94, 82, 0.14)');
      cR.addColorStop(1.0, 'rgba(40, 38, 34, 0)');
      ctx.fillStyle = cR;
      ctx.fillRect(ox + half - pad - 56, oy + pad, 56, ih);

      // Diagonal cool sky reflection streak
      ctx.fillStyle = 'rgba(166, 192, 214, 0.22)';
      ctx.beginPath();
      ctx.moveTo(ox + pad + 8, oy + pad);
      ctx.lineTo(ox + pad + 106, oy + pad);
      ctx.lineTo(ox + pad + 38, oy + half - pad);
      ctx.lineTo(ox + pad + 8, oy + half - pad);
      ctx.closePath();
      ctx.fill();
    }

    if (broken) {
      // Jagged glass shard corners reflecting cool sky
      ctx.fillStyle = 'rgba(130, 158, 178, 0.42)';
      ctx.beginPath();
      ctx.moveTo(ox + pad, oy + pad);
      ctx.lineTo(ox + pad + 64, oy + pad);
      ctx.lineTo(ox + pad + 26, oy + pad + 52);
      ctx.lineTo(ox + pad, oy + pad + 72);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(ox + half - pad, oy + half - pad);
      ctx.lineTo(ox + half - pad - 58, oy + half - pad);
      ctx.lineTo(ox + half - pad - 18, oy + half - pad - 48);
      ctx.lineTo(ox + half - pad, oy + half - pad - 66);
      ctx.closePath();
      ctx.fill();

      // Splintered diagonal timber barricade plank nailed inside frame
      ctx.save();
      ctx.translate(ox + half * 0.5, oy + half * 0.58);
      ctx.rotate(-0.18);
      ctx.fillStyle = '#6c573f';
      ctx.fillRect(-half * 0.46, -15, half * 0.92, 30);
      ctx.strokeStyle = '#382a1c';
      ctx.lineWidth = 3;
      ctx.strokeRect(-half * 0.46, -15, half * 0.92, 30);
      ctx.restore();
    }

    if (shuttered) {
      // Slatted weathered wooden interior louvers
      for (let sy = oy + pad; sy < oy + half - pad; sy += 16) {
        ctx.fillStyle = '#5c5344';
        ctx.fillRect(ox + pad, sy, iw, 12);
        ctx.fillStyle = 'rgba(16, 14, 12, 0.62)';
        ctx.fillRect(ox + pad, sy + 12, iw, 4);
      }
      // Subtle soot drip from top lintel
      const soot = ctx.createLinearGradient(0, oy + pad, 0, oy + pad + 76);
      soot.addColorStop(0, 'rgba(18, 16, 14, 0.52)');
      soot.addColorStop(1, 'rgba(18, 16, 14, 0)');
      ctx.fillStyle = soot;
      ctx.fillRect(ox + pad, oy + pad, iw, 76);
    }

    // Crisp wooden cross-mullions (matte in roughnessMap, opaque black in emissiveMap)
    ctx.fillStyle = '#4e483e';
    ctx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 12, ih + 4);
    ctx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 10);
    ctx.fillStyle = 'rgba(162, 152, 134, 0.28)';
    ctx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 3, ih + 4);
    ctx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 2.5);

    rCtx.fillStyle = '#dcdcdc';
    rCtx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 12, ih + 4);
    rCtx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 10);
    eCtx.fillStyle = '#000000';
    eCtx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 12, ih + 4);
    eCtx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 10);

    // Deep recess top AO & bottom sill dust grime
    const topAO = ctx.createLinearGradient(0, oy + pad, 0, oy + pad + 38);
    topAO.addColorStop(0, 'rgba(6, 6, 6, 0.72)');
    topAO.addColorStop(1, 'rgba(6, 6, 6, 0)');
    ctx.fillStyle = topAO;
    ctx.fillRect(ox + pad, oy + pad, iw, 38);

    const botGrime = ctx.createLinearGradient(0, oy + half - pad - 44, 0, oy + half - pad);
    botGrime.addColorStop(0, 'rgba(20, 18, 14, 0)');
    botGrime.addColorStop(1, 'rgba(16, 14, 11, 0.68)');
    ctx.fillStyle = botGrime;
    ctx.fillRect(ox + pad, oy + half - pad - 44, iw, 44);
  };

  // Canvas Y=0 is top (UV v=1 in Three.js flipY=true):
  // Top-left (0,0) -> Variant 0 (curtains); Top-right (half,0) -> Variant 1 (warm glow)
  // Bot-left (0,half) -> Variant 2 (broken); Bot-right (half,half) -> Variant 3 (shuttered)
  drawSashBase(0, 0, false, false, false);
  drawSashBase(half, 0, true, false, false);
  drawSashBase(0, half, false, true, false);
  drawSashBase(half, half, false, false, true);

  cachedWindowAtlas = {
    map: configureTexture(cCanvas, true, false),
    roughnessMap: configureTexture(rCanvas, false, false),
    emissiveMap: configureTexture(eCanvas, true, false),
  };
  return cachedWindowAtlas;
}

/**
 * 256x256 weathered ribbed corrugated steel panels with rivets, subtle rust, and grime
 * for HQ, FABRIK, FOB, and FORSCHUNG base buildings.
 */
export function createCorrugatedMetalTextures(): GroundTextureSet {
  if (cachedCorrugatedMetal) return cachedCorrugatedMetal;

  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const botGrime = Math.pow(Math.max(0, (v - 0.68) / 0.32), 1.5);
    const panelSeamY = y % 64 < 2 ? 1 : 0;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const rib = Math.sin(u * Math.PI * 32);
      const grain = periodicFbm(u, v, 16, 3, 2111);
      const rustMask = Math.max(0, (periodicFbm(u, v, 6, 3, 2203) - 0.64) * 3.0) + botGrime * 0.42;
      const rust = Math.min(1, rustMask);

      const base = 186 + rib * 24 + (grain - 0.5) * 26 - botGrime * 44 - panelSeamY * 52;
      const r = base + rust * 24;
      const g = base - rust * 18;
      const b = base - rust * 38;

      const idx = (y * size + x) * 4;
      cd[idx] = clampByte(r);
      cd[idx + 1] = clampByte(g);
      cd[idx + 2] = clampByte(b);
      cd[idx + 3] = 255;

      const bv = clampByte(128 + rib * 74 + (grain - 0.5) * 30 - panelSeamY * 68);
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  // Subtle horizontal seam rivets
  for (let py = 64; py <= size; py += 64) {
    for (let rx = 8; rx < size; rx += 16) {
      cCtx.fillStyle = 'rgba(42, 42, 40, 0.55)';
      cCtx.beginPath();
      cCtx.arc(rx, py - 5, 1.5, 0, Math.PI * 2);
      cCtx.fill();
      bCtx.fillStyle = '#dcdcdc';
      bCtx.beginPath();
      bCtx.arc(rx, py - 5, 1.6, 0, Math.PI * 2);
      bCtx.fill();
    }
  }

  cachedCorrugatedMetal = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedCorrugatedMetal;
}

/**
 * 256x256 heavy ripstop military canvas texture with draped ribs, stitched seams,
 * and bottom mud splash for KASERNE & LAZARETT field tents.
 */
export function createCanvasTentTextures(): GroundTextureSet {
  if (cachedCanvasTent) return cachedCanvasTent;

  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const mudSplash = Math.pow(Math.max(0, (v - 0.72) / 0.28), 1.6);
    const fold = Math.sin(v * Math.PI * 8) * 10;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const weave = ((x & 3) === 0 ? 4 : 0) + ((y & 3) === 0 ? 4 : 0);
      const rib = Math.cos(u * Math.PI * 10);
      const drape = Math.pow(Math.abs(rib), 0.7) * 16 - 8;
      const patch = periodicFbm(u, v, 8, 3, 2411);
      const mud = mudSplash * (0.55 + patch * 0.65);

      const base = 198 + drape + fold * 0.35 + (patch - 0.5) * 28 + weave - mud * 78;
      const r = base - mud * 6;
      const g = base - mud * 18;
      const b = base - 8 - mud * 34;

      const idx = (y * size + x) * 4;
      cd[idx] = clampByte(r);
      cd[idx + 1] = clampByte(g);
      cd[idx + 2] = clampByte(b);
      cd[idx + 3] = 255;

      const bv = clampByte(128 + drape * 3.2 + fold * 1.6 + weave * 2.5 + (patch - 0.5) * 24);
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  // Stitched structural seam straps along vertical ribs
  for (let s = 0; s < size; s += 51) {
    cCtx.fillStyle = 'rgba(42, 40, 32, 0.34)';
    cCtx.fillRect(s, 0, 4, size);
    bCtx.fillStyle = '#5c5c5c';
    bCtx.fillRect(s, 0, 4, size);
  }

  cachedCanvasTent = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedCanvasTent;
}

/**
 * 256x256 seamless opaque dappled leaf-cluster detail texture so volumetric tree crowns & bushes
 * show crisp botanical leaf relief while multiplying cleanly with instance colors.
 */
export function createFoliageTexture(): THREE.CanvasTexture {
  if (cachedFoliage) return cachedFoliage;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#96a384';
  ctx.fillRect(0, 0, size, size);

  const rng = mulberry32(6161);
  // Three depth layers: shadowed crevice pockets, mid canopy leaves, sunlit upper tips
  for (let i = 0; i < 850; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const rx = 4 + rng() * 6;
    const ry = 2.5 + rng() * 3.5;
    const ang = rng() * Math.PI * 2;
    const layer = i / 850;
    const col =
      layer < 0.34
        ? 'rgba(58, 68, 46, 0.55)'
        : layer < 0.72
          ? 'rgba(154, 168, 132, 0.65)'
          : 'rgba(222, 224, 182, 0.62)';
    const veinCol = layer < 0.34 ? 'rgba(40, 48, 32, 0.35)' : 'rgba(98, 110, 76, 0.32)';
    for (const ox of [-size, 0, size]) {
      if (px + ox < -14 || px + ox > size + 14) continue;
      for (const oy of [-size, 0, size]) {
        if (py + oy < -14 || py + oy > size + 14) continue;
        ctx.save();
        ctx.translate(px + ox, py + oy);
        ctx.rotate(ang);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        if (layer >= 0.34 && rx > 5.8) {
          ctx.strokeStyle = veinCol;
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(-rx * 0.72, 0);
          ctx.lineTo(rx * 0.72, 0);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  cachedFoliage = configureTexture(canvas, true, true);
  return cachedFoliage;
}

/**
 * 256x256 seamless opaque conifer needle spray texture for sculpted European spruce crowns.
 */
export function createPineFoliageTexture(): THREE.CanvasTexture {
  if (cachedPineFoliage) return cachedPineFoliage;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#6d8467';
  ctx.fillRect(0, 0, size, size);

  const rng = mulberry32(7331);
  ctx.lineCap = 'round';
  for (let i = 0; i < 750; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const len = 7 + rng() * 9;
    const spread = 0.35 + rng() * 0.45;
    const baseAng = Math.PI * 0.5 + (rng() - 0.5) * 0.9;
    const layer = i / 750;
    const col =
      layer < 0.35
        ? 'rgba(42, 58, 40, 0.62)'
        : layer < 0.74
          ? 'rgba(118, 146, 108, 0.70)'
          : 'rgba(178, 198, 152, 0.62)';
    const lw = layer < 0.35 ? 2.4 : layer < 0.74 ? 1.9 : 1.5;

    ctx.strokeStyle = col;
    ctx.lineWidth = lw;
    for (const ox of [-size, 0, size]) {
      if (px + ox < -18 || px + ox > size + 18) continue;
      for (const oy of [-size, 0, size]) {
        if (py + oy < -18 || py + oy > size + 18) continue;
        const x0 = px + ox;
        const y0 = py + oy;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0 + Math.cos(baseAng) * len, y0 + Math.sin(baseAng) * len);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0 + Math.cos(baseAng - spread) * len * 0.86, y0 + Math.sin(baseAng - spread) * len * 0.86);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0 + Math.cos(baseAng + spread) * len * 0.86, y0 + Math.sin(baseAng + spread) * len * 0.86);
        ctx.stroke();
      }
    }
  }

  cachedPineFoliage = configureTexture(canvas, true, true);
  return cachedPineFoliage;
}

/**
 * 256x256 2x2 soft turbulent FBM smoke puff atlas (4 distinct organic billowing clouds).
 * Subtle top-right warm highlight & bottom-left cool shadow baked into RGB for volumetric depth.
 */
export function createSmokeAtlasTexture(): THREE.CanvasTexture {
  if (cachedSmokeAtlas) return cachedSmokeAtlas;

  const size = 256;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let tile = 0; tile < 4; tile++) {
    const tx = (tile % 2) * half;
    const ty = Math.floor(tile / 2) * half;
    const seed = 3100 + tile * 439;
    const rng = mulberry32(seed);
    const lobes = Array.from({ length: 7 }, () => ({
      ox: (rng() - 0.5) * 0.42,
      oy: (rng() - 0.5) * 0.42,
      r: 0.24 + rng() * 0.14,
    }));

    for (let ly = 0; ly < half; ly++) {
      const ny = (ly / (half - 1)) * 2 - 1;
      for (let lx = 0; lx < half; lx++) {
        const nx = (lx / (half - 1)) * 2 - 1;
        const u = lx / half;
        const v = ly / half;

        // Combine soft billowing sub-lobes + domain-warped FBM wisps
        let shape = 0;
        for (let k = 0; k < lobes.length; k++) {
          const lb = lobes[k];
          const dist = Math.hypot(nx - lb.ox, ny - lb.oy) / (lb.r * 2.0);
          shape = Math.max(shape, 1 - dist);
        }
        const radial = Math.max(0, 1 - Math.hypot(nx, ny));
        const base = shape * 0.65 + radial * 0.45;
        const turb = periodicFbm(u, v, 4, 4, seed + 17);
        const rawA = Math.max(0, (base + (turb - 0.5) * 0.52 - 0.22) / 0.68);
        const edgeFade = Math.min(1, radial * 2.6);
        const alpha = Math.min(1, rawA * rawA * (3 - 2 * rawA) * edgeFade);

        // Directional top-right lit / bottom-left shadow shading baked for fake volumetric depth
        const sunDot = Math.max(0, Math.min(1, 0.52 + nx * 0.32 - ny * 0.36 + (turb - 0.5) * 0.28));
        const r = clampByte(172 + sunDot * 80);
        const g = clampByte(170 + sunDot * 78);
        const b = clampByte(168 + sunDot * 72);

        const o = ((ty + ly) * size + (tx + lx)) * 4;
        d[o] = r;
        d[o + 1] = g;
        d[o + 2] = b;
        d[o + 3] = clampByte(alpha * 255);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  cachedSmokeAtlas = configureTexture(canvas, true, false);
  return cachedSmokeAtlas;
}

/**
 * 256x256 2x2 turbulent incandescent explosion / flame puff atlas for additive fireballs.
 */
export function createFireballAtlasTexture(): THREE.CanvasTexture {
  if (cachedFireballAtlas) return cachedFireballAtlas;

  const size = 256;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let tile = 0; tile < 4; tile++) {
    const tx = (tile % 2) * half;
    const ty = Math.floor(tile / 2) * half;
    const seed = 5500 + tile * 511;

    for (let ly = 0; ly < half; ly++) {
      const ny = (ly / (half - 1)) * 2 - 1;
      for (let lx = 0; lx < half; lx++) {
        const nx = (lx / (half - 1)) * 2 - 1;
        const dist = Math.hypot(nx, ny);
        const u = lx / half;
        const v = ly / half;
        const turb = periodicFbm(u, v, 5, 4, seed);
        const heat = Math.max(0, 1 - dist * 1.15 + (turb - 0.5) * 0.65);
        const radial = Math.max(0, 1 - dist);
        const a = Math.min(1, Math.pow(radial, 1.35) * Math.min(1, heat * 1.65));

        // Blackbody-like gradient: dark crimson rim -> roaring orange -> bright yellow-white core
        const t = Math.min(1, heat * 1.2);
        const r = clampByte(t < 0.25 ? t * 4 * 220 : 255);
        const g = clampByte(t < 0.35 ? 0 : t < 0.78 ? ((t - 0.35) / 0.43) * 195 : 195 + ((t - 0.78) / 0.22) * 58);
        const b = clampByte(t < 0.74 ? 0 : ((t - 0.74) / 0.26) * 210);

        const o = ((ty + ly) * size + (tx + lx)) * 4;
        d[o] = r;
        d[o + 1] = g;
        d[o + 2] = b;
        d[o + 3] = clampByte(a * 255);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  cachedFireballAtlas = configureTexture(canvas, true, false);
  return cachedFireballAtlas;
}

/**
 * 128x128 crisp multi-spoke starburst muzzle flash texture.
 */
export function createMuzzleFlashTexture(): THREE.CanvasTexture {
  if (cachedMuzzleFlash) return cachedMuzzleFlash;

  const size = 128;
  const half = size * 0.5;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const core = ctx.createRadialGradient(half, half, 2, half, half, half * 0.92);
  core.addColorStop(0.0, 'rgba(255, 255, 240, 1.0)');
  core.addColorStop(0.18, 'rgba(255, 224, 128, 0.92)');
  core.addColorStop(0.45, 'rgba(255, 136, 36, 0.38)');
  core.addColorStop(1.0, 'rgba(255, 92, 16, 0.0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  // Irregular fiery starburst rays
  const rng = mulberry32(9911);
  ctx.save();
  ctx.translate(half, half);
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * Math.PI * 2 + (rng() - 0.5) * 0.25;
    const len = half * (0.58 + rng() * 0.36);
    const w = 4 + rng() * 5;
    ctx.save();
    ctx.rotate(ang);
    const g = ctx.createLinearGradient(0, 0, len, 0);
    g.addColorStop(0.0, 'rgba(255, 250, 210, 0.9)');
    g.addColorStop(0.5, 'rgba(255, 165, 56, 0.45)');
    g.addColorStop(1.0, 'rgba(255, 96, 16, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, -w * 0.65);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, w * 0.65);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  cachedMuzzleFlash = configureTexture(canvas, true, false);
  return cachedMuzzleFlash;
}

/**
 * 128x128 feathered dusty ground shockwave ring for explosions.
 */
export function createShockwaveTexture(): THREE.CanvasTexture {
  if (cachedShockwave) return cachedShockwave;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const dist = Math.hypot(nx, ny);
      const n = periodicNoise(x / size, y / size, 12, 8111);
      const ring = Math.exp(-Math.pow((dist - 0.72 + (n - 0.5) * 0.06) / 0.14, 2));
      const innerWash = Math.max(0, 1 - dist / 0.72) * 0.16;
      const alpha = Math.min(1, (ring * 0.82 + innerWash) * (dist < 0.98 ? 1 : 0));
      const o = (y * size + x) * 4;
      d[o] = clampByte(218 + (n - 0.5) * 24);
      d[o + 1] = clampByte(198 + (n - 0.5) * 20);
      d[o + 2] = clampByte(162 + (n - 0.5) * 18);
      d[o + 3] = clampByte(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  cachedShockwave = configureTexture(canvas, true, false);
  return cachedShockwave;
}

let cachedSoldierCamo: GroundTextureSet | null = null;
let cachedSoldierHead: THREE.CanvasTexture | null = null;
let cachedBark: GroundTextureSet | null = null;
let cachedLeafBranch: THREE.CanvasTexture | null = null;
let cachedPineBranch: THREE.CanvasTexture | null = null;
let cachedGrassTuft: THREE.CanvasTexture | null = null;

/**
 * 256x256 seamless neutral tactical ripstop fabric with multi-scale camouflage blotches
 * and faint MOLLE webbing/stitch lines so faction colors tint cleanly per side.
 */
export function createSoldierCamoTexture(): GroundTextureSet {
  if (cachedSoldierCamo) return cachedSoldierCamo;

  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const stitchRow = y % 32 < 2 ? 1 : 0;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Ripstop grid weave
      const rip = ((x & 7) === 0 || (y & 7) === 0 ? 12 : 0) + ((x & 1) === (y & 1) ? 4 : -4);
      const blobA = periodicFbm(u, v, 6, 3, 4111);
      const blobB = periodicFbm(u + 0.37, v + 0.19, 10, 3, 4219);
      const fine = periodicNoise(u, v, 48, 4337);

      // Neutral mid-high base (188..242) so faction material/instance colors stay vivid
      let lum = 208 + (fine - 0.5) * 18 + rip;
      if (blobA > 0.60) lum -= 46;
      else if (blobA < 0.34) lum += 22;
      if (blobB > 0.66) lum -= 32;
      else if (blobB < 0.28) lum -= 18;
      if (stitchRow && (x & 7) < 5) lum -= 26;

      const o = (y * size + x) * 4;
      cd[o] = clampByte(lum + 3);
      cd[o + 1] = clampByte(lum + 1);
      cd[o + 2] = clampByte(lum - 5);
      cd[o + 3] = 255;

      const bv = clampByte(128 + rip * 2.5 + (fine - 0.5) * 34 - stitchRow * 38 + (blobA - 0.5) * 20);
      bd[o] = bv;
      bd[o + 1] = bv;
      bd[o + 2] = bv;
      bd[o + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  cachedSoldierCamo = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedSoldierCamo;
}

/**
 * 128x128 tactical infantry head wrap: dark balaclava, weathered skin brow/nose band,
 * and dark anti-glare ballistic goggles with subtle lens sheen.
 */
export function createSoldierHeadTexture(): THREE.CanvasTexture {
  if (cachedSoldierHead) return cachedSoldierHead;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Base dark tactical balaclava
  ctx.fillStyle = '#3c4039';
  ctx.fillRect(0, 0, size, size);

  // Subtle fabric noise
  const rng = mulberry32(3031);
  for (let i = 0; i < 320; i++) {
    ctx.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.09)';
    ctx.fillRect(rng() * size, rng() * size, 3, 2);
  }

  // Exposed weathered skin band across front face (SphereGeometry UV wraps u=0..1, v=0 top..1 bottom)
  ctx.fillStyle = '#a98566';
  ctx.fillRect(size * 0.14, size * 0.34, size * 0.24, size * 0.26);
  ctx.fillRect(size * 0.62, size * 0.34, size * 0.24, size * 0.26);
  ctx.fillStyle = '#997556';
  ctx.fillRect(size * 0.20, size * 0.34, size * 0.12, size * 0.22);

  // Dark olive elastic goggle strap wrapping around head
  ctx.fillStyle = '#252822';
  ctx.fillRect(0, size * 0.36, size, size * 0.12);

  // Front ballistic goggles frame + tinted smoky lenses (centered near u=0.25/0.75 on Three.js sphere front)
  for (const gx of [size * 0.16, size * 0.64]) {
    ctx.fillStyle = '#1c1f1c';
    ctx.fillRect(gx, size * 0.33, size * 0.22, size * 0.16);
    const lGrad = ctx.createLinearGradient(gx, size * 0.35, gx, size * 0.47);
    lGrad.addColorStop(0.0, '#465864');
    lGrad.addColorStop(0.45, '#192228');
    lGrad.addColorStop(1.0, '#0d1216');
    ctx.fillStyle = lGrad;
    ctx.fillRect(gx + 3, size * 0.35, size * 0.22 - 6, size * 0.12);
    // Subtle diagonal glare
    ctx.fillStyle = 'rgba(180, 206, 224, 0.28)';
    ctx.fillRect(gx + 5, size * 0.36, 7, 3);
  }

  // Chin guard darker seam
  ctx.fillStyle = 'rgba(20, 22, 18, 0.45)';
  ctx.fillRect(0, size * 0.62, size, size * 0.38);

  cachedSoldierHead = configureTexture(canvas, true, true);
  return cachedSoldierHead;
}

/**
 * 256x256 seamless deeply fissured dark oak/spruce tree bark texture + bump relief.
 */
export function createBarkTextures(): GroundTextureSet {
  if (cachedBark) return cachedBark;

  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Vertical bark ridges broken by organic horizontal cracks
      const warp = (periodicFbm(u, v, 6, 3, 5111) - 0.5) * 0.12;
      const ridge = Math.sin((u + warp) * Math.PI * 22);
      const ridgeFine = periodicFbm(u * 1.0, v * 0.25, 16, 3, 5227);
      const fissure = Math.max(0, -ridge) * (0.45 + ridgeFine * 0.55);
      const moss = Math.max(0, (periodicFbm(u, v, 8, 3, 5333) - 0.64) * 2.8) * Math.max(0, 1 - v * 0.7);

      const base = 76 + ridge * 18 + (ridgeFine - 0.5) * 28 - fissure * 34;
      const r = base + 8 - moss * 14;
      const g = base + moss * 20;
      const b = base - 10 - moss * 16;

      const o = (y * size + x) * 4;
      cd[o] = clampByte(r);
      cd[o + 1] = clampByte(g);
      cd[o + 2] = clampByte(b);
      cd[o + 3] = 255;

      const bv = clampByte(132 + ridge * 58 + (ridgeFine - 0.5) * 60 - fissure * 74);
      bd[o] = bv;
      bd[o + 1] = bv;
      bd[o + 2] = bv;
      bd[o + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const nCanvas = document.createElement('canvas');
  nCanvas.width = size;
  nCanvas.height = size;
  writeSobelNormalMap(bImg.data, size, nCanvas, 1.85);

  cachedBark = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
    normalMap: configureTexture(nCanvas, false, true),
  };
  return cachedBark;
}

let cachedBirchBark: GroundTextureSet | null = null;

/**
 * 256x256 seamless European silver-birch bark (creamy white peeling bark with dark horizontal lenticels + fissures).
 */
export function createBirchBarkTextures(): GroundTextureSet {
  if (cachedBirchBark) return cachedBirchBark;

  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const baseDark = Math.pow(Math.max(0, (v - 0.72) / 0.28), 1.4);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 5, 3, 6101);
      const streak = periodicNoise(u * 0.5, v * 1.0, 28, 6203);
      const fine = periodicNoise(u, v, 64, 6301);
      const lenticel = streak > 0.78 ? Math.min(1, (streak - 0.78) * 7.5) : 0;

      const whiteBase = 196 + (macro - 0.5) * 32 + (fine - 0.5) * 18;
      const dark = Math.min(1, lenticel * 0.72 + baseDark * 0.78);
      const r = whiteBase * (1 - dark) + 42 * dark;
      const g = (whiteBase - 3) * (1 - dark) + 39 * dark;
      const b = (whiteBase - 11) * (1 - dark) + 34 * dark;

      const o = (y * size + x) * 4;
      cd[o] = clampByte(r);
      cd[o + 1] = clampByte(g);
      cd[o + 2] = clampByte(b);
      cd[o + 3] = 255;

      const bv = clampByte(142 + (fine - 0.5) * 36 - lenticel * 64 - baseDark * 52);
      bd[o] = bv;
      bd[o + 1] = bv;
      bd[o + 2] = bv;
      bd[o + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const nCanvas = document.createElement('canvas');
  nCanvas.width = size;
  nCanvas.height = size;
  writeSobelNormalMap(bImg.data, size, nCanvas, 1.55);

  cachedBirchBark = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
    normalMap: configureTexture(nCanvas, false, true),
  };
  return cachedBirchBark;
}

function loadBotanicalAtlasTexture(url: string, fallbackTex: THREE.CanvasTexture): THREE.Texture {
  const tex = new THREE.Texture(fallbackTex.image as HTMLCanvasElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = currentMaxAnisotropy;
  tex.needsUpdate = true;
  registeredAnisoTextures.add(tex);

  const img = new Image();
  img.onload = () => {
    tex.image = img;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = currentMaxAnisotropy;
    tex.needsUpdate = true;
  };
  img.src = url;
  return tex;
}

/**
 * Loads the 4 crisp 1024px RGBA botanical foliage atlases (`leaf_oak.png`, `leaf_birch.png`,
 * `leaf_spruce.png`, `grass_tuft.png`) with baked 16px RGB edge dilation (alpha bleed),
 * mipmap trilinear filtering, ClampToEdgeWrapping, and dynamic GPU anisotropy.
 */
export function createBotanicalFoliageTextures(): BotanicalFoliageTextureSet {
  if (cachedBotanicalFoliage) return cachedBotanicalFoliage;

  cachedBotanicalFoliage = {
    oak: loadBotanicalAtlasTexture(FOLIAGE_ASSETS.leaf_oak, createLeafBranchTexture()),
    birch: loadBotanicalAtlasTexture(FOLIAGE_ASSETS.leaf_birch, createLeafBranchTexture()),
    spruce: loadBotanicalAtlasTexture(FOLIAGE_ASSETS.leaf_spruce, createPineBranchTexture()),
    grass: loadBotanicalAtlasTexture(FOLIAGE_ASSETS.grass_tuft, createGrassTuftTexture()),
  };
  return cachedBotanicalFoliage;
}

/**
 * 256x256 RGBA alpha-cutout deciduous twig-and-leaf cluster for realistic broadleaf trees & bushes.
 * Painted near neutral warm-bright olive/sage so instance colors tint oak, birch, and autumn russet cleanly.
 */
export function createLeafBranchTexture(): THREE.CanvasTexture {
  if (cachedLeafBranch) return cachedLeafBranch;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = mulberry32(7177);

  // Dense solid interior leaf-mass blobs so mipmaps never erode crowns into hollow rings
  for (let i = 0; i < 38; i++) {
    const a = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * 66;
    const bx = size * 0.5 + Math.cos(a) * rad * 1.04;
    const by = size * 0.48 + Math.sin(a) * rad * 0.94;
    const br = 18 + rng() * 14;
    const gShift = rng();
    const rr = clampByte(74 + gShift * 18);
    const gg = clampByte(88 + gShift * 20);
    const bb = clampByte(52 + gShift * 12);
    ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, 1.0)`;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
  }

  // Forked woody twigs radiating from lower-center
  ctx.lineCap = 'round';
  const drawTwig = (x: number, y: number, ang: number, len: number, width: number, depth: number) => {
    const ex = x + Math.cos(ang) * len;
    const ey = y + Math.sin(ang) * len;
    ctx.strokeStyle = depth === 0 ? 'rgba(62, 48, 34, 0.96)' : 'rgba(76, 60, 40, 0.94)';
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    if (depth < 2) {
      drawTwig(ex, ey, ang - 0.42 - rng() * 0.25, len * 0.68, width * 0.65, depth + 1);
      drawTwig(ex, ey, ang + 0.40 + rng() * 0.25, len * 0.68, width * 0.65, depth + 1);
    }
  };
  drawTwig(size * 0.5, size * 0.88, -Math.PI * 0.5, 58, 7, 0);
  drawTwig(size * 0.5, size * 0.72, -Math.PI * 0.78, 48, 4.5, 1);
  drawTwig(size * 0.5, size * 0.72, -Math.PI * 0.22, 48, 4.5, 1);

  // ~165 crisp overlapping serrated oval leaves radiating to r=104px for lush jagged crown edges
  for (let i = 0; i < 165; i++) {
    const angR = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * 104;
    const lx = size * 0.5 + Math.cos(angR) * rad * 1.02;
    const ly = size * 0.48 + Math.sin(angR) * rad * 0.96;
    const leafLen = 20 + rng() * 18;
    const leafW = leafLen * (0.52 + rng() * 0.16);
    const rot = Math.atan2(ly - size * 0.72, lx - size * 0.5) + (rng() - 0.5) * 1.15;

    const distNorm = Math.hypot(lx - size * 0.5, ly - size * 0.46) / 108;
    const shade = 0.56 + distNorm * 0.44 + (rng() - 0.5) * 0.22;
    const rr = clampByte(188 * shade);
    const gg = clampByte(204 * shade);
    const bb = clampByte(152 * shade);

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);
    ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.5, 0);
    ctx.quadraticCurveTo(-leafLen * 0.08, -leafW * 0.72, leafLen * 0.5, 0);
    ctx.quadraticCurveTo(-leafLen * 0.08, leafW * 0.72, -leafLen * 0.5, 0);
    ctx.closePath();
    ctx.fill();

    // Subtle central vein
    ctx.strokeStyle = `rgba(${clampByte(rr * 0.72)},${clampByte(gg * 0.74)},${clampByte(bb * 0.68)},0.52)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.42, 0);
    ctx.lineTo(leafLen * 0.36, 0);
    ctx.stroke();
    ctx.restore();
  }

  cachedLeafBranch = configureTexture(canvas, true, false);
  return cachedLeafBranch;
}

/**
 * 256x256 RGBA alpha-cutout European spruce/pine bough cluster with dense frond core & thick needle fans.
 */
export function createPineBranchTexture(): THREE.CanvasTexture {
  if (cachedPineBranch) return cachedPineBranch;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = mulberry32(8287);
  ctx.lineCap = 'round';

  // Solid dark spruce-green fan core beneath needles so tiers never turn transparent/spiky in mipmaps
  for (let tier = 0; tier < 8; tier++) {
    const t = tier / 7;
    const by = size * (0.88 - t * 0.66);
    const span = (1 - t * 0.52) * 102;
    const frondH = 26 + (1 - t) * 20;
    ctx.fillStyle = `rgba(${clampByte(42 + t * 14)}, ${clampByte(66 + t * 18)}, ${clampByte(42 + t * 12)}, 1.0)`;
    ctx.beginPath();
    ctx.moveTo(size * 0.5, by - frondH * 0.85);
    ctx.quadraticCurveTo(size * 0.5 + span * 0.62, by - frondH * 0.4, size * 0.5 + span, by + 6);
    ctx.lineTo(size * 0.5 + span * 0.45, by + frondH * 0.34);
    ctx.lineTo(size * 0.5, by + frondH * 0.16);
    ctx.lineTo(size * 0.5 - span * 0.45, by + frondH * 0.34);
    ctx.lineTo(size * 0.5 - span, by + 6);
    ctx.quadraticCurveTo(size * 0.5 - span * 0.62, by - frondH * 0.4, size * 0.5, by - frondH * 0.85);
    ctx.closePath();
    ctx.fill();
  }

  // Central woody stem running vertically
  ctx.strokeStyle = 'rgba(56, 44, 30, 0.98)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.94);
  ctx.lineTo(size * 0.5, size * 0.12);
  ctx.stroke();

  // Thick overlapping drooping conifer sub-branches & dense needle clusters
  for (let tier = 0; tier < 8; tier++) {
    const t = tier / 7;
    const by = size * (0.87 - t * 0.68);
    const span = (1 - t * 0.54) * 102;
    for (const side of [-1, 1]) {
      const tipX = size * 0.5 + side * span;
      const tipY = by - 10 - (1 - t) * 10;
      ctx.strokeStyle = 'rgba(54, 42, 28, 0.96)';
      ctx.lineWidth = 4 * (1 - t * 0.4);
      ctx.beginPath();
      ctx.moveTo(size * 0.5, by);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();

      const steps = 20;
      for (let s = 1; s <= steps; s++) {
        const u = s / steps;
        const nx = size * 0.5 + (tipX - size * 0.5) * u;
        const ny = by + (tipY - by) * u;
        const nLen = (18 + (1 - u) * 18) * (0.76 + rng() * 0.44);
        for (const nSide of [-1, 1]) {
          const baseAng = Math.atan2(tipY - by, tipX - size * 0.5);
          const nAng = baseAng + nSide * (0.58 + rng() * 0.42);
          const shade = 0.56 + u * 0.38 + t * 0.18 + (rng() - 0.5) * 0.16;
          ctx.strokeStyle = `rgb(${clampByte(126 * shade)},${clampByte(172 * shade)},${clampByte(118 * shade)})`;
          ctx.lineWidth = 5.4;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
          ctx.lineTo(nx + Math.cos(nAng) * nLen, ny + Math.sin(nAng) * nLen);
          ctx.stroke();
        }
      }
    }
  }

  // Dense crown tip tuft
  for (let i = 0; i < 24; i++) {
    const a = -Math.PI * 0.5 + (rng() - 0.5) * 1.3;
    const len = 20 + rng() * 26;
    ctx.strokeStyle = `rgb(${clampByte(132 + rng() * 42)},${clampByte(176 + rng() * 38)},${clampByte(122 + rng() * 36)})`;
    ctx.lineWidth = 4.8;
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.22);
    ctx.lineTo(size * 0.5 + Math.cos(a) * len, size * 0.22 + Math.sin(a) * len);
    ctx.stroke();
  }

  cachedPineBranch = configureTexture(canvas, true, false);
  return cachedPineBranch;
}

/**
 * 128x128 RGBA alpha-cutout autumn meadow grass tuft with warm meadow-matched roots & sunlit straw tips.
 */
export function createGrassTuftTexture(): THREE.CanvasTexture {
  if (cachedGrassTuft) return cachedGrassTuft;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = mulberry32(9391);
  for (let i = 0; i < 36; i++) {
    const bx = size * (0.12 + rng() * 0.76);
    const by = size;
    const h = size * (0.4 + rng() * 0.54);
    const lean = (bx - size * 0.5) * 0.6 + (rng() - 0.5) * 28;
    const w = 4.5 + rng() * 3.5;

    const grad = ctx.createLinearGradient(bx, by, bx + lean, by - h);
    const isDry = rng() < 0.36;
    if (isDry) {
      grad.addColorStop(0.0, 'rgba(92, 82, 52, 1.0)');
      grad.addColorStop(0.55, 'rgba(148, 136, 86, 1.0)');
      grad.addColorStop(1.0, 'rgba(194, 182, 126, 1.0)');
    } else {
      grad.addColorStop(0.0, 'rgba(74, 82, 50, 1.0)');
      grad.addColorStop(0.55, 'rgba(122, 134, 78, 1.0)');
      grad.addColorStop(1.0, 'rgba(176, 178, 114, 1.0)');
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(bx - w * 0.5, by);
    ctx.quadraticCurveTo(bx + lean * 0.35 - w * 0.3, by - h * 0.55, bx + lean, by - h);
    ctx.quadraticCurveTo(bx + lean * 0.35 + w * 0.3, by - h * 0.55, bx + w * 0.5, by);
    ctx.closePath();
    ctx.fill();
  }

  cachedGrassTuft = configureTexture(canvas, true, false);
  return cachedGrassTuft;
}

/** Crisp canvas emblem for medic tents and infantry medic backpacks. */
export function createRedCrossTexture(): THREE.CanvasTexture {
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


