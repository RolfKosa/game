import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  BASE_BUILDING_MODEL_ASSETS,
  loadBinaryAsset,
  MODEL_ASSETS,
  PROP_KIT_MODEL_ASSETS,
  PROP_MODEL_ASSETS,
  SOLDIER_MODEL_ASSETS,
  type PropKitModelKind,
  type PropModelKind,
} from '../assets/manifest';
import type { BuildingKind, Faction, VehicleUnitKind } from '../sim/types';

export interface VehicleRigInstance {
  root: THREE.Group;
  hull?: THREE.Object3D;
  turret?: THREE.Object3D;
  barrel?: THREE.Object3D;
  muzzle?: THREE.Object3D;
  boom?: THREE.Object3D;
  stick?: THREE.Object3D;
  bucket?: THREE.Object3D;
  wheels: THREE.Object3D[];
  cargoNodes: THREE.Object3D[];
  hasNativeRig: boolean;
}

type DecodedImage = ImageBitmap | HTMLImageElement;

interface ModelSpec {
  url: string;
  customKey: string;
  /** Target Hull horizontal length (meters) when a native `Hull` rig node exists, or full bbox length otherwise. */
  lengthM: number;
  /** Y-axis rotation (radians) to align the GLB's front bumper / gun barrel with local +Z. */
  rotY: number;
  /** Target 75th-percentile sRGB luminance (0..255) over armor hull pixels (tracks excluded). */
  targetP75: number;
  /** European theater color-grading multiplier applied proportionally to mid/bright hull armor. */
  tintRgb: [number, number, number];
  /** Fallback armor base color if embedded image decode ever fails. */
  fallbackHex: number;
}

const MODEL_SPECS: Record<VehicleUnitKind, ModelSpec> = {
  LEOPARD_2A7V: {
    url: MODEL_ASSETS.LEOPARD_2A7V,
    customKey: 'leopard',
    lengthM: 7.4,
    rotY: 0,
    targetP75: 110,
    tintRgb: [0.78, 0.86, 0.67],
    fallbackHex: 0x525d42,
  },
  BRADLEY: {
    url: MODEL_ASSETS.BRADLEY,
    customKey: 'bradley',
    lengthM: 6.5,
    rotY: 0,
    targetP75: 112,
    tintRgb: [0.76, 0.85, 0.64],
    fallbackHex: 0x5b6447,
  },
  T90: {
    url: MODEL_ASSETS.T90,
    customKey: 't90',
    lengthM: 7.2,
    rotY: 0,
    targetP75: 106,
    tintRgb: [0.75, 0.86, 0.77],
    fallbackHex: 0x3b4d40,
  },
  BMP3: {
    url: MODEL_ASSETS.BMP3,
    customKey: 'bmp3',
    lengthM: 6.6,
    rotY: 0,
    targetP75: 106,
    tintRgb: [0.75, 0.86, 0.77],
    fallbackHex: 0x3f5044,
  },
  SUPPLY_LORRY: {
    url: MODEL_ASSETS.SUPPLY_LORRY,
    customKey: 'lorry',
    lengthM: 6.8,
    rotY: 0,
    targetP75: 114,
    tintRgb: [0.88, 0.92, 0.79],
    fallbackHex: 0x535a43,
  },
  AMMO_TRUCK: {
    url: MODEL_ASSETS.AMMO_TRUCK,
    customKey: 'lorry',
    lengthM: 6.8,
    rotY: 0,
    targetP75: 114,
    tintRgb: [0.88, 0.92, 0.79],
    fallbackHex: 0x535a43,
  },
  DIGGER: {
    url: MODEL_ASSETS.DIGGER,
    customKey: 'digger',
    lengthM: 4.6,
    rotY: 0,
    targetP75: 122,
    tintRgb: [0.92, 0.87, 0.7],
    fallbackHex: 0x9b7f2e,
  },
};

const UNIQUE_KINDS: VehicleUnitKind[] = [
  'LEOPARD_2A7V',
  'BRADLEY',
  'T90',
  'BMP3',
  'SUPPLY_LORRY',
  'DIGGER',
];

const PROP_KIT_SPECS: Record<PropKitModelKind, ModelSpec> = {
  SANDBAG_WALL: {
    url: PROP_KIT_MODEL_ASSETS.SANDBAG_WALL,
    customKey: 'sandbag_wall',
    lengthM: 2.61,
    rotY: 0,
    targetP75: 115,
    tintRgb: [1, 1, 1],
    fallbackHex: 0x8f8266,
  },
  BARBED_WIRE_COIL: {
    url: PROP_KIT_MODEL_ASSETS.BARBED_WIRE_COIL,
    customKey: 'barbed_wire_coil',
    lengthM: 2.35,
    rotY: 0,
    targetP75: 110,
    tintRgb: [1, 1, 1],
    fallbackHex: 0x5a5f64,
  },
  SOLDIER_RIFLE_KIT: {
    url: PROP_KIT_MODEL_ASSETS.SOLDIER_RIFLE_KIT,
    customKey: 'soldier_rifle_kit',
    lengthM: 0.91,
    rotY: 0,
    targetP75: 90,
    tintRgb: [1, 1, 1],
    fallbackHex: 0x22262a,
  },
};

const PROP_KIT_KINDS: PropKitModelKind[] = [
  'SANDBAG_WALL',
  'BARBED_WIRE_COIL',
  'SOLDIER_RIFLE_KIT',
];

interface ExtractedGlbImage {
  bytes: Uint8Array;
  mimeType: string;
  dataUri?: string;
}

interface MaterialTextureSlots {
  baseColor?: number;
  metallicRoughness?: number;
  normal?: number;
  normalScale: number;
  occlusion?: number;
  occlusionStrength: number;
  emissive?: number;
  roughnessFactor?: number;
  metallicFactor?: number;
}

interface StrippedGlbResult {
  patchedBuffer: ArrayBuffer;
  images: ExtractedGlbImage[];
  materialSlots: Map<number, MaterialTextureSlots>;
}

interface VehiclePbrMaps {
  map: THREE.Texture;
  bumpMap?: THREE.Texture;
  normalMap?: THREE.Texture;
  normalScale?: number;
  roughnessMap?: THREE.Texture;
  metalnessMap?: THREE.Texture;
  aoMap?: THREE.Texture;
  aoStrength?: number;
  emissiveMap?: THREE.Texture;
  hasNativePbr: boolean;
}

export interface RiggedSoldierAsset {
  scene: THREE.Group;
  clips: Map<string, THREE.AnimationClip>;
  bindMinY: number;
  heightM: number;
}

let customManifestPromise: Promise<Record<string, string>> | null = null;

/**
 * Fetches `/custom-assets/manifest.json` once per session so user-provided Higgsfield / Mixamo
 * `.glb` exports can override bundled models cleanly without rebuilding. Silently returns `{}`
 * on 404, `file://`, or strict CSP iframe environments.
 */
export async function loadCustomAssetManifest(): Promise<Record<string, string>> {
  if (customManifestPromise) return customManifestPromise;
  customManifestPromise = (async () => {
    try {
      if (typeof window === 'undefined' || typeof fetch !== 'function') return {};
      const proto = window.location?.protocol ?? '';
      if (proto === 'file:' || proto === 'about:' || proto === 'data:') return {};
      const res = await fetch('/custom-assets/manifest.json', { cache: 'no-store' });
      if (!res.ok) return {};
      const raw = (await res.json()) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value !== 'string') continue;
        const trimmed = value.trim();
        if (!trimmed) continue;
        if (
          trimmed.startsWith('/') ||
          trimmed.startsWith('http://') ||
          trimmed.startsWith('https://') ||
          trimmed.startsWith('data:')
        ) {
          out[key] = trimmed;
        } else {
          out[key] = `/custom-assets/${trimmed.replace(/^\.?\//, '')}`;
        }
      }
      return out;
    } catch {
      return {};
    }
  })();
  return customManifestPromise;
}

function createConfiguredGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  try {
    if (MeshoptDecoder) {
      loader.setMeshoptDecoder(MeshoptDecoder);
    }
  } catch {
    // Non-fatal: models without EXT_meshopt_compression still parse normally
  }
  return loader;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(0.0001, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

async function decodeExtractedImage(im: ExtractedGlbImage): Promise<DecodedImage> {
  if (!im.dataUri && im.bytes.length >= 16 && typeof createImageBitmap === 'function') {
    try {
      const ownedCopy = new Uint8Array(im.bytes.byteLength);
      ownedCopy.set(im.bytes);
      const blob = new Blob([ownedCopy.buffer], { type: im.mimeType });
      return await createImageBitmap(blob, { imageOrientation: 'none' });
    } catch {
      // Fallback to data URI Image decoding below (e.g. strict CSP or unsupported format)
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode embedded GLB image (${im.mimeType})`));
    if (im.dataUri) {
      img.src = im.dataUri;
    } else {
      img.src = `data:${im.mimeType};base64,${uint8ToBase64(im.bytes)}`;
    }
  });
}

function getDecodedImageSize(img: DecodedImage): { w: number; h: number } {
  if (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement) {
    return { w: img.naturalWidth || img.width || 0, h: img.naturalHeight || img.height || 0 };
  }
  return { w: img.width || 0, h: img.height || 0 };
}

function align4Bytes(src: Uint8Array, padByte: number): Uint8Array {
  const rem = src.length % 4;
  if (rem === 0) return src;
  const out = new Uint8Array(src.length + (4 - rem));
  out.set(src, 0);
  out.fill(padByte, src.length);
  return out;
}

function resolveTextureSource(
  texDef: { source?: number; extensions?: { EXT_texture_webp?: { source?: number } } } | undefined
): number | undefined {
  if (!texDef) return undefined;
  if (typeof texDef.source === 'number') return texDef.source;
  const webpSource = texDef.extensions?.EXT_texture_webp?.source;
  return typeof webpSource === 'number' ? webpSource : undefined;
}

/**
 * Parses a glTF 2.0 GLB buffer, extracts ALL embedded bufferView/data-URI images AND maps every
 * PBR material slot (`baseColor`, `metallicRoughness`, `normal`, `occlusion`, `emissive`) per
 * material index, then strips image/texture references while preserving `skins`, `nodes`,
 * `animations`, `meshes`, `accessors`, and `bufferViews` intact.
 *
 * Completely bypasses GLTFLoader's `URL.createObjectURL(blob)` + `fetch(blob:...)` path so
 * embedded textures never break into solid white inside strict CSP iframes (Google Drive preview)
 * or Safari `file://` builds.
 */
function extractAndStripGlbImages(arrayBuffer: ArrayBuffer): StrippedGlbResult | null {
  if (arrayBuffer.byteLength < 20) return null;
  const view = new DataView(arrayBuffer);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) return null; // 'glTF'

  let off = 12;
  let jsonChunkBytes: Uint8Array | null = null;
  let binChunkBytes: Uint8Array | null = null;
  const fullBytes = new Uint8Array(arrayBuffer);

  while (off + 8 <= arrayBuffer.byteLength) {
    const chunkLen = view.getUint32(off, true);
    const chunkType = view.getUint32(off + 4, true);
    off += 8;
    if (off + chunkLen > arrayBuffer.byteLength) break;
    if (chunkType === 0x4e4f534a) {
      jsonChunkBytes = fullBytes.subarray(off, off + chunkLen);
    } else if (chunkType === 0x004e4942) {
      binChunkBytes = fullBytes.subarray(off, off + chunkLen);
    }
    off += chunkLen;
  }

  if (!jsonChunkBytes || !binChunkBytes) return null;

  const decoder = new TextDecoder();
  const gltfJson = JSON.parse(decoder.decode(jsonChunkBytes)) as {
    images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
    textures?: Array<{ source?: number; extensions?: { EXT_texture_webp?: { source?: number } } }>;
    bufferViews?: Array<{ byteOffset?: number; byteLength?: number }>;
    materials?: Array<{
      pbrMetallicRoughness?: {
        baseColorTexture?: { index?: number };
        metallicRoughnessTexture?: { index?: number };
        roughnessFactor?: number;
        metallicFactor?: number;
        [k: string]: unknown;
      };
      normalTexture?: { index?: number; scale?: number };
      emissiveTexture?: { index?: number };
      occlusionTexture?: { index?: number; strength?: number };
      extras?: Record<string, unknown>;
      [k: string]: unknown;
    }>;
  };

  const images: ExtractedGlbImage[] = [];
  const rawImages = gltfJson.images ?? [];
  const bufferViews = gltfJson.bufferViews ?? [];
  const rawTextures = gltfJson.textures ?? [];
  const materialSlots = new Map<number, MaterialTextureSlots>();

  for (let i = 0; i < rawImages.length; i++) {
    const im = rawImages[i];
    if (typeof im.uri === 'string' && im.uri.startsWith('data:')) {
      images.push({
        bytes: new Uint8Array(0),
        mimeType: im.mimeType || 'image/jpeg',
        dataUri: im.uri,
      });
      continue;
    }
    if (im.bufferView === undefined) {
      images.push({ bytes: new Uint8Array(0), mimeType: im.mimeType || 'image/jpeg' });
      continue;
    }
    const bv = bufferViews[im.bufferView];
    if (!bv) {
      images.push({ bytes: new Uint8Array(0), mimeType: im.mimeType || 'image/jpeg' });
      continue;
    }
    const bOff = bv.byteOffset ?? 0;
    const bLen = bv.byteLength ?? 0;
    const extracted = binChunkBytes.slice(bOff, bOff + bLen);
    images.push({ bytes: extracted, mimeType: im.mimeType || 'image/jpeg' });
  }

  const rawMaterials = gltfJson.materials ?? [];
  for (let mIdx = 0; mIdx < rawMaterials.length; mIdx++) {
    const mat = rawMaterials[mIdx];
    const pbr = mat.pbrMetallicRoughness;
    const baseTexIdx = pbr?.baseColorTexture?.index;
    const mrTexIdx = pbr?.metallicRoughnessTexture?.index;
    const normTexIdx = mat.normalTexture?.index;
    const occTexIdx = mat.occlusionTexture?.index;
    const emisTexIdx = mat.emissiveTexture?.index;

    materialSlots.set(mIdx, {
      baseColor: baseTexIdx !== undefined ? resolveTextureSource(rawTextures[baseTexIdx]) : undefined,
      metallicRoughness: mrTexIdx !== undefined ? resolveTextureSource(rawTextures[mrTexIdx]) : undefined,
      normal: normTexIdx !== undefined ? resolveTextureSource(rawTextures[normTexIdx]) : undefined,
      normalScale: typeof mat.normalTexture?.scale === 'number' ? mat.normalTexture.scale : 1.0,
      occlusion: occTexIdx !== undefined ? resolveTextureSource(rawTextures[occTexIdx]) : undefined,
      occlusionStrength: typeof mat.occlusionTexture?.strength === 'number' ? mat.occlusionTexture.strength : 1.0,
      emissive: emisTexIdx !== undefined ? resolveTextureSource(rawTextures[emisTexIdx]) : undefined,
      roughnessFactor: typeof pbr?.roughnessFactor === 'number' ? pbr.roughnessFactor : undefined,
      metallicFactor: typeof pbr?.metallicFactor === 'number' ? pbr.metallicFactor : undefined,
    });

    // Stamp material index onto extras so GLTFLoader copies it directly into threeMat.userData
    mat.extras = {
      ...(mat.extras && typeof mat.extras === 'object' ? mat.extras : {}),
      __scarplineMatIdx: mIdx,
    };

    if (pbr && 'baseColorTexture' in pbr) delete pbr.baseColorTexture;
    if (pbr && 'metallicRoughnessTexture' in pbr) delete pbr.metallicRoughnessTexture;
    if ('normalTexture' in mat) delete mat.normalTexture;
    if ('emissiveTexture' in mat) delete mat.emissiveTexture;
    if ('occlusionTexture' in mat) delete mat.occlusionTexture;
  }

  gltfJson.images = [];
  gltfJson.textures = [];

  const encoder = new TextEncoder();
  const newJsonBytes = align4Bytes(encoder.encode(JSON.stringify(gltfJson)), 0x20);
  const newBinBytes = align4Bytes(binChunkBytes, 0x00);
  const totalLen = 12 + 8 + newJsonBytes.length + 8 + newBinBytes.length;

  const patched = new ArrayBuffer(totalLen);
  const outBytes = new Uint8Array(patched);
  const outView = new DataView(patched);
  outView.setUint32(0, 0x46546c67, true); // 'glTF'
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);
  outView.setUint32(12, newJsonBytes.length, true);
  outView.setUint32(16, 0x4e4f534a, true); // 'JSON'
  outBytes.set(newJsonBytes, 20);
  const binHeaderOff = 20 + newJsonBytes.length;
  outView.setUint32(binHeaderOff, newBinBytes.length, true);
  outView.setUint32(binHeaderOff + 4, 0x004e4942, true); // 'BIN\0'
  outBytes.set(newBinBytes, binHeaderOff + 8);

  return { patchedBuffer: patched, images, materialSlots };
}

async function decodeAllExtractedImages(
  stripped: StrippedGlbResult | null,
  label: string
): Promise<Map<number, DecodedImage>> {
  const decoded = new Map<number, DecodedImage>();
  if (!stripped) return decoded;
  for (let i = 0; i < stripped.images.length; i++) {
    const im = stripped.images[i];
    if (!im.dataUri && im.bytes.length < 16) continue;
    try {
      const img = await decodeExtractedImage(im);
      decoded.set(i, img);
    } catch (err) {
      console.warn(`[ModelLibrary] Embedded texture decode failed for ${label} image[${i}]:`, err);
    }
  }
  return decoded;
}

function makeGltfTexture(img: DecodedImage, isSRGB: boolean, anisotropy: number): THREE.Texture {
  const tex = new THREE.Texture(img as HTMLImageElement);
  tex.flipY = false;
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.max(1, anisotropy);
  tex.userData.sharedTexture = true;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackArmorMaps(spec: ModelSpec, anisotropy: number): VehiclePbrMaps {
  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;

  const base = new THREE.Color(spec.fallbackHex);
  const br = Math.round(base.r * 255);
  const bg = Math.round(base.g * 255);
  const bb = Math.round(base.b * 255);
  cCtx.fillStyle = `rgb(${br},${bg},${bb})`;
  cCtx.fillRect(0, 0, size, size);

  cCtx.fillStyle = `rgba(${clampByte(br * 0.62)},${clampByte(bg * 0.64)},${clampByte(bb * 0.56)},0.65)`;
  for (let i = 0; i < 14; i++) {
    const x = ((i * 73) % size) - 20;
    const y = ((i * 47) % size) - 20;
    cCtx.beginPath();
    cCtx.ellipse(x, y, 28 + (i % 4) * 10, 18 + (i % 3) * 8, i * 0.5, 0, Math.PI * 2);
    cCtx.fill();
  }
  cCtx.strokeStyle = 'rgba(20, 22, 18, 0.35)';
  cCtx.lineWidth = 2;
  for (let g = 0; g < size; g += 64) {
    cCtx.strokeRect(g + 2, 2, 60, size - 4);
    cCtx.beginPath();
    cCtx.moveTo(0, g);
    cCtx.lineTo(size, g);
    cCtx.stroke();
  }

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  bCtx.strokeStyle = '#404040';
  bCtx.lineWidth = 2;
  for (let g = 0; g < size; g += 64) {
    bCtx.strokeRect(g + 2, 2, 60, size - 4);
  }

  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;
  rCtx.fillStyle = '#b4b4b4';
  rCtx.fillRect(0, 0, size, size);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = Math.max(1, anisotropy);
  map.userData.sharedTexture = true;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.flipY = false;
  bumpMap.userData.sharedTexture = true;
  bumpMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.flipY = false;
  roughnessMap.userData.sharedTexture = true;
  roughnessMap.needsUpdate = true;

  return { map, bumpMap, roughnessMap, hasNativePbr: false };
}

/**
 * Calibrates vehicle/prop hull albedo using the 75th percentile luminance (ignoring black UV padding
 * and dark undercarriage/tracks) and applies European theater camo grading. Used ONLY for legacy
 * baseColor-only Trellis vehicle GLBs without native PBR normal/roughness maps.
 */
function buildGradedAlbedoCanvas(img: DecodedImage, spec: ModelSpec): { canvas: HTMLCanvasElement; rawLum: Float32Array } {
  const { w } = getDecodedImageSize(img);
  const size = Math.min(1024, Math.max(512, w || 512));
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  cCtx.drawImage(img, 0, 0, size, size);

  const imgData = cCtx.getImageData(0, 0, size, size);
  const data = imgData.data;

  const hist = new Uint32Array(256);
  let totalHullSamples = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r + g + b <= 24) continue;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum < 34) continue;
    hist[clampByte(lum)]++;
    totalHullSamples++;
  }

  let p75 = spec.targetP75;
  if (totalHullSamples >= 64) {
    const targetRank = totalHullSamples * 0.75;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= targetRank) {
        p75 = Math.max(24, v);
        break;
      }
    }
  }

  const gamma = Math.max(0.58, Math.min(1.18, Math.log(spec.targetP75 / 255) / Math.log(p75 / 255)));
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    lut[v] = clampByte(Math.pow(v / 255, gamma) * 255);
  }

  const pSize = 256;
  const rawLum = new Float32Array(pSize * pSize);
  const stride = Math.max(1, Math.floor(size / pSize));
  for (let y = 0; y < pSize; y++) {
    const sy = Math.min(size - 1, y * stride);
    for (let x = 0; x < pSize; x++) {
      const sx = Math.min(size - 1, x * stride);
      const o = (sy * size + sx) * 4;
      rawLum[y * pSize + x] = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
    }
  }

  const [tr, tg, tb] = spec.tintRgb;
  for (let i = 0; i < data.length; i += 4) {
    const r0 = data[i];
    const g0 = data[i + 1];
    const b0 = data[i + 2];
    const origLum = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;

    let r = lut[r0];
    let g = lut[g0];
    let b = lut[b0];

    const tintW = smoothstep(34, 82, origLum);
    r = clampByte(r * (1 - tintW + tintW * tr));
    g = clampByte(g * (1 - tintW + tintW * tg));
    b = clampByte(b * (1 - tintW + tintW * tb));

    const gradedLum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (gradedLum > 168) {
      const compress = (168 + (gradedLum - 168) * 0.42) / gradedLum;
      r = clampByte(r * compress);
      g = clampByte(g * compress);
      b = clampByte(b * compress);
    }

    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  cCtx.putImageData(imgData, 0, 0);
  return { canvas: cCanvas, rawLum };
}

