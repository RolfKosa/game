import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinaryAsset, MODEL_ASSETS, PROP_MODEL_ASSETS, type PropModelKind } from '../assets/manifest';
import type { VehicleUnitKind } from '../sim/types';

interface ModelSpec {
  url: string;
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
    lengthM: 7.4,
    rotY: -Math.PI / 2,
    targetP75: 110,
    tintRgb: [0.78, 0.86, 0.67],
    fallbackHex: 0x525d42,
  },
  BRADLEY: {
    url: MODEL_ASSETS.BRADLEY,
    lengthM: 6.5,
    rotY: 0,
    targetP75: 112,
    tintRgb: [0.76, 0.85, 0.64],
    fallbackHex: 0x5b6447,
  },
  T90: {
    url: MODEL_ASSETS.T90,
    lengthM: 7.2,
    rotY: Math.PI,
    targetP75: 106,
    tintRgb: [0.75, 0.86, 0.77],
    fallbackHex: 0x3b4d40,
  },
  BMP3: {
    url: MODEL_ASSETS.BMP3,
    lengthM: 6.6,
    rotY: 0,
    targetP75: 106,
    tintRgb: [0.75, 0.86, 0.77],
    fallbackHex: 0x3f5044,
  },
  SUPPLY_LORRY: {
    url: MODEL_ASSETS.SUPPLY_LORRY,
    lengthM: 6.8,
    rotY: 0,
    targetP75: 114,
    tintRgb: [0.88, 0.92, 0.79],
    fallbackHex: 0x535a43,
  },
  AMMO_TRUCK: {
    url: MODEL_ASSETS.AMMO_TRUCK,
    lengthM: 6.8,
    rotY: 0,
    targetP75: 114,
    tintRgb: [0.88, 0.92, 0.79],
    fallbackHex: 0x535a43,
  },
  DIGGER: {
    url: MODEL_ASSETS.DIGGER,
    lengthM: 5.8,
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

interface ExtractedGlbImage {
  bytes: Uint8Array;
  mimeType: string;
}

interface StrippedGlbResult {
  patchedBuffer: ArrayBuffer;
  images: ExtractedGlbImage[];
  /** Maps glTF material index -> extracted image index for baseColorTexture. */
  materialBaseColorImage: Map<number, number>;
}

interface VehiclePbrMaps {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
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

function decodeImageFromBytes(bytes: Uint8Array, mimeType: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode embedded GLB image (${mimeType})`));
    img.src = `data:${mimeType};base64,${uint8ToBase64(bytes)}`;
  });
}

function align4Bytes(src: Uint8Array, padByte: number): Uint8Array {
  const rem = src.length % 4;
  if (rem === 0) return src;
  const out = new Uint8Array(src.length + (4 - rem));
  out.set(src, 0);
  out.fill(padByte, src.length);
  return out;
}

/**
 * Parses a glTF 2.0 GLB buffer, extracts embedded bufferView image bytes, and returns a
 * patched GLB buffer with `images`/`textures`/`baseColorTexture` removed while keeping the
 * original BIN chunk untouched.
 *
 * This completely bypasses GLTFLoader's `URL.createObjectURL(blob)` + `fetch(blob:...)`
 * path so embedded vehicle textures never break into solid white inside strict CSP iframes
 * (e.g., Google Drive HTML preview) or Safari `file://` builds.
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
    images?: Array<{ bufferView?: number; mimeType?: string }>;
    textures?: Array<{ source?: number }>;
    bufferViews?: Array<{ byteOffset?: number; byteLength?: number }>;
    materials?: Array<{
      pbrMetallicRoughness?: {
        baseColorTexture?: { index?: number };
        [k: string]: unknown;
      };
      normalTexture?: unknown;
      emissiveTexture?: unknown;
      occlusionTexture?: unknown;
      [k: string]: unknown;
    }>;
  };

  const images: ExtractedGlbImage[] = [];
  const rawImages = gltfJson.images ?? [];
  const bufferViews = gltfJson.bufferViews ?? [];
  const rawTextures = gltfJson.textures ?? [];
  const materialBaseColorImage = new Map<number, number>();

  for (let i = 0; i < rawImages.length; i++) {
    const im = rawImages[i];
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
    const texIdx = mat.pbrMetallicRoughness?.baseColorTexture?.index;
    if (texIdx !== undefined && rawTextures[texIdx]?.source !== undefined) {
      materialBaseColorImage.set(mIdx, rawTextures[texIdx].source as number);
    }
    if (mat.pbrMetallicRoughness && 'baseColorTexture' in mat.pbrMetallicRoughness) {
      delete mat.pbrMetallicRoughness.baseColorTexture;
    }
    if (mat.pbrMetallicRoughness && 'metallicRoughnessTexture' in mat.pbrMetallicRoughness) {
      delete mat.pbrMetallicRoughness.metallicRoughnessTexture;
    }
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

  return { patchedBuffer: patched, images, materialBaseColorImage };
}

function createFallbackArmorMaps(spec: ModelSpec): VehiclePbrMaps {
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

  // Subtle European NATO camouflage patches & panel seams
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
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.flipY = false;
  bumpMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.flipY = false;
  roughnessMap.needsUpdate = true;

  return { map, bumpMap, roughnessMap };
}

/**
 * Calibrates vehicle hull albedo using the 75th percentile luminance (ignoring black UV padding
 * and dark undercarriage/tracks), applies theater camo color grading only on mid/bright hull
 * panels so rubber tracks & vents stay charcoal, and derives paired Sobel bump + roughness maps.
 */
function buildVehiclePbrMaps(img: HTMLImageElement, spec: ModelSpec): VehiclePbrMaps {
  const size = 512;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size;
  cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  cCtx.drawImage(img, 0, 0, size, size);

  const imgData = cCtx.getImageData(0, 0, size, size);
  const data = imgData.data;

  // Build luminance histogram over hull-body pixels (exclude UV black padding & dark tracks)
  const hist = new Uint32Array(256);
  let totalHullSamples = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r + g + b <= 24) continue;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum < 34) continue; // ignore dark tracks, gun barrels, vents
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

  // Gentle exposure curve anchored on hull p75 so armor reads crisply without washing out white
  const gamma = Math.max(0.58, Math.min(1.18, Math.log(spec.targetP75 / 255) / Math.log(p75 / 255)));
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    // Keep very dark shadows/tracks anchored near black while lifting mid-body panels smoothly
    const norm = v / 255;
    const curved = Math.pow(norm, gamma);
    lut[v] = clampByte(curved * 255);
  }

  // Keep original luminance snapshot for Sobel relief before grading
  const rawLum = new Float32Array(256 * 256);
  for (let y = 0; y < 256; y++) {
    const sy = y * 2;
    for (let x = 0; x < 256; x++) {
      const o = (sy * size + x * 2) * 4;
      rawLum[y * 256 + x] = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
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

    // Apply theater camo tint weighted smoothly so dark tracks/crevices stay neutral dark charcoal
    const tintW = smoothstep(34, 82, origLum);
    r = clampByte(r * (1 - tintW + tintW * tr));
    g = clampByte(g * (1 - tintW + tintW * tg));
    b = clampByte(b * (1 - tintW + tintW * tb));

    // Gentle highlight shoulder clamp so no armor face ever blows out to pure white under sun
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

  // Paired 256x256 Sobel bumpMap & physically-motivated roughnessMap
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

      // Crevices/tracks ~0.92 (235), matte painted armor ~0.68 (173), metallic edge highlights ~0.46 (118)
      const rv = c < 42 ? 235 : clampByte(184 - smoothstep(45, 160, c) * 20 - edge * 48);
      rd[o] = rv;
      rd[o + 1] = rv;
      rd[o + 2] = rv;
      rd[o + 3] = 255;
    }
  }
  bCtx.putImageData(bOut, 0, 0);
  rCtx.putImageData(rOut, 0, 0);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.flipY = false;
  bumpMap.anisotropy = 2;
  bumpMap.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.flipY = false;
  roughnessMap.anisotropy = 2;
  roughnessMap.needsUpdate = true;

  return { map, bumpMap, roughnessMap };
}

