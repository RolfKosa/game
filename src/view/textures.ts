import * as THREE from 'three';
import { TEXTURE_ASSETS } from '../assets/manifest';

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
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  tex.anisotropy = 4;
  tex.needsUpdate = true;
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
  /** Optional post-draw hook for painting road lane markings, etc. */
  postDraw?: (ctx: CanvasRenderingContext2D, size: number) => void;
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

  const s = strength * 1.6;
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
 * Generates a tile-seamless Sobel luminance bump map from an ImageData buffer
 * directly into `bumpCanvas` so materials gain crisp real-photo relief.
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
      // Blend base height luminance with Sobel gradient magnitude for crisp PBR-like bump relief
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
 * Loads a photoreal JPG texture via `new Image()` (works identically on `data:`
 * singlefile URIs and HTTP URLs) and upgrades the cached CanvasTexture + paired
 * Sobel bump & normal maps live with zero material recreation.
 */
function upgradeTextureFromPhoto(
  url: string,
  colorCanvas: HTMLCanvasElement,
  colorTex: THREE.CanvasTexture,
  bumpCanvas: HTMLCanvasElement | null,
  bumpTex: THREE.CanvasTexture | null,
  opts: PhotoUpgradeOpts = {},
  normalCanvas?: HTMLCanvasElement | null,
  normalTex?: THREE.CanvasTexture | null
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

      // Build Sobel luminance bump & normal maps from the raw photoreal image BEFORE lifting albedo
      if (bumpCanvas && bumpTex) {
        writeSobelBumpMap(data, size, bumpCanvas, opts.bumpStrength ?? 1.0);
        bumpTex.needsUpdate = true;
      }
      if (normalCanvas && normalTex) {
        writeSobelNormalMap(data, size, normalCanvas, opts.normalStrength ?? 1.3);
        normalTex.needsUpdate = true;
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
            ? Math.max(0.36, Math.min(1.15, Math.log(target / 255) / Math.log(meanLum / 255)))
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
      colorTex.anisotropy = 4;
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
}

export interface RoadTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface BuildingWallTextureSet {
  plasterMap: THREE.CanvasTexture;
  brickMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

export interface RoofTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface WoodSandbagTextureSet {
  woodMap: THREE.CanvasTexture;
  sandbagMap: THREE.CanvasTexture;
}

let cachedGround: GroundTextureSet | null = null;
let cachedField: GroundTextureSet | null = null;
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

/**
 * 512x512 seamless muddy autumn grass / soil / pebble grain.
 * Starts with procedural canvas on frame 0 and upgrades live to fal.ai photoreal ground_grass_mud + Sobel bump.
 */
export function createGroundTextures(): GroundTextureSet {
  if (cachedGround) return cachedGround;

  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 4, 4, 101);
      const mid = periodicFbm(u, v, 14, 3, 211);
      const fine = periodicNoise(u, v, 64, 307);
      const micro = periodicNoise(u, v, 128, 409);

      // Subtle earth/dry-grass clump modulation centered high (~205) for vertexColors multiplication
      const clump = (macro - 0.5) * 46 + (mid - 0.5) * 34 + (fine - 0.5) * 24 + (micro - 0.5) * 14;
      const warmth = (mid - 0.5) * 16;

      const idx = (y * size + x) * 4;
      cd[idx] = clampByte(206 + clump + warmth * 0.7);
      cd[idx + 1] = clampByte(204 + clump + warmth * 0.15);
      cd[idx + 2] = clampByte(192 + clump - warmth * 0.55);
      cd[idx + 3] = 255;

      const bv = clampByte(128 + (mid - 0.5) * 90 + (fine - 0.5) * 85 + (micro - 0.5) * 45);
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  // Subtle organic grass/straw blades & pebble flecks wrapping across tile edges
  const rng = mulberry32(9001);
  for (let i = 0; i < 4200; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const len = 3 + rng() * 8;
    const ang = -0.35 + (rng() - 0.5) * 1.4;
    const light = rng() > 0.45;
    cCtx.strokeStyle = light ? 'rgba(232, 224, 196, 0.22)' : 'rgba(110, 102, 82, 0.22)';
    cCtx.lineWidth = 0.8 + rng() * 0.8;
    bCtx.strokeStyle = light ? 'rgba(195, 195, 195, 0.30)' : 'rgba(65, 65, 65, 0.30)';
    bCtx.lineWidth = cCtx.lineWidth;

    const ex = Math.cos(ang) * len;
    const ey = Math.sin(ang) * len;
    for (const ox of [-size, 0, size]) {
      if (px + ox < -12 || px + ox > size + 12) continue;
      for (const oy of [-size, 0, size]) {
        if (py + oy < -12 || py + oy > size + 12) continue;
        cCtx.beginPath();
        cCtx.moveTo(px + ox, py + oy);
        cCtx.lineTo(px + ox + ex, py + oy + ey);
        cCtx.stroke();
        bCtx.beginPath();
        bCtx.moveTo(px + ox, py + oy);
        bCtx.lineTo(px + ox + ex, py + oy + ey);
        bCtx.stroke();
      }
    }
  }

  for (let i = 0; i < 1400; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const r = 0.7 + rng() * 1.8;
    const dark = rng() > 0.35;
    cCtx.fillStyle = dark ? 'rgba(92, 82, 66, 0.24)' : 'rgba(225, 218, 200, 0.22)';
    cCtx.beginPath();
    cCtx.arc(px, py, r, 0, Math.PI * 2);
    cCtx.fill();

    bCtx.fillStyle = dark ? 'rgba(60, 60, 60, 0.35)' : 'rgba(210, 210, 210, 0.32)';
    bCtx.beginPath();
    bCtx.arc(px, py, r, 0, Math.PI * 2);
    bCtx.fill();
  }

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  writeSobelNormalMap(cCtx.getImageData(0, 0, size, size).data, size, normalCanvas, 1.35);

  cachedGround = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
    normalMap: configureTexture(normalCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.ground_grass_mud,
    colorCanvas,
    cachedGround.map,
    bumpCanvas,
    cachedGround.bumpMap,
    { targetMeanLum: 196, desaturate: 0.14, bumpStrength: 1.15, normalStrength: 1.45 },
    normalCanvas,
    cachedGround.normalMap
  );
  return cachedGround;
}

/**
 * 512x512 seamless plowed agricultural field texture backed by fal.ai `ground_field`.
 * Falls back smoothly to procedural earth on frame 0.
 */
export function createFieldTextures(): GroundTextureSet {
  if (cachedField) return cachedField;

  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = '#5a4d3a';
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

  cachedField = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
    normalMap: configureTexture(normalCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.ground_field,
    colorCanvas,
    cachedField.map,
    bumpCanvas,
    cachedField.bumpMap,
    { targetMeanLum: 174, desaturate: 0.1, bumpStrength: 1.2, normalStrength: 1.5 },
    normalCanvas,
    cachedField.normalMap
  );
  return cachedField;
}

/**
 * 512x512 cracked weathered dark asphalt (U=width 0..1, V=length).
 * Includes muddy worn shoulder edges, dual tire tracks, tar cracks, and faded dashes.
 */
export function createRoadTextures(): RoadTextureSet {
  if (cachedRoad) return cachedRoad;

  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const cImg = cCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const cd = cImg.data;
  const bd = bImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const grit = periodicFbm(u, v, 24, 3, 521);
      const patch = periodicFbm(u, v, 6, 3, 631);
      const micro = periodicNoise(u, v, 128, 709);
      const edgeNoise = (periodicFbm(0.1, v, 8, 3, 811) - 0.5) * 0.08;

      const edgeDist = Math.min(u, 1 - u) + edgeNoise * (u < 0.5 ? 1 : -1);
      // 0 = pure asphalt, 1 = muddy worn shoulder
      const shoulder = edgeDist < 0.13 ? Math.min(1, (0.13 - edgeDist) / 0.10) : 0;

      // Dual worn wheel ruts along ~0.31 and ~0.69 (softened for authentic worn tarmac)
      const rutL = Math.exp(-Math.pow((u - 0.31) / 0.135, 2));
      const rutR = Math.exp(-Math.pow((u - 0.69) / 0.135, 2));
      const rut = Math.max(rutL, rutR);

      const baseA = 68 + (grit - 0.5) * 28 + (patch - 0.5) * 22 + (micro - 0.5) * 18;
      let r = baseA - rut * 7;
      let g = baseA + 1 - rut * 7;
      let b = baseA + 3 - rut * 6;

      // Slight dusty oil/mud tint along center & worn shoulders
      const mudR = 76 + (grit - 0.5) * 26 + (patch - 0.5) * 18;
      const mudG = 66 + (grit - 0.5) * 22 + (patch - 0.5) * 16;
      const mudB = 47 + (grit - 0.5) * 18 + (patch - 0.5) * 12;

      r = r * (1 - shoulder) + mudR * shoulder;
      g = g * (1 - shoulder) + mudG * shoulder;
      b = b * (1 - shoulder) + mudB * shoulder;

      const idx = (y * size + x) * 4;
      const fadeT = Math.min(1, Math.max(0, edgeDist / 0.092));
      const roadAlpha = fadeT * fadeT * (3 - 2 * fadeT);
      cd[idx] = clampByte(r);
      cd[idx + 1] = clampByte(g);
      cd[idx + 2] = clampByte(b);
      cd[idx + 3] = clampByte(roadAlpha * 255);

      const bv = clampByte(
        132 + (grit - 0.5) * 85 + (micro - 0.5) * 65 - rut * 22 + shoulder * (patch - 0.5) * 60
      );
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  // Subtle faded broken centerline marking (weathered & worn away in places)
  const rng = mulberry32(4242);
  for (let i = 0; i < 4; i++) {
    const yStart = i * 128 + 14;
    const h = 62;
    cCtx.fillStyle = `rgba(176, 168, 138, ${0.26 + rng() * 0.16})`;
    cCtx.fillRect(size * 0.5 - 5, yStart, 10, h);
    // Wear specks cutting through paint
    for (let s = 0; s < 22; s++) {
      cCtx.fillStyle = 'rgba(62, 62, 64, 0.55)';
      cCtx.fillRect(size * 0.5 - 5 + rng() * 10, yStart + rng() * h, 1.5 + rng() * 2.5, 2 + rng() * 4);
    }
  }

  // Asphalt cracks
  for (let c = 0; c < 18; c++) {
    let cx = 64 + rng() * (size - 128);
    let cy = rng() * size;
    cCtx.strokeStyle = 'rgba(28, 28, 30, 0.62)';
    cCtx.lineWidth = 1.0 + rng() * 1.1;
    bCtx.strokeStyle = 'rgba(30, 30, 30, 0.78)';
    bCtx.lineWidth = 1.4 + rng() * 1.2;

    cCtx.beginPath();
    bCtx.beginPath();
    cCtx.moveTo(cx, cy);
    bCtx.moveTo(cx, cy);
    const segs = 5 + Math.floor(rng() * 8);
    for (let s = 0; s < segs; s++) {
      cx += (rng() - 0.5) * 28;
      cy += (rng() - 0.5) * 26;
      cCtx.lineTo(cx, cy);
      bCtx.lineTo(cx, cy);
    }
    cCtx.stroke();
    bCtx.stroke();
  }

  // Subtle loose gravel speckles on road shoulders
  for (let i = 0; i < 650; i++) {
    const left = rng() < 0.5;
    const gx = left ? rng() * size * 0.17 : size * 0.83 + rng() * size * 0.17;
    const gy = rng() * size;
    const gr = 0.8 + rng() * 2.1;
    cCtx.fillStyle = rng() > 0.45 ? 'rgba(98, 92, 74, 0.42)' : 'rgba(54, 48, 36, 0.42)';
    cCtx.beginPath();
    cCtx.arc(gx, gy, gr, 0, Math.PI * 2);
    cCtx.fill();
  }

  cachedRoad = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.road_asphalt,
    colorCanvas,
    cachedRoad.map,
    bumpCanvas,
    cachedRoad.bumpMap,
    {
      targetMeanLum: 96,
      desaturate: 0.42,
      bumpStrength: 1.25,
      postDraw: (ctx, sz) => {
        // Apply muddy/gravel worn shoulders, subtle dual wheel ruts, and noise-feathered RGBA outer verges
        const img = ctx.getImageData(0, 0, sz, sz);
        const d = img.data;
        for (let y = 0; y < sz; y++) {
          const v = y / sz;
          const edgeJitL = (periodicFbm(0.15, v, 8, 3, 811) - 0.5) * 0.055;
          const edgeJitR = (periodicFbm(0.75, v, 8, 3, 829) - 0.5) * 0.055;
          for (let x = 0; x < sz; x++) {
            const u = x / sz;
            const o = (y * sz + x) * 4;

            // Subtle dual worn wheel ruts along ~0.32 and ~0.68
            const rutL = Math.exp(-Math.pow((u - 0.32) / 0.135, 2));
            const rutR = Math.exp(-Math.pow((u - 0.68) / 0.135, 2));
            const rut = Math.max(rutL, rutR);
            const rDark = 1.0 - rut * 0.11;

            let r = d[o] * rDark;
            let g = d[o + 1] * rDark;
            let b = d[o + 2] * rDark;

            // Gravel/muddy shoulder blend along outer 0..16% and 84..100%
            const edgeDist = u < 0.5 ? u + edgeJitL : 1 - u + edgeJitR;
            const shT = edgeDist < 0.16 ? Math.min(1, Math.max(0, (0.16 - edgeDist) / 0.1)) : 0;
            if (shT > 0) {
              const grit = periodicNoise(u, v, 64, 919);
              const mudR = 82 + (grit - 0.5) * 24;
              const mudG = 70 + (grit - 0.5) * 20;
              const mudB = 52 + (grit - 0.5) * 16;
              r = r * (1 - shT) + mudR * shT;
              g = g * (1 - shT) + mudG * shT;
              b = b * (1 - shT) + mudB * shT;
            }

            // Organic RGBA alpha feather on outermost 0..9% verges so roads melt into terrain
            const fadeT = Math.min(1, Math.max(0, edgeDist / 0.092));
            const alpha = fadeT * fadeT * (3 - 2 * fadeT);

            d[o] = clampByte(r);
            d[o + 1] = clampByte(g);
            d[o + 2] = clampByte(b);
            d[o + 3] = clampByte(alpha * 255);
          }
        }
        ctx.putImageData(img, 0, 0);

        // Weathered faded broken centerline dashes with tire wear specks
        const rLocal = mulberry32(4242);
        for (let i = 0; i < 4; i++) {
          const yStart = i * 128 + 14;
          const h = 58;
          ctx.fillStyle = `rgba(182, 174, 146, ${0.28 + rLocal() * 0.12})`;
          ctx.fillRect(sz * 0.5 - 4, yStart, 8, h);
          for (let s = 0; s < 24; s++) {
            ctx.fillStyle = 'rgba(58, 58, 60, 0.55)';
            ctx.fillRect(sz * 0.5 - 4 + rLocal() * 8, yStart + rLocal() * h, 1.5 + rLocal() * 2, 2 + rLocal() * 4);
          }
        }
      },
    }
  );
  return cachedRoad;
}