function buildSyntheticReliefMaps(rawLum: Float32Array, anisotropy: number): {
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const pSize = 256;
  const bCanvas = document.createElement('canvas');
  bCanvas.width = pSize;
  bCanvas.height = pSize;
  const bCtx = bCanvas.getContext('2d')!;
  const bOut = bCtx.createImageData(pSize, pSize);
  const bd = bOut.data;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = pSize;
  rCanvas.height = pSize;
  const rCtx = rCanvas.getContext('2d')!;
  const rOut = rCtx.createImageData(pSize, pSize);
  const rd = rOut.data;

  const sampleLum = (x: number, y: number): number => {
    const cx = x < 0 ? 0 : x >= pSize ? pSize - 1 : x;
    const cy = y < 0 ? 0 : y >= pSize ? pSize - 1 : y;
    return rawLum[cy * pSize + cx];
  };

  for (let y = 0; y < pSize; y++) {
    for (let x = 0; x < pSize; x++) {
      const tl = sampleLum(x - 1, y - 1);
      const t = sampleLum(x, y - 1);
      const trL = sampleLum(x + 1, y - 1);
      const l = sampleLum(x - 1, y);
      const c = sampleLum(x, y);
      const rt = sampleLum(x + 1, y);
      const bl = sampleLum(x - 1, y + 1);
      const b = sampleLum(x, y + 1);
      const br = sampleLum(x + 1, y + 1);

      const gx = -tl - 2 * l - bl + trL + 2 * rt + br;
      const gy = -tl - 2 * t - trL + bl + 2 * b + br;
      const edge = Math.min(1, Math.hypot(gx, gy) / 180);

      const bv = clampByte(120 + (c - 90) * 0.48 + edge * 36);
      const o = (y * pSize + x) * 4;
      bd[o] = bv;
      bd[o + 1] = bv;
      bd[o + 2] = bv;
      bd[o + 3] = 255;

      const rv = c < 42 ? 235 : clampByte(184 - smoothstep(45, 160, c) * 20 - edge * 48);
      rd[o] = rv;
      rd[o + 1] = rv;
      rd[o + 2] = rv;
      rd[o + 3] = 255;
    }
  }
  bCtx.putImageData(bOut, 0, 0);
  rCtx.putImageData(rOut, 0, 0);

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.flipY = false;
  bumpMap.anisotropy = Math.min(4, Math.max(1, anisotropy));
  bumpMap.userData.sharedTexture = true;
  bumpMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.flipY = false;
  roughnessMap.anisotropy = Math.min(4, Math.max(1, anisotropy));
  roughnessMap.userData.sharedTexture = true;
  roughnessMap.needsUpdate = true;

  return { bumpMap, roughnessMap };
}

