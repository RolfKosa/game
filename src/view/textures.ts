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
  /** Optional post-draw hook for painting road lane markings, etc. */
  postDraw?: (ctx: CanvasRenderingContext2D, size: number) => void;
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
 * Sobel bump map live with zero material recreation.
 */
function upgradeTextureFromPhoto(
  url: string,
  colorCanvas: HTMLCanvasElement,
  colorTex: THREE.CanvasTexture,
  bumpCanvas: HTMLCanvasElement | null,
  bumpTex: THREE.CanvasTexture | null,
  opts: PhotoUpgradeOpts = {}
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

      // Build Sobel luminance bump map from the raw photoreal image BEFORE lifting albedo
      if (bumpCanvas && bumpTex) {
        writeSobelBumpMap(data, size, bumpCanvas, opts.bumpStrength ?? 1.0);
        bumpTex.needsUpdate = true;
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
}

export interface RoadTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface BuildingWallTextureSet {
  plasterMap: THREE.CanvasTexture;
  brickMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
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

  cachedGround = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.ground_grass_mud,
    colorCanvas,
    cachedGround.map,
    bumpCanvas,
    cachedGround.bumpMap,
    { targetMeanLum: 202, desaturate: 0.22, bumpStrength: 1.35 }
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

  cachedField = {
    map: configureTexture(colorCanvas, true, true),
    bumpMap: configureTexture(bumpCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.ground_field,
    colorCanvas,
    cachedField.map,
    bumpCanvas,
    cachedField.bumpMap,
    { targetMeanLum: 168, desaturate: 0.12, bumpStrength: 1.25 }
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

      // Dual worn wheel ruts along ~0.31 and ~0.69
      const rutL = Math.exp(-Math.pow((u - 0.31) / 0.085, 2));
      const rutR = Math.exp(-Math.pow((u - 0.69) / 0.085, 2));
      const rut = Math.max(rutL, rutR);

      const baseA = 64 + (grit - 0.5) * 28 + (patch - 0.5) * 22 + (micro - 0.5) * 18;
      let r = baseA - rut * 14;
      let g = baseA + 1 - rut * 14;
      let b = baseA + 3 - rut * 13;

      // Slight dusty oil/mud tint along center & worn shoulders
      const mudR = 76 + (grit - 0.5) * 26 + (patch - 0.5) * 18;
      const mudG = 66 + (grit - 0.5) * 22 + (patch - 0.5) * 16;
      const mudB = 47 + (grit - 0.5) * 18 + (patch - 0.5) * 12;

      r = r * (1 - shoulder) + mudR * shoulder;
      g = g * (1 - shoulder) + mudG * shoulder;
      b = b * (1 - shoulder) + mudB * shoulder;

      const idx = (y * size + x) * 4;
      cd[idx] = clampByte(r);
      cd[idx + 1] = clampByte(g);
      cd[idx + 2] = clampByte(b);
      cd[idx + 3] = 255;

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
      targetMeanLum: 92,
      desaturate: 0.45,
      bumpStrength: 1.25,
      postDraw: (ctx, sz) => {
        // Subtle muddy worn shoulder vignette along road edges + faded dashed centerline
        const leftG = ctx.createLinearGradient(0, 0, sz * 0.14, 0);
        leftG.addColorStop(0, 'rgba(72, 60, 42, 0.72)');
        leftG.addColorStop(1, 'rgba(72, 60, 42, 0.0)');
        ctx.fillStyle = leftG;
        ctx.fillRect(0, 0, sz * 0.14, sz);

        const rightG = ctx.createLinearGradient(sz * 0.86, 0, sz, 0);
        rightG.addColorStop(0, 'rgba(72, 60, 42, 0.0)');
        rightG.addColorStop(1, 'rgba(72, 60, 42, 0.72)');
        ctx.fillStyle = rightG;
        ctx.fillRect(sz * 0.86, 0, sz * 0.14, sz);

        for (let i = 0; i < 4; i++) {
          ctx.fillStyle = 'rgba(202, 194, 166, 0.34)';
          ctx.fillRect(sz * 0.5 - 5, i * 128 + 14, 10, 62);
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

      // Add subtle brick relief to shared bump map (mild enough for stucco too)
      bmpCtx.strokeStyle = 'rgba(72, 72, 72, 0.34)';
      bmpCtx.lineWidth = mortar;
      bmpCtx.strokeRect(bx, by, colW, rowH);
    }
  }

  // Subtle vertical rainwater grime streaks across brick
  for (let i = 0; i < 36; i++) {
    const sx = rng() * size;
    const sw = 6 + rng() * 20;
    const grad = brCtx.createLinearGradient(0, 0, 0, size * (0.28 + rng() * 0.35));
    grad.addColorStop(0, 'rgba(38, 36, 30, 0.28)');
    grad.addColorStop(1, 'rgba(38, 36, 30, 0)');
    brCtx.fillStyle = grad;
    brCtx.fillRect(sx, 0, sw, size * 0.65);
  }

  // Damp base wash on brick
  const dampGrad = brCtx.createLinearGradient(0, size * 0.72, 0, size);
  dampGrad.addColorStop(0, 'rgba(36, 40, 28, 0)');
  dampGrad.addColorStop(1, 'rgba(30, 32, 22, 0.38)');
  brCtx.fillStyle = dampGrad;
  brCtx.fillRect(0, size * 0.72, size, size * 0.28);

  cachedWall = {
    plasterMap: configureTexture(pCanvas, true, true),
    brickMap: configureTexture(brCanvas, true, true),
    bumpMap: configureTexture(bmpCanvas, false, true),
  };
  upgradeTextureFromPhoto(
    TEXTURE_ASSETS.wall_eastern,
    pCanvas,
    cachedWall.plasterMap,
    bmpCanvas,
    cachedWall.bumpMap,
    { bumpStrength: 1.25 }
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

  // Pale weathered wooden outer frame
  ctx.fillStyle = '#aba696';
  ctx.fillRect(0, 0, size, size);

  // Recessed shadow border
  ctx.fillStyle = '#4e4d47';
  ctx.fillRect(8, 8, size - 16, size - 16);

  // Dusty dark interior glass gradient with subtle cool overcast sky sheen
  const glassGrad = ctx.createLinearGradient(0, 12, 0, size - 12);
  glassGrad.addColorStop(0.0, '#2a373f');
  glassGrad.addColorStop(0.45, '#192127');
  glassGrad.addColorStop(1.0, '#121619');
  ctx.fillStyle = glassGrad;
  ctx.fillRect(14, 14, size - 28, size - 28);

  // Subtle diagonal overcast reflection highlight
  ctx.fillStyle = 'rgba(130, 152, 166, 0.16)';
  ctx.beginPath();
  ctx.moveTo(14, 14);
  ctx.lineTo(68, 14);
  ctx.lineTo(28, size - 14);
  ctx.lineTo(14, size - 14);
  ctx.closePath();
  ctx.fill();

  // Inner pale wood cross-mullions
  ctx.fillStyle = '#999484';
  ctx.fillRect(size * 0.5 - 4, 10, 8, size - 20);
  ctx.fillRect(10, size * 0.44 - 3, size - 20, 6);

  // Slight rain grime at bottom of panes
  const grime = ctx.createLinearGradient(0, size - 34, 0, size - 12);
  grime.addColorStop(0, 'rgba(30, 28, 22, 0)');
  grime.addColorStop(1, 'rgba(26, 24, 18, 0.55)');
  ctx.fillStyle = grime;
  ctx.fillRect(14, size - 34, size - 28, 22);

  cachedWindow = configureTexture(canvas, true, false);
  return cachedWindow;
}