/**
 * Loads, normalizes, and caches textured 3D GLB vehicle models using
 * `loadBinaryAsset(url)` + zero-`blob:` image extraction + `GLTFLoader.parse()`
 * so HTTP, Safari `file://`, and strict CSP iframes (Google Drive preview) all render
 * full PBR-graded vehicle textures with zero white fallback models.
 */
export class ModelLibrary {
  private readonly loader = new GLTFLoader();
  private readonly templatesByUrl = new Map<string, THREE.Group>();
  private readonly loadingUrls = new Set<string>();
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private envMap: THREE.Texture | null = null;

  private loadedCount = 0;
  private texturedCount = 0;
  private loadedVersion = 0;
  private disposed = false;

  constructor(autoStart = true) {
    if (autoStart) {
      this.preloadAll();
    }
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.envMap = tex;
    for (const m of this.ownedMaterials) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMap = tex;
        m.envMapIntensity = 1.05;
        m.needsUpdate = true;
      }
    }
  }

  public preloadAll(): void {
    for (const kind of UNIQUE_KINDS) {
      this.ensureLoaded(kind);
    }
  }

  public ensureLoaded(kind: VehicleUnitKind): void {
    const spec = MODEL_SPECS[kind];
    if (!spec || this.disposed) return;
    if (this.templatesByUrl.has(spec.url) || this.loadingUrls.has(spec.url)) return;

    this.loadingUrls.add(spec.url);
    void this.loadOne(kind, spec);
  }

  private async loadOne(kind: VehicleUnitKind, spec: ModelSpec): Promise<void> {
    try {
      const arrayBuffer = await loadBinaryAsset(spec.url);
      if (this.disposed) return;

      const stripped = extractAndStripGlbImages(arrayBuffer);
      const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;

      // Decode embedded images purely via data: URI + new Image() (never blob:/fetch!)
      const decodedImages = new Map<number, HTMLImageElement>();
      if (stripped) {
        for (let i = 0; i < stripped.images.length; i++) {
          const im = stripped.images[i];
          if (im.bytes.length < 16) continue;
          try {
            const htmlImg = await decodeImageFromBytes(im.bytes, im.mimeType);
            if (this.disposed) return;
            decodedImages.set(i, htmlImg);
          } catch (imgErr) {
            console.warn(`[ModelLibrary] Embedded texture decode failed for ${kind} image[${i}]:`, imgErr);
          }
        }
      }

      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        this.loader.parse(
          parseBuf,
          '',
          (res) => resolve(res),
          (err) => reject(err)
        );
      });
      if (this.disposed) return;

      const primaryImgIdx = stripped?.materialBaseColorImage.get(0) ?? 0;
      const primaryImg = decodedImages.get(primaryImgIdx) ?? decodedImages.values().next().value ?? null;
      const pbrMaps = primaryImg ? buildVehiclePbrMaps(primaryImg, spec) : createFallbackArmorMaps(spec);

      this.ownedTextures.push(pbrMaps.map, pbrMaps.bumpMap, pbrMaps.roughnessMap);

      const normalized = this.normalizeScene(gltf.scene, spec, pbrMaps);
      this.templatesByUrl.set(spec.url, normalized);
      this.loadedCount++;
      if (this.isTemplateTextured(normalized)) {
        this.texturedCount++;
      }
      this.loadedVersion++;
    } catch (err) {
      console.warn(`[ModelLibrary] Failed to load GLB for ${kind}, keeping procedural fallback:`, err);
    } finally {
      this.loadingUrls.delete(spec.url);
    }
  }

  private isTemplateTextured(tpl: THREE.Group): boolean {
    let meshCount = 0;
    let texturedMeshes = 0;
    tpl.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      meshCount++;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const ok = mats.every((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial) || !m.map) return false;
        const im = m.map.image as { width?: number; height?: number } | undefined;
        return Boolean(im && (im.width ?? 0) > 0 && (im.height ?? 0) > 0);
      });
      if (ok) texturedMeshes++;
    });
    return meshCount > 0 && texturedMeshes === meshCount;
  }

  private normalizeScene(rawScene: THREE.Group, spec: ModelSpec, pbrMaps: VehiclePbrMaps): THREE.Group {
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

    const seenGeo = new Set<THREE.BufferGeometry>();
    const seenMat = new Set<THREE.Material>();

    rawScene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      if (obj.geometry && !seenGeo.has(obj.geometry)) {
        seenGeo.add(obj.geometry);
        if (!obj.geometry.attributes.normal) {
          obj.geometry.computeVertexNormals();
        }
        this.ownedGeometries.push(obj.geometry);
      }

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        this.ownedMaterials.push(m);

        if (m instanceof THREE.MeshStandardMaterial) {
          m.flatShading = false;
          m.color.setHex(0xffffff);
          m.map = pbrMaps.map;
          m.bumpMap = pbrMaps.bumpMap;
          m.bumpScale = 0.045;
          m.roughnessMap = pbrMaps.roughnessMap;
          m.roughness = 0.86;
          m.metalness = 0.24;
          m.envMap = this.envMap;
          m.envMapIntensity = 1.05;
          m.needsUpdate = true;
        }
      }
    });

    pivot.updateMatrixWorld(true);
    return pivot;
  }

  /** Returns a freshly cloned normalized `.glb` vehicle hierarchy, or `null` if still loading/failed. */
  public getModel(kind: VehicleUnitKind): THREE.Group | null {
    const spec = MODEL_SPECS[kind];
    if (!spec) return null;
    const tpl = this.templatesByUrl.get(spec.url);
    if (!tpl) {
      this.ensureLoaded(kind);
      return null;
    }
    return tpl.clone(true);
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
    return UNIQUE_KINDS.length;
  }

  public dispose(): void {
    this.disposed = true;
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.templatesByUrl.clear();
  }
}