/**
 * 512x512 Eastern European weathered stucco/plaster, muted brick, and shared bump map.
 * Includes rainwater drip grime near top and damp earth splash near bottom.
 */
export function createBuildingWallTextures(): BuildingWallTextureSet {
  if (cachedWall) return cachedWall;

  const size = 512;
  const pCanvas = document.createElement('canvas');
  pCanvas.width = size;
  pCanvas.height = size;
  const pCtx = pCanvas.getContext('2d')!;

  const brCanvas = document.createElement('canvas');
  brCanvas.width = size;
  brCanvas.height = size;
  const brCtx = brCanvas.getContext('2d')!;

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = size;
  bmpCanvas.height = size;
  const bmpCtx = bmpCanvas.getContext('2d')!;

  // --- Stucco / concrete plaster ---
  const pImg = pCtx.createImageData(size, size);
  const pd = pImg.data;
  const bmpImg = bmpCtx.createImageData(size, size);
  const bd = bmpImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const topDrip = Math.max(0, 1 - v / 0.22);
    const botDamp = Math.max(0, (v - 0.72) / 0.28);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = periodicFbm(u, v, 4, 4, 1101);
      const rough = periodicFbm(u, v, 16, 3, 1201);
      const micro = periodicNoise(u, v, 64, 1301);
      const streak = periodicNoise(u, 0.1, 24, 1409);

      const grime = topDrip * topDrip * (26 + streak * 32) + botDamp * botDamp * (42 + macro * 26);
      const tone = 216 + (macro - 0.5) * 30 + (rough - 0.5) * 20 + (micro - 0.5) * 14 - grime;

      const idx = (y * size + x) * 4;
      pd[idx] = clampByte(tone + 3 - botDamp * 8);
      pd[idx + 1] = clampByte(tone + 1 - botDamp * 4);
      pd[idx + 2] = clampByte(tone - 6 - botDamp * 14);
      pd[idx + 3] = 255;

      const bv = clampByte(132 + (rough - 0.5) * 76 + (micro - 0.5) * 68);
      bd[idx] = bv;
      bd[idx + 1] = bv;
      bd[idx + 2] = bv;
      bd[idx + 3] = 255;
    }
  }
  pCtx.putImageData(pImg, 0, 0);
  bmpCtx.putImageData(bmpImg, 0, 0);

  // Subtle peeled plaster patches & hairline cracks
  const rng = mulberry32(7331);
  for (let i = 0; i < 8; i++) {
    const px = rng() * size;
    const py = 70 + rng() * (size - 130);
    const rx = 10 + rng() * 24;
    const ry = 8 + rng() * 18;
    pCtx.fillStyle = `rgba(148, 138, 122, ${0.24 + rng() * 0.18})`;
    pCtx.beginPath();
    pCtx.ellipse(px, py, rx, ry, rng() * Math.PI, 0, Math.PI * 2);
    pCtx.fill();
  }
  for (let i = 0; i < 10; i++) {
    let cx = rng() * size;
    let cy = rng() * size;
    pCtx.strokeStyle = 'rgba(105, 98, 88, 0.34)';
    pCtx.lineWidth = 1;
    pCtx.beginPath();
    pCtx.moveTo(cx, cy);
    for (let s = 0; s < 5; s++) {
      cx += (rng() - 0.5) * 26;
      cy += (rng() - 0.25) * 32;
      pCtx.lineTo(cx, cy);
    }
    pCtx.stroke();
  }

  // --- Weathered muted brick ---
  brCtx.fillStyle = '#9c9689'; // dusty recessed mortar
  brCtx.fillRect(0, 0, size, size);

  const rows = 16;
  const cols = 8;
  const rowH = size / rows;
  const colW = size / cols;
  const mortar = 3;

  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (colW * 0.5);
    const vNorm = r / rows;
    const botDamp = Math.max(0, (vNorm - 0.72) / 0.28);
    const topGrime = Math.max(0, 1 - vNorm / 0.2);

    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + offset;
      const by = r * rowH;
      const tint = rng();
      const baseR = 148 + tint * 34 - botDamp * 28 - topGrime * 20;
      const baseG = 98 + tint * 26 - botDamp * 20 - topGrime * 18;
      const baseB = 82 + tint * 22 - botDamp * 18 - topGrime * 14;
      brCtx.fillStyle = `rgb(${clampByte(baseR)},${clampByte(baseG)},${clampByte(baseB)})`;
      brCtx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, rowH - mortar);

      // Subtle darker face variation
      if (rng() > 0.55) {
        brCtx.fillStyle = `rgba(48, 36, 30, ${0.08 + rng() * 0.14})`;
        brCtx.fillRect(bx + mortar * 0.5, by + mortar * 0.5, colW - mortar, (rowH - mortar) * (0.4 + rng() * 0.5));
      }

      // Add sharper brick relief to shared bump map (mild enough for stucco too)
      bmpCtx.strokeStyle = 'rgba(54, 54, 54, 0.44)';
      bmpCtx.lineWidth = mortar;
      bmpCtx.strokeRect(bx, by, colW, rowH);
    }
  }

  // Subtle vertical rainwater grime streaks across brick
  for (let i = 0; i < 42; i++) {
    const sx = rng() * size;
    const sw = 6 + rng() * 22;
    const grad = brCtx.createLinearGradient(0, 0, 0, size * (0.28 + rng() * 0.38));
    grad.addColorStop(0, 'rgba(34, 32, 26, 0.34)');
    grad.addColorStop(1, 'rgba(34, 32, 26, 0)');
    brCtx.fillStyle = grad;
    brCtx.fillRect(sx, 0, sw, size * 0.68);
  }

  // Subtle horizontal eave drip staining on plaster & brick
  const eaveGrad = brCtx.createLinearGradient(0, 0, 0, size * 0.14);
  eaveGrad.addColorStop(0, 'rgba(28, 26, 22, 0.38)');
  eaveGrad.addColorStop(1, 'rgba(28, 26, 22, 0)');
  brCtx.fillStyle = eaveGrad;
  brCtx.fillRect(0, 0, size, size * 0.14);
  pCtx.fillStyle = eaveGrad;
  pCtx.fillRect(0, 0, size, size * 0.16);

  // Damp moss base wash on brick & plaster
  const dampGrad = brCtx.createLinearGradient(0, size * 0.70, 0, size);
  dampGrad.addColorStop(0, 'rgba(34, 42, 26, 0)');
  dampGrad.addColorStop(0.65, 'rgba(32, 38, 24, 0.24)');
  dampGrad.addColorStop(1, 'rgba(26, 30, 20, 0.48)');
  brCtx.fillStyle = dampGrad;
  brCtx.fillRect(0, size * 0.70, size, size * 0.30);
  pCtx.fillStyle = dampGrad;
  pCtx.fillRect(0, size * 0.72, size, size * 0.28);

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  writeSobelNormalMap(bmpCtx.getImageData(0, 0, size, size).data, size, normalCanvas, 1.45);

  cachedWall = {
    plasterMap: configureTexture(pCanvas, true, true),
    brickMap: configureTexture(brCanvas, true, true),
    bumpMap: configureTexture(bmpCanvas, false, true),
    normalMap: configureTexture(normalCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.wall_eastern,
    pCanvas,
    cachedWall.plasterMap,
    bmpCanvas,
    cachedWall.bumpMap,
    { bumpStrength: 1.35, normalStrength: 1.55 },
    normalCanvas,
    cachedWall.normalMap
  );
  return cachedWall;
}