function buildMaterialPbrMaps(
  slots: MaterialTextureSlots | undefined,
  decodedImages: Map<number, DecodedImage>,
  anisotropy: number,
  ownedTextures: THREE.Texture[],
  gradeSpec?: ModelSpec,
  allowSingleImageFallback = false
): VehiclePbrMaps | null {
  const baseIdx = slots?.baseColor;
  const baseImg =
    baseIdx !== undefined
      ? decodedImages.get(baseIdx) ?? null
      : allowSingleImageFallback && decodedImages.size === 1
        ? decodedImages.values().next().value ?? null
        : null;

  const normImg = slots?.normal !== undefined ? decodedImages.get(slots.normal) ?? null : null;
  const mrImg = slots?.metallicRoughness !== undefined ? decodedImages.get(slots.metallicRoughness) ?? null : null;
  const occImg = slots?.occlusion !== undefined ? decodedImages.get(slots.occlusion) ?? null : null;
  const emisImg = slots?.emissive !== undefined ? decodedImages.get(slots.emissive) ?? null : null;

  if (!baseImg && !normImg && !mrImg) return null;

  const hasNativePbr = Boolean(normImg || mrImg);
  let map: THREE.Texture;
  let bumpMap: THREE.Texture | undefined;
  let roughnessMap: THREE.Texture | undefined;
  let metalnessMap: THREE.Texture | undefined;
  let normalMap: THREE.Texture | undefined;
  let aoMap: THREE.Texture | undefined;
  let emissiveMap: THREE.Texture | undefined;

  if (baseImg && gradeSpec && !hasNativePbr) {
    // Legacy single-albedo Trellis GLB: apply theater armor grading + synthetic Sobel bump/roughness
    const { canvas, rawLum } = buildGradedAlbedoCanvas(baseImg, gradeSpec);
    map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false;
    map.anisotropy = Math.max(1, anisotropy);
    map.userData.sharedTexture = true;
    map.needsUpdate = true;
    const synth = buildSyntheticReliefMaps(rawLum, anisotropy);
    bumpMap = synth.bumpMap;
    roughnessMap = synth.roughnessMap;
    ownedTextures.push(map, bumpMap, roughnessMap);
  } else {
    // Native PBR GLB: keep calibrated PBR albedo intact and skip 256x256 Sobel synthesis completely
    if (baseImg) {
      map = makeGltfTexture(baseImg, true, anisotropy);
      ownedTextures.push(map);
    } else {
      const fallback = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
      fallback.colorSpace = THREE.SRGBColorSpace;
      fallback.userData.sharedTexture = true;
      fallback.needsUpdate = true;
      map = fallback;
      ownedTextures.push(map);
    }

    if (normImg) {
      normalMap = makeGltfTexture(normImg, false, anisotropy);
      ownedTextures.push(normalMap);
    }
    if (mrImg) {
      const mrTex = makeGltfTexture(mrImg, false, anisotropy);
      roughnessMap = mrTex;
      metalnessMap = mrTex;
      ownedTextures.push(mrTex);
    }
    if (occImg) {
      aoMap = makeGltfTexture(occImg, false, anisotropy);
      ownedTextures.push(aoMap);
    }
    if (emisImg) {
      emissiveMap = makeGltfTexture(emisImg, true, anisotropy);
      ownedTextures.push(emissiveMap);
    }
  }

  return {
    map,
    bumpMap,
    normalMap,
    normalScale: slots?.normalScale ?? 1.0,
    roughnessMap,
    metalnessMap,
    aoMap,
    aoStrength: slots?.occlusionStrength ?? 1.0,
    emissiveMap,
    hasNativePbr,
  };
}

function bindDecodedPbrToScene(
  rawScene: THREE.Group,
  stripped: StrippedGlbResult | null,
  decodedImages: Map<number, DecodedImage>,
  anisotropy: number,
  envMap: THREE.Texture | null,
  envMapIntensity: number,
  ownedGeometries: THREE.BufferGeometry[],
  ownedMaterials: THREE.Material[],
  ownedTextures: THREE.Texture[],
  opts: {
    gradeSpec?: ModelSpec;
    fallbackSpec?: ModelSpec;
    defaultRoughness?: number;
    defaultMetalness?: number;
    disableFrustumCulled?: boolean;
    colorScale?: number;
  } = {}
): void {
  const seenGeo = new Set<THREE.BufferGeometry>();
  const seenMat = new Set<THREE.Material>();
  const builtPerMatIdx = new Map<number, VehiclePbrMaps | null>();
  const hasMultipleMaterials = (stripped?.materialSlots.size ?? 0) > 1;
  const sceneHasNoDecodedTextures = decodedImages.size === 0;
  let fallbackMatIdx = 0;

  rawScene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    if (opts.disableFrustumCulled) {
      obj.frustumCulled = false;
    }

    if (obj.geometry && !seenGeo.has(obj.geometry)) {
      seenGeo.add(obj.geometry);
      if (!obj.geometry.attributes.normal) {
        obj.geometry.computeVertexNormals();
      }
      obj.geometry.userData.sharedGeometry = true;
      ownedGeometries.push(obj.geometry);
    }

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || seenMat.has(m)) continue;
      seenMat.add(m);
      m.userData.sharedMaterial = true;
      ownedMaterials.push(m);

      if (!(m instanceof THREE.MeshStandardMaterial)) continue;

      const taggedIdx = typeof m.userData?.__scarplineMatIdx === 'number' ? m.userData.__scarplineMatIdx : fallbackMatIdx++;
      const slots = hasMultipleMaterials
        ? stripped?.materialSlots.get(taggedIdx)
        : stripped?.materialSlots.get(taggedIdx) ?? stripped?.materialSlots.get(0);

      let pbr = builtPerMatIdx.get(taggedIdx);
      if (pbr === undefined) {
        pbr = buildMaterialPbrMaps(
          slots,
          decodedImages,
          anisotropy,
          ownedTextures,
          opts.gradeSpec,
          !hasMultipleMaterials
        );
        if (!pbr && sceneHasNoDecodedTextures && opts.fallbackSpec) {
          pbr = createFallbackArmorMaps(opts.fallbackSpec, anisotropy);
          ownedTextures.push(pbr.map);
          if (pbr.bumpMap) ownedTextures.push(pbr.bumpMap);
          if (pbr.roughnessMap) ownedTextures.push(pbr.roughnessMap);
        }
        builtPerMatIdx.set(taggedIdx, pbr);
      }

      m.flatShading = false;
      m.envMap = envMap;
      m.envMapIntensity = envMapIntensity;
      m.userData.targetEnvMapIntensity = envMapIntensity;

      if (pbr) {
        m.color.setHex(0xffffff);
        if (opts.colorScale !== undefined && opts.colorScale !== 1.0) {
          m.color.multiplyScalar(opts.colorScale);
        }
        m.map = pbr.map;
        if (pbr.normalMap) {
          m.normalMap = pbr.normalMap;
          const ns = pbr.normalScale ?? 1.0;
          m.normalScale.set(ns, ns);
          m.bumpMap = null;
        } else if (pbr.bumpMap) {
          m.bumpMap = pbr.bumpMap;
          m.bumpScale = 0.045;
        }
        if (pbr.roughnessMap) {
          m.roughnessMap = pbr.roughnessMap;
          m.roughness = pbr.hasNativePbr ? (slots?.roughnessFactor ?? 1.0) : (opts.defaultRoughness ?? 0.86);
        } else {
          m.roughness = slots?.roughnessFactor ?? opts.defaultRoughness ?? 0.84;
        }
        if (pbr.metalnessMap) {
          m.metalnessMap = pbr.metalnessMap;
          m.metalness = slots?.metallicFactor ?? 1.0;
        } else {
          m.metalness = slots?.metallicFactor ?? opts.defaultMetalness ?? 0.22;
        }
        if (pbr.aoMap) {
          m.aoMap = pbr.aoMap;
          m.aoMapIntensity = pbr.aoStrength ?? 1.0;
        }
        if (pbr.emissiveMap) {
          m.emissiveMap = pbr.emissiveMap;
          if (m.emissive.getHex() === 0) m.emissive.setHex(0xffffff);
        }
      }
      m.needsUpdate = true;
    }
  });
}