const PROP_SPECS: Record<PropModelKind, ModelSpec> = {
  WRECKED_CAR: {
    url: PROP_MODEL_ASSETS.WRECKED_CAR,
    lengthM: 4.35,
    rotY: 0,
    targetP75: 88,
    tintRgb: [0.84, 0.76, 0.70],
    fallbackHex: 0x5d6e75,
  },
  FIELD_GENERATOR: {
    url: PROP_MODEL_ASSETS.FIELD_GENERATOR,
    lengthM: 2.55,
    rotY: 0,
    targetP75: 84,
    tintRgb: [0.82, 0.88, 0.76],
    fallbackHex: 0x4b5741,
  },
  FARM_TRACTOR: {
    url: PROP_MODEL_ASSETS.FARM_TRACTOR,
    lengthM: 4.1,
    rotY: 0,
    targetP75: 90,
    tintRgb: [0.76, 0.84, 0.82],
    fallbackHex: 0x5a6e72,
  },
};

const PROP_KINDS: PropModelKind[] = ['WRECKED_CAR', 'FIELD_GENERATOR', 'FARM_TRACTOR'];

/**
 * Zero-`blob:` loader for low-poly battlefield prop GLBs (wrecked car, field generator, farm tractor).
 * Keeps vehicle ModelLibrary counts unchanged (6/6) while exposing independent prop counts.
 */
