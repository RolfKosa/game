import * as THREE from 'three';
import {
  CLOUD_SHADOW_URL,
  DECAL_ATLAS_URL,
  FOLIAGE_ASSETS,
  loadBinaryAsset,
  PBR_TEXTURE_ASSETS,
  type PbrTextureKey,
} from '../assets/manifest';

let currentMaxAnisotropy = 8;
const registeredAnisoTextures = new Set<THREE.Texture>();

/**
 * Updates anisotropy dynamically across all cached terrain, road, architecture, and foliage
 * textures (`8` on AAA, `4` Standard, `2` Kompakt).
 */
export function setTextureMaxAnisotropy(n: number): void {
  const clamped = Math.max(1, Math.min(16, Math.floor(n)));
  currentMaxAnisotropy = clamped;
  for (const tex of registeredAnisoTextures) {
    if (tex.anisotropy !== clamped) {
      tex.anisotropy = clamped;
      // Never bump version while image is not yet decoded (keeps isDefaultTexture=true for async createTexture!)
      if (tex.image) {
        tex.needsUpdate = true;
      }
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

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function makePlaceholderCanvas(rgba: [number, number, number, number]): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(2, 2);
    for (let i = 0; i < 4; i++) {
      img.data[i * 4] = rgba[0];
      img.data[i * 4 + 1] = rgba[1];
      img.data[i * 4 + 2] = rgba[2];
      img.data[i * 4 + 3] = rgba[3];
    }
    ctx.putImageData(img, 0, 0);
  }
  return canvas;
}

function guessMimeType(url: string): string {
  if (url.startsWith('data:')) {
    const semi = url.indexOf(';');
    const comma = url.indexOf(',');
    const end = semi !== -1 && semi < comma ? semi : comma;
    if (end > 5) return url.slice(5, end);
  }
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}

function configureTexture(canvas: HTMLCanvasElement, isColor: boolean, repeat = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = currentMaxAnisotropy;
  tex.userData.sharedTexture = true;
  tex.needsUpdate = true;
  registeredAnisoTextures.add(tex);
  return tex;
}

export interface LoadTextureOptions {
  repeat?: boolean;
  flipY?: boolean;
  mipmaps?: boolean;
  channel?: number;
  placeholderRgba?: [number, number, number, number];
  onDecoded?: (image: ImageBitmap | HTMLImageElement, tex: THREE.Texture) => void;
}

const decodedImageCache = new Map<string, Promise<ImageBitmap | HTMLImageElement>>();

/**
 * Decodes a texture asset once via `loadBinaryAsset` + `createImageBitmap(new Blob(...))`
 * (safe on `scarpline://`, HTTP, and `data:` singlefile URIs) with `new Image()` fallback.
 */
export function loadImageAsset(url: string, isSrgb: boolean): Promise<ImageBitmap | HTMLImageElement> {
  const cacheKey = `${isSrgb ? 'srgb' : 'lin'}|${url}`;
  const existing = decodedImageCache.get(cacheKey);
  if (existing) return existing;

  const promise = (async (): Promise<ImageBitmap | HTMLImageElement> => {
    const buffer = await loadBinaryAsset(url);
    const mime = guessMimeType(url);
    const blob = new Blob([buffer], { type: mime });

    if (typeof createImageBitmap === 'function') {
      try {
        const opts: ImageBitmapOptions = isSrgb
          ? { premultiplyAlpha: 'none' }
          : { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
        return await createImageBitmap(blob, opts);
      } catch {
        // Fallback to HTMLImageElement below
      }
    }

    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      const objUrl = URL.createObjectURL(blob);
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        // Last-resort direct URL attempt (handles environments blocking blob: URLs)
        const direct = new Image();
        direct.onload = () => resolve(direct);
        direct.onerror = () => reject(new Error(`Failed to decode image asset: ${url}`));
        direct.src = url;
      };
      img.src = objUrl;
    });
  })();

  decodedImageCache.set(cacheKey, promise);
  return promise;
}

/**
 * Loads a pre-baked image texture asynchronously via `loadBinaryAsset` + `createImageBitmap`.
 * Uses Three.js `0.180.0`'s official async-update flow (`version === 0` with no image until
 * decode completes) so WebGL2/WebGPU NEVER allocate immutable `texStorage2D(2,2)` and overflow
 * with `GL_INVALID_VALUE` when the real `1024×1024` / `512×512` bitmap arrives.
 */