function updateTexturesAnisotropy(textures: THREE.Texture[], anisotropy: number): void {
  const clamped = Math.max(1, Math.floor(anisotropy));
  for (const t of textures) {
    if (t.anisotropy !== clamped) {
      t.anisotropy = clamped;
      t.needsUpdate = true;
    }
  }
}

function extractHullOnlyBox(hullNode: THREE.Object3D): THREE.Box3 {
  const hullBox = new THREE.Box3();
  const meshBox = new THREE.Box3();
  const visit = (node: THREE.Object3D): void => {
    const nm = node.name;
    if (
      nm === 'Turret' ||
      nm === 'Barrel' ||
      nm === 'Muzzle' ||
      nm === 'Boom' ||
      nm === 'Stick' ||
      nm === 'Bucket'
    ) {
      return;
    }
    if (node instanceof THREE.Mesh && node.geometry) {
      node.geometry.computeBoundingBox();
      if (node.geometry.boundingBox) {
        meshBox.copy(node.geometry.boundingBox);
        meshBox.applyMatrix4(node.matrixWorld);
        hullBox.union(meshBox);
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(hullNode);
  return hullBox;
}

function resolveVehicleRigFromClone(root: THREE.Group): VehicleRigInstance {
  let hull: THREE.Object3D | undefined;
  let turret: THREE.Object3D | undefined;
  let barrel: THREE.Object3D | undefined;
  let muzzle: THREE.Object3D | undefined;
  let boom: THREE.Object3D | undefined;
  let stick: THREE.Object3D | undefined;
  let bucket: THREE.Object3D | undefined;
  const wheels: THREE.Object3D[] = [];
  const cargoNodes: THREE.Object3D[] = [];

  root.traverse((obj) => {
    const name = obj.name;
    if (!name) return;
    if (name === 'Hull' && !hull) hull = obj;
    else if (name === 'Turret' && !turret) turret = obj;
    else if (name === 'Barrel' && !barrel) barrel = obj;
    else if (name === 'Muzzle' && !muzzle) muzzle = obj;
    else if (name === 'Boom' && !boom) boom = obj;
    else if (name === 'Stick' && !stick) stick = obj;
    else if (name === 'Bucket' && !bucket) bucket = obj;
    else if (/^Wheel_[LR]\d+$/i.test(name)) wheels.push(obj);
    else if (/^Cargo_\d+$/i.test(name)) cargoNodes.push(obj);
  });

  wheels.sort((a, b) => a.name.localeCompare(b.name));
  cargoNodes.sort((a, b) => {
    const na = parseInt(a.name.replace(/\D+/g, ''), 10) || 0;
    const nb = parseInt(b.name.replace(/\D+/g, ''), 10) || 0;
    return na - nb;
  });

  if (barrel) barrel.userData.baseZ = barrel.position.z;
  if (boom) boom.userData.baseRotX = boom.rotation.x;
  if (stick) stick.userData.baseRotX = stick.rotation.x;
  if (bucket) bucket.userData.baseRotX = bucket.rotation.x;

  const hasNativeRig = Boolean(
    turret || barrel || boom || stick || bucket || wheels.length > 0 || cargoNodes.length > 0
  );

  return {
    root,
    hull,
    turret,
    barrel,
    muzzle,
    boom,
    stick,
    bucket,
    wheels,
    cargoNodes,
    hasNativeRig,
  };
}

interface SharedVehicleCache {
  loader: GLTFLoader;
  templatesByKey: Map<string, THREE.Group>;
  propKitTemplates: Map<PropKitModelKind, THREE.Group>;
  inFlightByKey: Map<string, Promise<void>>;
  ownedTextures: THREE.Texture[];
  ownedGeometries: THREE.BufferGeometry[];
  ownedMaterials: THREE.Material[];
  envMap: THREE.Texture | null;
  maxAnisotropy: number;
  loadedCount: number;
  texturedCount: number;
  loadedVersion: number;
  refCount: number;
}

let sharedVehicleCache: SharedVehicleCache | null = null;

function acquireSharedVehicleCache(): SharedVehicleCache {
  if (!sharedVehicleCache) {
    sharedVehicleCache = {
      loader: createConfiguredGltfLoader(),
      templatesByKey: new Map<string, THREE.Group>(),
      propKitTemplates: new Map<PropKitModelKind, THREE.Group>(),
      inFlightByKey: new Map<string, Promise<void>>(),
      ownedTextures: [],
      ownedGeometries: [],
      ownedMaterials: [],
      envMap: null,
      maxAnisotropy: 4,
      loadedCount: 0,
      texturedCount: 0,
      loadedVersion: 0,
      refCount: 0,
    };
  }
  sharedVehicleCache.refCount++;
  return sharedVehicleCache;
}

function releaseSharedVehicleCache(cache: SharedVehicleCache): void {
  cache.refCount = Math.max(0, cache.refCount - 1);
  if (cache.refCount === 0 && sharedVehicleCache === cache) {
    for (const g of cache.ownedGeometries) g.dispose();
    for (const m of cache.ownedMaterials) m.dispose();
    for (const t of cache.ownedTextures) t.dispose();
    cache.ownedGeometries.length = 0;
    cache.ownedMaterials.length = 0;
    cache.ownedTextures.length = 0;
    cache.templatesByKey.clear();
    cache.propKitTemplates.clear();
    cache.inFlightByKey.clear();
    sharedVehicleCache = null;
  }
}

/**
 * Loads, normalizes, and caches modular PBR 3D GLB vehicle models and tactical prop kits
 * using a ref-counted shared module cache so multiple consumers (`UnitRenderer`,
 * `TerrainMeshManager`) fetch and decode each GLB exactly once.
 */
export class ModelLibrary {
  private readonly cache: SharedVehicleCache;
  private disposed = false;

  constructor(autoStart = true) {
    this.cache = acquireSharedVehicleCache();
    if (autoStart) {
      void this.preloadAll();
    }
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.cache.envMap = tex;
    for (const m of this.cache.ownedMaterials) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMap = tex;
        m.envMapIntensity =
          typeof m.userData.targetEnvMapIntensity === 'number'
            ? m.userData.targetEnvMapIntensity
            : 0.45;
        m.needsUpdate = true;
      }
    }
  }

  public setMaxAnisotropy(n: number): void {
    this.cache.maxAnisotropy = Math.max(1, Math.floor(n));
    updateTexturesAnisotropy(this.cache.ownedTextures, this.cache.maxAnisotropy);
  }

  public async preloadAll(): Promise<void> {
    await Promise.all([
      ...UNIQUE_KINDS.map((kind) => this.loadKind(kind)),
      ...PROP_KIT_KINDS.map((kind) => this.loadPropKit(kind)),
    ]);
  }

  public ensureLoaded(kind: VehicleUnitKind): void {
    void this.loadKind(kind);
  }

  public ensurePropKitLoaded(kind: PropKitModelKind): void {
    void this.loadPropKit(kind);
  }

  private async loadKind(kind: VehicleUnitKind): Promise<void> {
    const spec = MODEL_SPECS[kind];
    if (!spec || this.disposed) return;
    const cacheKey = spec.customKey;
    if (this.cache.templatesByKey.has(cacheKey)) return;

    const existingPromise = this.cache.inFlightByKey.get(cacheKey);
    if (existingPromise) {
      await existingPromise;
      return;
    }

    const job = (async () => {
      try {
        const customMap = await loadCustomAssetManifest();
        const customUrl = customMap[spec.customKey];
        const urlToLoad = customUrl || spec.url;

        let arrayBuffer: ArrayBuffer;
        try {
          arrayBuffer = await loadBinaryAsset(urlToLoad);
        } catch {
          if (customUrl) {
            arrayBuffer = await loadBinaryAsset(spec.url);
          } else {
            throw new Error(`Failed to fetch ${spec.url}`);
          }
        }
        if (this.cache.refCount <= 0) return;

        const stripped = extractAndStripGlbImages(arrayBuffer);
        const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;
        const decodedImages = await decodeAllExtractedImages(stripped, kind);
        if (this.cache.refCount <= 0) return;

        const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          this.cache.loader.parse(parseBuf, '', (res) => resolve(res), (err) => reject(err));
        });
        if (this.cache.refCount <= 0) return;

        const normalized = this.normalizeScene(gltf.scene, spec, stripped, decodedImages);
        this.cache.templatesByKey.set(cacheKey, normalized);
        this.cache.loadedCount++;
        if (this.isTemplateTextured(normalized)) {
          this.cache.texturedCount++;
        }
        this.cache.loadedVersion++;
      } catch (err) {
        console.warn(`[ModelLibrary] Failed to load GLB for ${kind}, keeping procedural fallback:`, err);
      } finally {
        this.cache.inFlightByKey.delete(cacheKey);
      }
    })();

    this.cache.inFlightByKey.set(cacheKey, job);
    await job;
  }

  private async loadPropKit(kind: PropKitModelKind): Promise<void> {
    const spec = PROP_KIT_SPECS[kind];
    if (!spec || this.disposed) return;
    if (this.cache.propKitTemplates.has(kind)) return;

    const flightKey = `propkit:${kind}`;
    const existingPromise = this.cache.inFlightByKey.get(flightKey);
    if (existingPromise) {
      await existingPromise;
      return;
    }

    const job = (async () => {
      try {
        const customMap = await loadCustomAssetManifest();
        const customUrl = customMap[spec.customKey];
        const urlToLoad = customUrl || spec.url;

        let arrayBuffer: ArrayBuffer;
        try {
          arrayBuffer = await loadBinaryAsset(urlToLoad);
        } catch {
          if (customUrl) {
            arrayBuffer = await loadBinaryAsset(spec.url);
          } else {
            throw new Error(`Failed to fetch ${spec.url}`);
          }
        }
        if (this.cache.refCount <= 0) return;

        const stripped = extractAndStripGlbImages(arrayBuffer);
        const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;
        const decodedImages = await decodeAllExtractedImages(stripped, `propkit:${kind}`);
        if (this.cache.refCount <= 0) return;

        const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          this.cache.loader.parse(parseBuf, '', (res) => resolve(res), (err) => reject(err));
        });
        if (this.cache.refCount <= 0) return;

        const normalized = this.normalizeScene(gltf.scene, spec, stripped, decodedImages, true);
        this.cache.propKitTemplates.set(kind, normalized);
        this.cache.loadedVersion++;
      } catch (err) {
        console.warn(`[ModelLibrary] Failed to load prop kit GLB for ${kind}:`, err);
      } finally {
        this.cache.inFlightByKey.delete(flightKey);
      }
    })();

    this.cache.inFlightByKey.set(flightKey, job);
    await job;
  }

  private isTemplateTextured(tpl: THREE.Group): boolean {
    let meshCount = 0;
    let texturedMeshes = 0;
    tpl.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      meshCount++;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const ok = mats.some((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial) || !m.map) return false;
        const im = m.map.image as { width?: number; height?: number } | undefined;
        return Boolean(im && (im.width ?? 0) > 0 && (im.height ?? 0) > 0);
      });
      if (ok) texturedMeshes++;
    });
    return meshCount > 0 && texturedMeshes > 0;
  }

  private normalizeScene(
    rawScene: THREE.Group,
    spec: ModelSpec,
    stripped: StrippedGlbResult | null,
    decodedImages: Map<number, DecodedImage>,
    skipArmorGrade = false
  ): THREE.Group {
    const pivot = new THREE.Group();
    const inner = new THREE.Group();
    rawScene.rotation.y = spec.rotY;
    inner.add(rawScene);
    inner.updateMatrixWorld(true);

    const hullNode = skipArmorGrade ? undefined : rawScene.getObjectByName('Hull');
    let refBox: THREE.Box3;
    let groundMinY: number;

    if (hullNode) {
      const hullOnlyBox = extractHullOnlyBox(hullNode);
      const fullBox = new THREE.Box3().setFromObject(inner);
      refBox = hullOnlyBox.isEmpty() ? fullBox : hullOnlyBox;
      groundMinY = Math.min(fullBox.min.y, refBox.min.y);
    } else {
      refBox = new THREE.Box3().setFromObject(inner);
      groundMinY = refBox.min.y;
    }

    const size = refBox.getSize(new THREE.Vector3());
    const center = refBox.getCenter(new THREE.Vector3());
    const longestHoriz = Math.max(size.x, size.z, 0.001);
    const scale = spec.lengthM / longestHoriz;

    inner.scale.setScalar(scale);
    inner.position.set(-center.x * scale, -groundMinY * scale, -center.z * scale);
    pivot.add(inner);

    bindDecodedPbrToScene(
      rawScene,
      stripped,
      decodedImages,
      this.cache.maxAnisotropy,
      this.cache.envMap,
      0.45,
      this.cache.ownedGeometries,
      this.cache.ownedMaterials,
      this.cache.ownedTextures,
      {
        gradeSpec: skipArmorGrade ? undefined : spec,
        fallbackSpec: spec,
        defaultRoughness: 0.86,
        defaultMetalness: 0.24,
      }
    );

    pivot.updateMatrixWorld(true);
    return pivot;
  }

  /** Returns a freshly cloned normalized `.glb` vehicle hierarchy, or `null` if still loading/failed. */
  public getModel(kind: VehicleUnitKind): THREE.Group | null {
    const spec = MODEL_SPECS[kind];
    if (!spec) return null;
    const tpl = this.cache.templatesByKey.get(spec.customKey);
    if (!tpl) {
      this.ensureLoaded(kind);
      return null;
    }
    return tpl.clone(true);
  }

  /**
   * Returns a cloned vehicle hierarchy with resolved articulated pivot references
   * (`Hull`, `Turret`, `Barrel`, `Muzzle`, `Boom`, `Stick`, `Bucket`, `Wheel_*`, `Cargo_*`).
   * Un-rigged custom GLBs return cleanly with `hasNativeRig: false`.
   */
  public getVehicleRig(kind: VehicleUnitKind): VehicleRigInstance | null {
    const clone = this.getModel(kind);
    if (!clone) return null;
    return resolveVehicleRigFromClone(clone);
  }

  /** Returns a freshly cloned tactical prop kit GLB (`SANDBAG_WALL`, `BARBED_WIRE_COIL`, `SOLDIER_RIFLE_KIT`). */
  public getPropKitModel(kind: PropKitModelKind): THREE.Object3D | null {
    const tpl = this.cache.propKitTemplates.get(kind);
    if (!tpl) {
      this.ensurePropKitLoaded(kind);
      return null;
    }
    return tpl.clone(true);
  }

  public getLoadedCount(): number {
    return this.cache.loadedCount;
  }

  public getTexturedModelsCount(): number {
    return this.cache.texturedCount;
  }

  public getLoadedVersion(): number {
    return this.cache.loadedVersion;
  }

  public getTotalCount(): number {
    return UNIQUE_KINDS.length;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    releaseSharedVehicleCache(this.cache);
  }
}