export class PropModelLibrary {
  private readonly loader = new GLTFLoader();
  private readonly templatesByKind = new Map<PropModelKind, THREE.Group>();
  private readonly loadingKinds = new Set<PropModelKind>();
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private envMap: THREE.Texture | null = null;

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
        m.envMapIntensity = 0.85;
        m.needsUpdate = true;
      }
    }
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
      const arrayBuffer = await loadBinaryAsset(spec.url);
      if (this.disposed) return;

      const stripped = extractAndStripGlbImages(arrayBuffer);
      const parseBuf = stripped ? stripped.patchedBuffer : arrayBuffer;

      const decodedImages = new Map<number, HTMLImageElement>();
      if (stripped) {
        const wanted = stripped.materialBaseColorImage.get(0) ?? 0;
        const im = stripped.images[wanted];
        if (im && im.bytes.length >= 16) {
          try {
            const htmlImg = await decodeImageFromBytes(im.bytes, im.mimeType);
            if (this.disposed) return;
            decodedImages.set(wanted, htmlImg);
          } catch (imgErr) {
            console.warn(`[PropModelLibrary] Embedded texture decode failed for ${kind}:`, imgErr);
          }
        }
      }

      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        this.loader.parse(parseBuf, '', (res) => resolve(res), (err) => reject(err));
      });
      if (this.disposed) return;

      const primaryImgIdx = stripped?.materialBaseColorImage.get(0) ?? 0;
      const primaryImg = decodedImages.get(primaryImgIdx) ?? null;
      const pbrMaps = primaryImg ? buildVehiclePbrMaps(primaryImg, spec) : createFallbackArmorMaps(spec);
      this.ownedTextures.push(pbrMaps.map, pbrMaps.bumpMap, pbrMaps.roughnessMap);

      const pivot = this.normalizeScene(gltf.scene, spec, pbrMaps);
      this.templatesByKind.set(kind, pivot);
      this.loadedCount++;
      if (primaryImg !== null) {
        this.texturedCount++;
      }
      this.loadedVersion++;
    } catch (err) {
      console.warn(`[PropModelLibrary] Failed to load prop GLB for ${kind}:`, err);
    } finally {
      this.loadingKinds.delete(kind);
    }
  }

  private normalizeScene(rawScene: THREE.Group, spec: ModelSpec, pbrMaps: VehiclePbrMaps): THREE.Group {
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

    const seenGeo = new Set<THREE.BufferGeometry>();
    const seenMat = new Set<THREE.Material>();

    rawScene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      if (obj.geometry && !seenGeo.has(obj.geometry)) {
        seenGeo.add(obj.geometry);
        if (!obj.geometry.attributes.normal) {
          obj.geometry.computeVertexNormals();
        }
        this.ownedGeometries.push(obj.geometry);
      }

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        this.ownedMaterials.push(m);
        if (m instanceof THREE.MeshStandardMaterial) {
          m.flatShading = false;
          m.color.setHex(0xffffff);
          m.map = pbrMaps.map;
          m.bumpMap = pbrMaps.bumpMap;
          m.bumpScale = 0.04;
          m.roughnessMap = pbrMaps.roughnessMap;
          m.roughness = 0.88;
          m.metalness = 0.22;
          m.envMap = this.envMap;
          m.envMapIntensity = 0.85;
          m.needsUpdate = true;
        }
      }
    });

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