export function loadTextureFromUrl(
  url: string,
  isSrgb: boolean,
  opts: LoadTextureOptions = {}
): THREE.Texture {
  const repeat = opts.repeat !== false;
  const tex = new THREE.Texture();
  tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.flipY = opts.flipY ?? true;
  tex.generateMipmaps = opts.mipmaps ?? true;
  tex.minFilter = tex.generateMipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = currentMaxAnisotropy;
  tex.userData.sharedTexture = true;
  if (opts.channel !== undefined) tex.channel = opts.channel;
  registeredAnisoTextures.add(tex);

  let decodedImage: ImageBitmap | HTMLImageElement | null = null;
  const earlyClones: THREE.Texture[] = [];
  const origClone = tex.clone.bind(tex);
  tex.clone = () => {
    const c = origClone();
    c.colorSpace = tex.colorSpace;
    c.flipY = tex.flipY;
    c.channel = tex.channel;
    c.anisotropy = currentMaxAnisotropy;
    c.userData.sharedTexture = true;
    registeredAnisoTextures.add(c);
    if (decodedImage) {
      c.image = decodedImage;
      c.needsUpdate = true;
    } else {
      earlyClones.push(c);
    }
    return c;
  };

  loadImageAsset(url, isSrgb)
    .then((image) => {
      decodedImage = image;
      tex.image = image;
      tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = currentMaxAnisotropy;
      tex.needsUpdate = true;
      for (const c of earlyClones) {
        c.image = image;
        c.colorSpace = tex.colorSpace;
        c.anisotropy = currentMaxAnisotropy;
        c.needsUpdate = true;
      }
      earlyClones.length = 0;
      opts.onDecoded?.(image, tex);
    })
    .catch((err) => {
      console.warn('[textures] Failed to load texture asset:', url, err);
    });

  return tex;
}

export interface PbrLoadedTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  /** Shared packed ORM map (R=AO, G=Roughness, B=Metalness) bound to channel 0 (zero extra VRAM). */
  ormMap: THREE.Texture;
  aoMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  metalnessMap: THREE.Texture;
  /** Compatibility alias pointing to `ormMap` (no Sobel CPU map allocated). */
  bumpMap: THREE.Texture;
}

export interface GroundTextureSet {
  map: THREE.Texture;
  bumpMap: THREE.Texture;
  normalMap?: THREE.Texture;
  roughnessMap?: THREE.Texture;
  aoMap?: THREE.Texture;
  metalnessMap?: THREE.Texture;
  ormMap?: THREE.Texture;
}

export interface RoadTextureSet {
  map: THREE.Texture;
  bumpMap: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  aoMap: THREE.Texture;
  metalnessMap: THREE.Texture;
  ormMap: THREE.Texture;
}

export interface BuildingWallTextureSet {
  plasterMap: THREE.Texture;
  plasterNormalMap: THREE.Texture;
  plasterRoughnessMap: THREE.Texture;
  plasterAoMap: THREE.Texture;
  plasterMetalnessMap: THREE.Texture;
  brickMap: THREE.Texture;
  brickNormalMap: THREE.Texture;
  brickRoughnessMap: THREE.Texture;
  brickAoMap: THREE.Texture;
  brickMetalnessMap: THREE.Texture;
  timberMap: THREE.Texture;
  timberNormalMap: THREE.Texture;
  timberRoughnessMap: THREE.Texture;
  timberAoMap: THREE.Texture;
  timberMetalnessMap: THREE.Texture;
  bumpMap: THREE.Texture;
  normalMap: THREE.Texture;
}