const PROP_SPECS: Record<PropModelKind, ModelSpec> = {
  WRECKED_CAR: {
    url: PROP_MODEL_ASSETS.WRECKED_CAR,
    customKey: 'wrecked_car',
    lengthM: 4.35,
    rotY: 0,
    targetP75: 88,
    tintRgb: [0.84, 0.76, 0.7],
    fallbackHex: 0x5d6e75,
  },
  FIELD_GENERATOR: {
    url: PROP_MODEL_ASSETS.FIELD_GENERATOR,
    customKey: 'field_generator',
    lengthM: 2.55,
    rotY: 0,
    targetP75: 84,
    tintRgb: [0.82, 0.88, 0.76],
    fallbackHex: 0x4b5741,
  },
  FARM_TRACTOR: {
    url: PROP_MODEL_ASSETS.FARM_TRACTOR,
    customKey: 'farm_tractor',
    lengthM: 4.1,
    rotY: 0,
    targetP75: 90,
    tintRgb: [0.76, 0.84, 0.82],
    fallbackHex: 0x5a6e72,
  },
};

const PROP_KINDS: PropModelKind[] = ['WRECKED_CAR', 'FIELD_GENERATOR', 'FARM_TRACTOR'];

/**
 * Zero-`blob:` full-PBR loader for battlefield prop GLBs (wrecked car, field generator, farm tractor),
 * preserving native Tripo P2 baked `normalMap` and `metallicRoughnessMap` channels.
 */
export class PropModelLibrary {
  private readonly loader = createConfiguredGltfLoader();
  private readonly templatesByKind = new Map<PropModelKind, THREE.Group>();
  private readonly loadingKinds = new Set<PropModelKind>();
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private envMap: THREE.Texture | null = null;
  private maxAnisotropy = 4;

  private loadedCount = 0;
  private texturedCount = 0;
  private loadedVersion = 0;
  private disposed = false;