/**
 * 512x512 weathered terracotta / slate roof tile courses & seam lines.
 * Neutral bright-ish luminance so material.color tints cleanly per building.
 */
export function createRoofTexture(): RoofTextureSet {
  if (cachedRoof) return cachedRoof;

  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  cCtx.fillStyle = '#c8c4bc';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  const rng = mulberry32(5151);
  const rows = 14;
  const cols = 16;
  const rh = size / rows;
  const cw = size / cols;

  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const tx = c * cw + off;
      const ty = r * rh;
      const shade = 186 + (rng() - 0.5) * 44;
      const moss = rng() > 0.84 ? 1 : 0;

      const rr = clampByte(shade + (moss ? -22 : 4));
      const rg = clampByte(shade + (moss ? 8 : 0));
      const rb = clampByte(shade + (moss ? -28 : -4));

      cCtx.fillStyle = `rgb(${rr},${rg},${rb})`;
      cCtx.fillRect(tx + 1, ty + 1, cw - 2, rh - 2);

      // Subtle overlapping ridge gradient
      const g = cCtx.createLinearGradient(tx, ty, tx, ty + rh);
      g.addColorStop(0, 'rgba(255,255,255,0.12)');
      g.addColorStop(0.76, 'rgba(0,0,0,0.06)');
      g.addColorStop(1, 'rgba(0,0,0,0.34)');
      cCtx.fillStyle = g;
      cCtx.fillRect(tx, ty, cw, rh);

      // Vertical seam
      cCtx.strokeStyle = 'rgba(28, 24, 22, 0.36)';
      cCtx.lineWidth = 2;
      cCtx.beginPath();
      cCtx.moveTo(tx, ty);
      cCtx.lineTo(tx, ty + rh);
      cCtx.stroke();

      // Bump course shading
      const bg = bCtx.createLinearGradient(tx, ty, tx, ty + rh);
      bg.addColorStop(0, '#484848');
      bg.addColorStop(0.2, '#b0b0b0');
      bg.addColorStop(0.85, '#e2e2e2');
      bg.addColorStop(1, '#262626');
      bCtx.fillStyle = bg;
      bCtx.fillRect(tx + 1, ty, cw - 2, rh);
      bCtx.fillStyle = '#303030';
      bCtx.fillRect(tx, ty, 2, rh);
    }
  }

  cachedRoof = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.roof_tiles,
    cCanvas,
    cachedRoof.map,
    bCanvas,
    cachedRoof.bumpMap,
    { targetMeanLum: 196, desaturate: 0.35, bumpStrength: 1.35 }
  );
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

  cachedBark = {
    map: configureTexture(cCanvas, true, true),
    bumpMap: configureTexture(bCanvas, false, true),
  };
  return cachedBark;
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