export interface RoofTextureSet {
  map: THREE.Texture;
  bumpMap: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  aoMap: THREE.Texture;
  metalnessMap: THREE.Texture;
  ormMap: THREE.Texture;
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

const FALLBACK_ALBEDO_RGBA: Record<PbrTextureKey, [number, number, number, number]> = {
  ground_grass_mud: [118, 126, 92, 255],
  ground_field: [108, 92, 70, 255],
  ground_forest: [88, 92, 66, 255],
  ground_gravel: [130, 124, 114, 255],
  road_asphalt: [72, 74, 76, 255],
  cobblestone: [122, 118, 110, 255],
  wall_brick: [150, 102, 86, 255],
  wall_eastern: [196, 188, 168, 255],
  wall_timber: [98, 82, 64, 255],
  roof_tiles: [132, 88, 72, 255],
  concrete_weathered: [138, 134, 126, 255],
};

const pbrSetCache = new Map<PbrTextureKey, PbrLoadedTextureSet>();

/**
 * Loads a pre-baked CC0 Poly Haven PBR texture triple (`_albedo.webp` sRGB, lossless OpenGL
 * `_normal.png`, lossless `_orm.png` with R=AO, G=Roughness, B=Metalness on `channel=0`).
 * `aoMap`, `roughnessMap`, and `metalnessMap` reference the single `_orm.png` texture instance
 * to consume zero extra VRAM.
 */
export function loadPbrTextureSet(key: PbrTextureKey, repeat = true): PbrLoadedTextureSet {
  const cached = pbrSetCache.get(key);
  if (cached) return cached;

  const urls = PBR_TEXTURE_ASSETS[key];
  const map = loadTextureFromUrl(urls.albedo, true, {
    repeat,
    placeholderRgba: FALLBACK_ALBEDO_RGBA[key],
  });
  const normalMap = loadTextureFromUrl(urls.normal, false, {
    repeat,
    placeholderRgba: [128, 128, 255, 255],
  });
  // Single ORM texture: R=AO (1.0 default), G=Roughness (0.82 default), B=Metalness (0.0 dielectric default)
  const ormMap = loadTextureFromUrl(urls.orm, false, {
    repeat,
    channel: 0,
    placeholderRgba: [255, 210, 0, 255],
  });

  const set: PbrLoadedTextureSet = {
    map,
    normalMap,
    ormMap,
    aoMap: ormMap,
    roughnessMap: ormMap,
    metalnessMap: ormMap,
    bumpMap: ormMap,
  };
  pbrSetCache.set(key, set);
  return set;
}

let cachedWall: BuildingWallTextureSet | null = null;
let cachedWoodSandbag: WoodSandbagTextureSet | null = null;
let cachedCorrugatedMetal: GroundTextureSet | null = null;
let cachedCanvasTent: GroundTextureSet | null = null;
let cachedSmokeAtlas: THREE.CanvasTexture | null = null;
let cachedFireballAtlas: THREE.CanvasTexture | null = null;
let cachedMuzzleFlash: THREE.CanvasTexture | null = null;
let cachedShockwave: THREE.CanvasTexture | null = null;
let cachedCrater: THREE.CanvasTexture | null = null;
let cachedContactShadow: THREE.CanvasTexture | null = null;
let cachedWindow: THREE.CanvasTexture | null = null;
let cachedWindowAtlas: WindowAtlasTextureSet | null = null;
let cachedBotanicalFoliage: BotanicalFoliageTextureSet | null = null;
let cachedCloudShadow: THREE.Texture | null = null;
let cachedDecalAtlas: THREE.Texture | null = null;
let cachedSoldierCamo: GroundTextureSet | null = null;
let cachedSoldierHead: THREE.CanvasTexture | null = null;
let cachedBark: GroundTextureSet | null = null;
let cachedBirchBark: GroundTextureSet | null = null;
let cachedLeafBranch: THREE.CanvasTexture | null = null;
let cachedPineBranch: THREE.CanvasTexture | null = null;
let cachedGrassTuft: THREE.CanvasTexture | null = null;
let cachedFoliage: THREE.CanvasTexture | null = null;
let cachedPineFoliage: THREE.CanvasTexture | null = null;

export function createGroundTextures(): GroundTextureSet {
  return loadPbrTextureSet('ground_grass_mud', true);
}

export function createFieldTextures(): GroundTextureSet {
  return loadPbrTextureSet('ground_field', true);
}

export function createForestTextures(): GroundTextureSet {
  return loadPbrTextureSet('ground_forest', true);
}

export function createGravelTextures(): GroundTextureSet {
  return loadPbrTextureSet('ground_gravel', true);
}

export function createCobblestoneTextures(): GroundTextureSet {
  return loadPbrTextureSet('cobblestone', true);
}

export function createConcretePadTextures(): GroundTextureSet {
  return loadPbrTextureSet('concrete_weathered', true);
}

export function createRoadTextures(): RoadTextureSet {
  return loadPbrTextureSet('road_asphalt', true);
}

export function createRoofTexture(): RoofTextureSet {
  return loadPbrTextureSet('roof_tiles', true);
}

export function createBuildingWallTextures(): BuildingWallTextureSet {
  if (cachedWall) return cachedWall;
  const plaster = loadPbrTextureSet('wall_eastern', true);
  const brick = loadPbrTextureSet('wall_brick', true);
  const timber = loadPbrTextureSet('wall_timber', true);

  cachedWall = {
    plasterMap: plaster.map,
    plasterNormalMap: plaster.normalMap,
    plasterRoughnessMap: plaster.roughnessMap,
    plasterAoMap: plaster.aoMap,
    plasterMetalnessMap: plaster.metalnessMap,
    brickMap: brick.map,
    brickNormalMap: brick.normalMap,
    brickRoughnessMap: brick.roughnessMap,
    brickAoMap: brick.aoMap,
    brickMetalnessMap: brick.metalnessMap,
    timberMap: timber.map,
    timberNormalMap: timber.normalMap,
    timberRoughnessMap: timber.roughnessMap,
    timberAoMap: timber.aoMap,
    timberMetalnessMap: timber.metalnessMap,
    bumpMap: plaster.ormMap,
    normalMap: plaster.normalMap,
  };
  return cachedWall;
}

export function createCloudShadowTexture(): THREE.Texture {
  if (cachedCloudShadow) return cachedCloudShadow;
  cachedCloudShadow = loadTextureFromUrl(CLOUD_SHADOW_URL, false, {
    repeat: true,
    placeholderRgba: [255, 255, 255, 255],
  });
  return cachedCloudShadow;
}

export function createDecalAtlasTexture(): THREE.Texture {
  if (cachedDecalAtlas) return cachedDecalAtlas;
  cachedDecalAtlas = loadTextureFromUrl(DECAL_ATLAS_URL, true, {
    repeat: false,
    placeholderRgba: [0, 0, 0, 0],
  });
  return cachedDecalAtlas;
}

/**
 * Loads the 4 crisp WebP RGBA botanical foliage atlases (`leaf_oak.webp`, `leaf_birch.webp`,
 * `leaf_spruce.webp`, `grass_tuft.webp`) with zero synchronous startup canvas baking.
 */
export function createBotanicalFoliageTextures(): BotanicalFoliageTextureSet {
  if (cachedBotanicalFoliage) return cachedBotanicalFoliage;

  cachedBotanicalFoliage = {
    oak: loadTextureFromUrl(FOLIAGE_ASSETS.leaf_oak, true, {
      repeat: false,
      placeholderRgba: [86, 102, 62, 0],
    }),
    birch: loadTextureFromUrl(FOLIAGE_ASSETS.leaf_birch, true, {
      repeat: false,
      placeholderRgba: [132, 134, 72, 0],
    }),
    spruce: loadTextureFromUrl(FOLIAGE_ASSETS.leaf_spruce, true, {
      repeat: false,
      placeholderRgba: [62, 86, 62, 0],
    }),
    grass: loadTextureFromUrl(FOLIAGE_ASSETS.grass_tuft, true, {
      repeat: false,
      placeholderRgba: [110, 118, 72, 0],
    }),
  };
  return cachedBotanicalFoliage;
}

/**
 * 256×256 lightweight rough trench timber planks & woven burlap sandbags fallback.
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

    for (let g = 0; g < 14; g++) {
      const gy = py + rng() * ph;
      wCtx.strokeStyle = rng() > 0.45 ? 'rgba(62, 46, 30, 0.34)' : 'rgba(182, 152, 114, 0.22)';
      wCtx.lineWidth = 0.8 + rng() * 1.4;
      wCtx.beginPath();
      wCtx.moveTo(0, gy);
      wCtx.bezierCurveTo(size * 0.33, gy + (rng() - 0.5) * 6, size * 0.66, gy + (rng() - 0.5) * 6, size, gy);
      wCtx.stroke();
    }
    wCtx.fillStyle = 'rgba(32, 24, 16, 0.72)';
    wCtx.fillRect(0, py, size, 3);
  }

  for (let i = 0; i < 160; i++) {
    wCtx.fillStyle = 'rgba(54, 44, 30, 0.24)';
    wCtx.fillRect(rng() * size, rng() * size, 2 + rng() * 5, 1 + rng() * 3);
  }

  const sCanvas = document.createElement('canvas');
  sCanvas.width = size;
  sCanvas.height = size;
  const sCtx = sCanvas.getContext('2d')!;
  sCtx.fillStyle = '#bfb192';
  sCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < size; i += 4) {
    sCtx.fillStyle = i % 8 === 0 ? 'rgba(72, 62, 42, 0.16)' : 'rgba(225, 214, 186, 0.16)';
    sCtx.fillRect(i, 0, 2, size);
    sCtx.fillRect(0, i, size, 2);
  }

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
 * 256×256 feathered charred crater decal fallback with soft transparent edge.
 */
export function createCraterDecalTexture(): THREE.CanvasTexture {
  if (cachedCrater) return cachedCrater;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const grad = ctx.createRadialGradient(half, half, 4, half, half, half * 0.96);
  grad.addColorStop(0.0, 'rgba(12, 10, 9, 0.95)');
  grad.addColorStop(0.28, 'rgba(24, 19, 15, 0.88)');
  grad.addColorStop(0.54, 'rgba(54, 41, 28, 0.72)');
  grad.addColorStop(0.76, 'rgba(66, 53, 36, 0.36)');
  grad.addColorStop(1.0, 'rgba(60, 48, 34, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const rng = mulberry32(8080);
  for (let i = 0; i < 36; i++) {
    const ang = rng() * Math.PI * 2;
    const r0 = 12 + rng() * 24;
    const r1 = 56 + rng() * 62;
    const lg = ctx.createLinearGradient(
      half + Math.cos(ang) * r0,
      half + Math.sin(ang) * r0,
      half + Math.cos(ang) * r1,
      half + Math.sin(ang) * r1
    );
    lg.addColorStop(0, rng() > 0.35 ? 'rgba(16, 13, 10, 0.45)' : 'rgba(68, 52, 34, 0.34)');
    lg.addColorStop(1, 'rgba(20, 16, 12, 0)');
    ctx.strokeStyle = lg;
    ctx.lineWidth = 2 + rng() * 6;
    ctx.beginPath();
    ctx.moveTo(half + Math.cos(ang) * r0, half + Math.sin(ang) * r0);
    ctx.lineTo(half + Math.cos(ang) * r1, half + Math.sin(ang) * r1);
    ctx.stroke();
  }

  cachedCrater = configureTexture(canvas, true, false);
  return cachedCrater;
}

/**
 * 128×128 soft radial black-to-transparent contact shadow blob.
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
 * 128×128 framed recessed multi-pane window texture.
 */
export function createWindowTexture(): THREE.CanvasTexture {
  if (cachedWindow) return cachedWindow;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#5c564b';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#25231f';
  ctx.fillRect(7, 7, size - 14, size - 14);

  const glassGrad = ctx.createLinearGradient(0, 12, 0, size - 12);
  glassGrad.addColorStop(0.0, '#364958');
  glassGrad.addColorStop(0.38, '#182129');
  glassGrad.addColorStop(0.76, '#0c1014');
  glassGrad.addColorStop(1.0, '#07090b');
  ctx.fillStyle = glassGrad;
  ctx.fillRect(12, 12, size - 24, size - 24);

  ctx.fillStyle = 'rgba(154, 178, 198, 0.24)';
  ctx.beginPath();
  ctx.moveTo(14, 12);
  ctx.lineTo(74, 12);
  ctx.lineTo(30, size - 16);
  ctx.lineTo(14, size - 16);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#4e483e';
  ctx.fillRect(size * 0.5 - 4, 10, 8, size - 20);
  ctx.fillRect(10, size * 0.42 - 4, size - 20, 7);

  cachedWindow = configureTexture(canvas, true, false);
  return cachedWindow;
}

/**
 * 512×512 2×2 PBR interior window atlas (curtains, warm amber glow, shattered void, shutters).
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

    ctx.fillStyle = '#4e483e';
    ctx.fillRect(ox, oy, half, half);
    ctx.fillStyle = '#1f1d1a';
    ctx.fillRect(ox + 6, oy + 6, half - 12, half - 12);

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

    rCtx.fillStyle = broken ? '#c8c8c8' : shuttered ? '#d8d8d8' : '#262626';
    rCtx.fillRect(ox + pad, oy + pad, iw, ih);

    if (warm) {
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

      ctx.fillStyle = 'rgba(26, 18, 12, 0.58)';
      ctx.fillRect(ox + pad + 26, oy + half - pad - 54, iw - 52, 54);
    }

    if (!broken && !shuttered) {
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
      ctx.fillStyle = 'rgba(130, 158, 178, 0.42)';
      ctx.beginPath();
      ctx.moveTo(ox + pad, oy + pad);
      ctx.lineTo(ox + pad + 64, oy + pad);
      ctx.lineTo(ox + pad + 26, oy + pad + 52);
      ctx.lineTo(ox + pad, oy + pad + 72);
      ctx.closePath();
      ctx.fill();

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
      for (let sy = oy + pad; sy < oy + half - pad; sy += 16) {
        ctx.fillStyle = '#5c5344';
        ctx.fillRect(ox + pad, sy, iw, 12);
        ctx.fillStyle = 'rgba(16, 14, 12, 0.62)';
        ctx.fillRect(ox + pad, sy + 12, iw, 4);
      }
    }

    ctx.fillStyle = '#4e483e';
    ctx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 12, ih + 4);
    ctx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 10);
    rCtx.fillStyle = '#dcdcdc';
    rCtx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 12, ih + 4);
    rCtx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 10);
    eCtx.fillStyle = '#000000';
    eCtx.fillRect(ox + half * 0.5 - 6, oy + pad - 2, 12, ih + 4);
    eCtx.fillRect(ox + pad - 2, oy + half * 0.42 - 5, iw + 4, 10);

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
 * 128×128 weathered ribbed corrugated steel panels for yard barrels & temporary base fallback.
 */
export function createCorrugatedMetalTextures(): GroundTextureSet {
  if (cachedCorrugatedMetal) return cachedCorrugatedMetal;

  const size = 128;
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
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const botGrime = Math.pow(Math.max(0, (v - 0.68) / 0.32), 1.5);
    const seamY = y % 32 < 2 ? 1 : 0;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const rib = Math.sin(u * Math.PI * 24);
      const grain = periodicNoise(u, v, 16, 2111);
      const base = 184 + rib * 24 + (grain - 0.5) * 22 - botGrime * 44 - seamY * 42;
      const o = (y * size + x) * 4;
      cImg.data[o] = clampByte(base + 4);
      cImg.data[o + 1] = clampByte(base);
      cImg.data[o + 2] = clampByte(base - 6);
      cImg.data[o + 3] = 255;

      const bv = clampByte(128 + rib * 68 - seamY * 54);
      bImg.data[o] = bv;
      bImg.data[o + 1] = bv;
      bImg.data[o + 2] = bv;
      bImg.data[o + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  cachedCorrugatedMetal = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedCorrugatedMetal;
}

/**
 * 128×128 lightweight military canvas texture.
 */
export function createCanvasTentTextures(): GroundTextureSet {
  if (cachedCanvasTent) return cachedCanvasTent;

  const size = 128;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  cCtx.fillStyle = '#c2bcab';
  cCtx.fillRect(0, 0, size, size);
  for (let x = 0; x < size; x += 26) {
    cCtx.fillStyle = 'rgba(42, 40, 32, 0.22)';
    cCtx.fillRect(x, 0, 3, size);
  }
  const mudGrad = cCtx.createLinearGradient(0, size * 0.72, 0, size);
  mudGrad.addColorStop(0, 'rgba(62, 50, 36, 0)');
  mudGrad.addColorStop(1, 'rgba(62, 50, 36, 0.45)');
  cCtx.fillStyle = mudGrad;
  cCtx.fillRect(0, size * 0.72, size, size * 0.28);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  cachedCanvasTent = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedCanvasTent;
}

/**
 * 256×256 2×2 soft turbulent smoke puff atlas (kept for compatibility with `unitRenderer.ts`).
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
    const lobes = Array.from({ length: 6 }, () => ({
      ox: (rng() - 0.5) * 0.42,
      oy: (rng() - 0.5) * 0.42,
      r: 0.24 + rng() * 0.14,
    }));

    for (let ly = 0; ly < half; ly++) {
      const ny = (ly / (half - 1)) * 2 - 1;
      for (let lx = 0; lx < half; lx++) {
        const nx = (lx / (half - 1)) * 2 - 1;
        let shape = 0;
        for (let k = 0; k < lobes.length; k++) {
          const lb = lobes[k];
          shape = Math.max(shape, 1 - Math.hypot(nx - lb.ox, ny - lb.oy) / (lb.r * 2.0));
        }
        const radial = Math.max(0, 1 - Math.hypot(nx, ny));
        const turb = periodicFbm(lx / half, ly / half, 4, 2, seed + 17);
        const rawA = Math.max(0, (shape * 0.65 + radial * 0.45 + (turb - 0.5) * 0.48 - 0.22) / 0.68);
        const alpha = Math.min(1, rawA * rawA * (3 - 2 * rawA) * Math.min(1, radial * 2.6));
        const sunDot = Math.max(0, Math.min(1, 0.52 + nx * 0.32 - ny * 0.36 + (turb - 0.5) * 0.24));
        const o = ((ty + ly) * size + (tx + lx)) * 4;
        d[o] = clampByte(172 + sunDot * 80);
        d[o + 1] = clampByte(170 + sunDot * 78);
        d[o + 2] = clampByte(168 + sunDot * 72);
        d[o + 3] = clampByte(alpha * 255);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  cachedSmokeAtlas = configureTexture(canvas, true, false);
  return cachedSmokeAtlas;
}

/**
 * 256×256 2×2 fireball atlas (kept for compatibility with `unitRenderer.ts`).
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
        const turb = periodicFbm(lx / half, ly / half, 5, 2, seed);
        const heat = Math.max(0, 1 - dist * 1.15 + (turb - 0.5) * 0.62);
        const a = Math.min(1, Math.pow(Math.max(0, 1 - dist), 1.35) * Math.min(1, heat * 1.65));
        const t = Math.min(1, heat * 1.2);
        const o = ((ty + ly) * size + (tx + lx)) * 4;
        d[o] = clampByte(t < 0.25 ? t * 4 * 220 : 255);
        d[o + 1] = clampByte(t < 0.35 ? 0 : t < 0.78 ? ((t - 0.35) / 0.43) * 195 : 195 + ((t - 0.78) / 0.22) * 58);
        d[o + 2] = clampByte(t < 0.74 ? 0 : ((t - 0.74) / 0.26) * 210);
        d[o + 3] = clampByte(a * 255);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  cachedFireballAtlas = configureTexture(canvas, true, false);
  return cachedFireballAtlas;
}

/** 128×128 starburst muzzle flash texture. */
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

/** 128×128 feathered dusty ground shockwave ring. */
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

/** 128×128 lightweight neutral tactical ripstop fabric for infantry uniforms. */
export function createSoldierCamoTexture(): GroundTextureSet {
  if (cachedSoldierCamo) return cachedSoldierCamo;

  const size = 128;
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
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const rip = (x & 7) === 0 || (y & 7) === 0 ? 10 : 0;
      const blob = periodicFbm(u, v, 6, 2, 4111);
      let lum = 208 + rip;
      if (blob > 0.6) lum -= 44;
      else if (blob < 0.34) lum += 20;
      const o = (y * size + x) * 4;
      cImg.data[o] = clampByte(lum + 3);
      cImg.data[o + 1] = clampByte(lum + 1);
      cImg.data[o + 2] = clampByte(lum - 5);
      cImg.data[o + 3] = 255;

      const bv = clampByte(128 + rip * 2 + (blob - 0.5) * 28);
      bImg.data[o] = bv;
      bImg.data[o + 1] = bv;
      bImg.data[o + 2] = bv;
      bImg.data[o + 3] = 255;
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

/** 128×128 tactical infantry head wrap. */
export function createSoldierHeadTexture(): THREE.CanvasTexture {
  if (cachedSoldierHead) return cachedSoldierHead;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#3c4039';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#a98566';
  ctx.fillRect(size * 0.14, size * 0.34, size * 0.24, size * 0.26);
  ctx.fillRect(size * 0.62, size * 0.34, size * 0.24, size * 0.26);
  ctx.fillStyle = '#252822';
  ctx.fillRect(0, size * 0.36, size, size * 0.12);
  for (const gx of [size * 0.16, size * 0.64]) {
    ctx.fillStyle = '#1c1f1c';
    ctx.fillRect(gx, size * 0.33, size * 0.22, size * 0.16);
    ctx.fillStyle = '#24323c';
    ctx.fillRect(gx + 3, size * 0.35, size * 0.22 - 6, size * 0.12);
  }
  cachedSoldierHead = configureTexture(canvas, true, true);
  return cachedSoldierHead;
}

/** 128×128 lightweight fissured dark tree bark (no Sobel CPU loop). */
export function createBarkTextures(): GroundTextureSet {
  if (cachedBark) return cachedBark;

  const size = 128;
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
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const ridge = Math.sin(u * Math.PI * 16 + Math.sin(v * Math.PI * 4) * 1.4);
      const n = periodicNoise(u, v * 0.5, 16, 5227);
      const base = 74 + ridge * 18 + (n - 0.5) * 24;
      const o = (y * size + x) * 4;
      cImg.data[o] = clampByte(base + 8);
      cImg.data[o + 1] = clampByte(base + 2);
      cImg.data[o + 2] = clampByte(base - 10);
      cImg.data[o + 3] = 255;
      const bv = clampByte(128 + ridge * 58 + (n - 0.5) * 42);
      bImg.data[o] = bv;
      bImg.data[o + 1] = bv;
      bImg.data[o + 2] = bv;
      bImg.data[o + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = configureTexture(cCanvas, true, true);
  const bumpMap = configureTexture(bCanvas, false, true);
  cachedBark = { map, bumpMap };
  return cachedBark;
}

/** 128×128 lightweight silver-birch bark (no Sobel CPU loop). */
export function createBirchBarkTextures(): GroundTextureSet {
  if (cachedBirchBark) return cachedBirchBark;

  const size = 128;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#c8c4b8';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#909090';
  bCtx.fillRect(0, 0, size, size);

  const rng = mulberry32(6101);
  for (let i = 0; i < 64; i++) {
    const lx = rng() * size;
    const ly = rng() * size;
    const lw = 8 + rng() * 22;
    const lh = 2 + rng() * 4;
    cCtx.fillStyle = 'rgba(42, 38, 34, 0.72)';
    cCtx.fillRect(lx, ly, lw, lh);
    bCtx.fillStyle = '#404040';
    bCtx.fillRect(lx, ly, lw, lh);
  }
  const baseGrad = cCtx.createLinearGradient(0, size * 0.72, 0, size);
  baseGrad.addColorStop(0, 'rgba(38, 35, 30, 0)');
  baseGrad.addColorStop(1, 'rgba(38, 35, 30, 0.78)');
  cCtx.fillStyle = baseGrad;
  cCtx.fillRect(0, size * 0.72, size, size * 0.28);

  cachedBirchBark = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedBirchBark;
}

export function createFoliageTexture(): THREE.CanvasTexture {
  if (cachedFoliage) return cachedFoliage;
  cachedFoliage = configureTexture(makePlaceholderCanvas([108, 122, 82, 255]), true, true);
  return cachedFoliage;
}

export function createPineFoliageTexture(): THREE.CanvasTexture {
  if (cachedPineFoliage) return cachedPineFoliage;
  cachedPineFoliage = configureTexture(makePlaceholderCanvas([76, 102, 74, 255]), true, true);
  return cachedPineFoliage;
}

export function createLeafBranchTexture(): THREE.CanvasTexture {
  if (cachedLeafBranch) return cachedLeafBranch;
  cachedLeafBranch = configureTexture(makePlaceholderCanvas([86, 102, 62, 0]), true, false);
  return cachedLeafBranch;
}

export function createPineBranchTexture(): THREE.CanvasTexture {
  if (cachedPineBranch) return cachedPineBranch;
  cachedPineBranch = configureTexture(makePlaceholderCanvas([62, 86, 62, 0]), true, false);
  return cachedPineBranch;
}

export function createGrassTuftTexture(): THREE.CanvasTexture {
  if (cachedGrassTuft) return cachedGrassTuft;
  cachedGrassTuft = configureTexture(makePlaceholderCanvas([110, 118, 72, 0]), true, false);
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