  constructor(autoStart = true) {
    if (autoStart) {
      for (const kind of PROP_KINDS) {
        this.ensureLoaded(kind);
      }
    }
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.envMap = tex;
    for (const m of this.ownedMaterials) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMap = tex;
        m.envMapIntensity =
          typeof m.userData.targetEnvMapIntensity === 'number'
            ? m.userData.targetEnvMapIntensity
            : 0.45;
        m.needsUpdate = true;
      }
    }
  }

  public setMaxAnisotropy(n: number): void {
    this.maxAnisotropy = Math.max(1, Math.floor(n));
    updateTexturesAnisotropy(this.ownedTextures, this.maxAnisotropy);
  }

  public ensureLoaded(kind: PropModelKind): void {
    if (this.disposed || this.templatesByKind.has(kind) || this.loadingKinds.has(kind)) return;
    const spec = PROP_SPECS[kind];
    if (!spec) return;
    this.loadingKinds.add(kind);
    void this.loadOne(kind, spec);
  }

  private async loadOne(kind: PropModelKind, spec: ModelSpec): Promise<void> {
    try {
      const customMap = await loadCustomAssetManifest();
      const customUrl = customMap[spec.customKey];
      const urlToLoad = customUrl || spec.url;

      let arrayBuffer: ArrayBuffer;
      try {
        arrayBuffer = await loadBinaryAsset(urlToLoad);
      } catch {
        if (customUrl) {
          arrayBuffer = await loadBinaryAsset(spec.url);
        } else {
          throw new Error(`Failed to fetch ${spec.url}`);
        }
      }
      if (this.disposed) return;

      const stripped = extractAndStripGlbImages(arrayBuffer);
      const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;
      const decodedImages = await decodeAllExtractedImages(stripped, kind);
      if (this.disposed) return;

      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        this.loader.parse(parseBuf, '', (res) => resolve(res), (err) => reject(err));
      });
      if (this.disposed) return;

      const pivot = this.normalizeScene(gltf.scene, spec, stripped, decodedImages);
      this.templatesByKind.set(kind, pivot);
      this.loadedCount++;
      if (decodedImages.size > 0) {
        this.texturedCount++;
      }
      this.loadedVersion++;
    } catch (err) {
      console.warn(`[PropModelLibrary] Failed to load prop GLB for ${kind}:`, err);
    } finally {
      this.loadingKinds.delete(kind);
    }
  }

  private normalizeScene(
    rawScene: THREE.Group,
    spec: ModelSpec,
    stripped: StrippedGlbResult | null,
    decodedImages: Map<number, DecodedImage>
  ): THREE.Group {
    const pivot = new THREE.Group();
    const inner = new THREE.Group();
    rawScene.rotation.y = spec.rotY;
    inner.add(rawScene);
    inner.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(inner);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const longestHoriz = Math.max(size.x, size.z, 0.001);
    const scale = spec.lengthM / longestHoriz;

    inner.scale.setScalar(scale);
    inner.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    pivot.add(inner);

    const isWreckedCar = spec.customKey === 'wrecked_car';
    bindDecodedPbrToScene(
      rawScene,
      stripped,
      decodedImages,
      this.maxAnisotropy,
      this.envMap,
      isWreckedCar ? 0.35 : 0.45,
      this.ownedGeometries,
      this.ownedMaterials,
      this.ownedTextures,
      {
        gradeSpec: spec,
        fallbackSpec: spec,
        defaultRoughness: 0.88,
        defaultMetalness: 0.22,
        colorScale: isWreckedCar ? 0.52 : 0.8,
      }
    );

    pivot.updateMatrixWorld(true);
    return pivot;
  }

  public getModel(kind: PropModelKind): THREE.Group | null {
    const tpl = this.templatesByKind.get(kind);
    if (!tpl) {
      this.ensureLoaded(kind);
      return null;
    }
    return tpl.clone(true);
  }

  public getPropModel(kind: PropModelKind): THREE.Group | null {
    return this.getModel(kind);
  }

  public getLoadedCount(): number {
    return this.loadedCount;
  }

  public getTexturedModelsCount(): number {
    return this.texturedCount;
  }

  public getLoadedVersion(): number {
    return this.loadedVersion;
  }

  public getTotalCount(): number {
    return PROP_KINDS.length;
  }

  public dispose(): void {
    this.disposed = true;
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.templatesByKind.clear();
  }
}

interface BaseBuildingSpec {
  url: string;
  customKey: string;
  /** Target horizontal XZ footprint (meters) — normalizes by max(size.x, size.z) so tall roof masts don't shrink the base! */
  footprintM: number;
  rotY: number;
}

const BASE_BUILDING_SPECS: Record<BuildingKind, BaseBuildingSpec> = {
  HQ: {
    url: BASE_BUILDING_MODEL_ASSETS.HQ,
    customKey: 'hq',
    footprintM: 12.2,
    rotY: Math.PI * 0.25,
  },
  FACTORY: {
    url: BASE_BUILDING_MODEL_ASSETS.FACTORY,
    customKey: 'factory',
    footprintM: 11.4,
    rotY: 0,
  },
  BARRACKS: {
    url: BASE_BUILDING_MODEL_ASSETS.BARRACKS,
    customKey: 'barracks',
    footprintM: 9.2,
    rotY: 0,
  },
  RESEARCH: {
    url: BASE_BUILDING_MODEL_ASSETS.RESEARCH,
    customKey: 'research',
    footprintM: 7.4,
    rotY: Math.PI * 0.25,
  },
  MEDIC_TENT: {
    url: BASE_BUILDING_MODEL_ASSETS.MEDIC_TENT,
    customKey: 'medic_tent',
    footprintM: 8.2,
    rotY: -Math.PI * 0.3,
  },
  FOB: {
    url: BASE_BUILDING_MODEL_ASSETS.FOB,
    customKey: 'fob',
    footprintM: 10.6,
    rotY: 0,
  },
};

const BASE_BUILDING_KINDS: BuildingKind[] = ['HQ', 'FACTORY', 'BARRACKS', 'RESEARCH', 'MEDIC_TENT', 'FOB'];

/**
 * Loads, normalizes (by XZ footprint, grounded at minY = 0), and caches the 6 hero base-building
 * PBR `.glb` models (`HQ`, `FACTORY`, `BARRACKS`, `RESEARCH`, `MEDIC_TENT`, `FOB`) with full
 * multi-slot PBR maps and `/custom-assets/manifest.json` drop-in override support.
 */
export class BaseBuildingModelLibrary {
  private readonly loader = createConfiguredGltfLoader();
  private readonly templates = new Map<BuildingKind, THREE.Group>();
  private readonly loadingKinds = new Set<BuildingKind>();
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private envMap: THREE.Texture | null = null;
  private maxAnisotropy = 4;

  private loadedCount = 0;
  private loadedVersion = 0;
  private disposed = false;

  constructor(autoStart = true) {
    if (autoStart) {
      void this.preloadAll();
    }
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.envMap = tex;
    for (const m of this.ownedMaterials) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMap = tex;
        m.envMapIntensity = 0.85;
        m.needsUpdate = true;
      }
    }
  }

  public setMaxAnisotropy(n: number): void {
    this.maxAnisotropy = Math.max(1, Math.floor(n));
    updateTexturesAnisotropy(this.ownedTextures, this.maxAnisotropy);
  }

  public async preloadAll(): Promise<void> {
    await Promise.all(BASE_BUILDING_KINDS.map((kind) => this.loadOne(kind)));
  }

  private async loadOne(kind: BuildingKind): Promise<void> {
    if (this.disposed || this.templates.has(kind) || this.loadingKinds.has(kind)) return;
    const spec = BASE_BUILDING_SPECS[kind];
    if (!spec) return;
    this.loadingKinds.add(kind);
    try {
      const customMap = await loadCustomAssetManifest();
      const customUrl = customMap[spec.customKey];
      const urlToLoad = customUrl || spec.url;

      let arrayBuffer: ArrayBuffer;
      try {
        arrayBuffer = await loadBinaryAsset(urlToLoad);
      } catch {
        if (customUrl) {
          arrayBuffer = await loadBinaryAsset(spec.url);
        } else {
          throw new Error(`Failed to fetch ${spec.url}`);
        }
      }
      if (this.disposed) return;

      const stripped = extractAndStripGlbImages(arrayBuffer);
      const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;
      const decodedImages = await decodeAllExtractedImages(stripped, `base:${kind}`);
      if (this.disposed) return;

      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        this.loader.parse(parseBuf, '', (res) => resolve(res), (err) => reject(err));
      });
      if (this.disposed) return;

      const pivot = new THREE.Group();
      const inner = new THREE.Group();
      gltf.scene.rotation.y = spec.rotY;
      inner.add(gltf.scene);
      inner.updateMatrixWorld(true);

      // Normalize strictly by XZ footprint so tall mast/radar structures (e.g. research.glb) stay full-sized
      const box = new THREE.Box3().setFromObject(inner);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const xzSpan = Math.max(size.x, size.z, 0.001);
      const scale = spec.footprintM / xzSpan;

      inner.scale.setScalar(scale);
      inner.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
      pivot.add(inner);

      bindDecodedPbrToScene(
        gltf.scene,
        stripped,
        decodedImages,
        this.maxAnisotropy,
        this.envMap,
        0.85,
        this.ownedGeometries,
        this.ownedMaterials,
        this.ownedTextures,
        {
          defaultRoughness: 0.85,
          defaultMetalness: 0.18,
        }
      );

      pivot.updateMatrixWorld(true);
      pivot.userData.normalizedSize = new THREE.Vector3(size.x * scale, size.y * scale, size.z * scale);
      this.templates.set(kind, pivot);
      this.loadedCount++;
      this.loadedVersion++;
    } catch (err) {
      console.warn(`[BaseBuildingModelLibrary] Failed to load base GLB for ${kind}:`, err);
    } finally {
      this.loadingKinds.delete(kind);
    }
  }

  public cloneBuilding(kind: BuildingKind): THREE.Group | null {
    const tpl = this.templates.get(kind);
    if (!tpl) {
      void this.loadOne(kind);
      return null;
    }
    const clone = tpl.clone(true);
    if (tpl.userData.normalizedSize instanceof THREE.Vector3) {
      clone.userData.normalizedSize = tpl.userData.normalizedSize.clone();
    }
    return clone;
  }

  public getLoadedCount(): number {
    return this.loadedCount;
  }

  public getLoadedVersion(): number {
    return this.loadedVersion;
  }

  public dispose(): void {
    this.disposed = true;
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.templates.clear();
  }
}

const SOLDIER_CUSTOM_KEYS: Record<Faction, string> = {
  WEST: 'soldier_west',
  EAST: 'soldier_east',
};

const SOLDIER_FACTIONS: Faction[] = ['WEST', 'EAST'];

/**
 * Loads and caches rigged skeletal humanoid faction soldiers (`soldier_west.glb`, `soldier_east.glb`)
 * preserving `SkinnedMesh`, `Skeleton`, Mixamo bones, all 8 named `AnimationClip`s, and full native
 * PBR textures (`baseColor`, `normal`, `metallicRoughness`), with zero-`blob:` CSP compatibility
 * and `/custom-assets/manifest.json` drop-in override support.
 */
export class SoldierModelLibrary {
  private readonly loader = createConfiguredGltfLoader();
  private readonly assets = new Map<Faction, RiggedSoldierAsset>();
  private readonly loadingFactions = new Set<Faction>();
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private envMap: THREE.Texture | null = null;
  private maxAnisotropy = 4;

  private loadedCount = 0;
  private loadedVersion = 0;
  private disposed = false;

  constructor(autoStart = true) {
    if (autoStart) {
      void this.preloadAll();
    }
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.envMap = tex;
    for (const m of this.ownedMaterials) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMap = tex;
        m.envMapIntensity =
          typeof m.userData.targetEnvMapIntensity === 'number'
            ? m.userData.targetEnvMapIntensity
            : 0.35;
        m.needsUpdate = true;
      }
    }
  }

  public setMaxAnisotropy(n: number): void {
    this.maxAnisotropy = Math.max(1, Math.floor(n));
    updateTexturesAnisotropy(this.ownedTextures, this.maxAnisotropy);
  }

  public async preloadAll(): Promise<void> {
    await Promise.all(SOLDIER_FACTIONS.map((faction) => this.loadOne(faction)));
  }

  private computeBindBounds(root: THREE.Group): { bindMinY: number; heightM: number } {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const meshBox = new THREE.Box3();

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      obj.geometry.computeBoundingBox();
      if (!obj.geometry.boundingBox) return;
      meshBox.copy(obj.geometry.boundingBox);
      meshBox.applyMatrix4(obj.matrixWorld);
      if (Number.isFinite(meshBox.min.y) && Number.isFinite(meshBox.max.y)) {
        box.union(meshBox);
      }
    });

    if (box.isEmpty() || !Number.isFinite(box.min.y) || !Number.isFinite(box.max.y)) {
      return { bindMinY: 0, heightM: 1.8 };
    }
    const heightM = Math.max(0.1, box.max.y - box.min.y);
    return { bindMinY: box.min.y, heightM };
  }

  private async loadOne(faction: Faction): Promise<void> {
    if (this.disposed || this.assets.has(faction) || this.loadingFactions.has(faction)) return;
    this.loadingFactions.add(faction);
    const defaultUrl = SOLDIER_MODEL_ASSETS[faction];
    const customKey = SOLDIER_CUSTOM_KEYS[faction];

    try {
      const customMap = await loadCustomAssetManifest();
      const customUrl = customMap[customKey];
      const urlToLoad = customUrl || defaultUrl;

      let arrayBuffer: ArrayBuffer;
      try {
        arrayBuffer = await loadBinaryAsset(urlToLoad);
      } catch {
        if (customUrl) {
          arrayBuffer = await loadBinaryAsset(defaultUrl);
        } else {
          throw new Error(`Failed to fetch ${defaultUrl}`);
        }
      }
      if (this.disposed) return;

      const stripped = extractAndStripGlbImages(arrayBuffer);
      const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;
      const decodedImages = await decodeAllExtractedImages(stripped, `soldier:${faction}`);
      if (this.disposed) return;

      const gltf = await new Promise<{ scene: THREE.Group; animations?: THREE.AnimationClip[] }>(
        (resolve, reject) => {
          this.loader.parse(parseBuf, '', (res) => resolve(res), (err) => reject(err));
        }
      );
      if (this.disposed) return;

      bindDecodedPbrToScene(
        gltf.scene,
        stripped,
        decodedImages,
        this.maxAnisotropy,
        this.envMap,
        0.35,
        this.ownedGeometries,
        this.ownedMaterials,
        this.ownedTextures,
        {
          defaultRoughness: 0.86,
          defaultMetalness: 0.08,
          disableFrustumCulled: true,
          colorScale: faction === 'WEST' ? 0.66 : 0.62,
        }
      );

      const { bindMinY, heightM } = this.computeBindBounds(gltf.scene);
      const clips = new Map<string, THREE.AnimationClip>();
      for (const clip of gltf.animations ?? []) {
        if (clip.name) {
          clips.set(clip.name, clip);
        }
      }

      this.assets.set(faction, {
        scene: gltf.scene,
        clips,
        bindMinY,
        heightM,
      });
      this.loadedCount++;
      this.loadedVersion++;
    } catch (err) {
      console.warn(`[SoldierModelLibrary] Failed to load rigged soldier GLB for ${faction}:`, err);
    } finally {
      this.loadingFactions.delete(faction);
    }
  }

  public getAsset(faction: 'WEST' | 'EAST'): RiggedSoldierAsset | null {
    const asset = this.assets.get(faction);
    if (!asset) {
      void this.loadOne(faction);
      return null;
    }
    return asset;
  }

  public getLoadedCount(): number {
    return this.loadedCount;
  }

  public getLoadedVersion(): number {
    return this.loadedVersion;
  }

  public dispose(): void {
    this.disposed = true;
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.assets.clear();
  }
}

/**
 * Convenience accessor returning a freshly cloned rigged vehicle hierarchy from the active
 * shared `ModelLibrary` cache, or `null` if no library is initialized or the GLB is still loading.
 */
export function getVehicleRig(kind: VehicleUnitKind): VehicleRigInstance | null {
  const cache = sharedVehicleCache;
  if (!cache) return null;
  const spec = MODEL_SPECS[kind];
  if (!spec) return null;
  const tpl = cache.templatesByKey.get(spec.customKey);
  if (!tpl) return null;
  return resolveVehicleRigFromClone(tpl.clone(true));
}

/**
 * Convenience accessor returning a freshly cloned tactical prop kit GLB from the active
 * shared `ModelLibrary` cache, or `null` if no library is initialized or the GLB is still loading.
 */
export function getPropKitModel(kind: PropKitModelKind): THREE.Object3D | null {
  const cache = sharedVehicleCache;
  if (!cache) return null;
  const tpl = cache.propKitTemplates.get(kind);
  if (!tpl) return null;
  return tpl.clone(true);
}

