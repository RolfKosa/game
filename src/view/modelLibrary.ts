import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinaryAsset, MODEL_ASSETS } from '../assets/manifest';
import type { VehicleUnitKind } from '../sim/types';

interface ModelSpec {
  url: string;
  lengthM: number;
  /** Y-axis rotation (radians) to align the GLB's front bumper / gun barrel with local +Z. */
  rotY: number;
  /** Optional target average sRGB luminance for non-black UV islands so camo stays crisp in daylight. */
  targetLum: number;
}

const MODEL_SPECS: Record<VehicleUnitKind, ModelSpec> = {
  LEOPARD_2A7V: { url: MODEL_ASSETS.LEOPARD_2A7V, lengthM: 7.4, rotY: -Math.PI / 2, targetLum: 118 },
  BRADLEY: { url: MODEL_ASSETS.BRADLEY, lengthM: 6.5, rotY: 0, targetLum: 122 },
  T90: { url: MODEL_ASSETS.T90, lengthM: 7.2, rotY: Math.PI, targetLum: 116 },
  BMP3: { url: MODEL_ASSETS.BMP3, lengthM: 6.6, rotY: 0, targetLum: 114 },
  SUPPLY_LORRY: { url: MODEL_ASSETS.SUPPLY_LORRY, lengthM: 6.8, rotY: 0, targetLum: 118 },
  AMMO_TRUCK: { url: MODEL_ASSETS.AMMO_TRUCK, lengthM: 6.8, rotY: 0, targetLum: 118 },
  DIGGER: { url: MODEL_ASSETS.DIGGER, lengthM: 5.8, rotY: 0, targetLum: 132 },
};

const UNIQUE_KINDS: VehicleUnitKind[] = [
  'LEOPARD_2A7V',
  'BRADLEY',
  'T90',
  'BMP3',
  'SUPPLY_LORRY',
  'DIGGER',
];

function liftDarkTextureIfNeeded(tex: THREE.Texture, targetLum: number): THREE.Texture | null {
  try {
    const img = tex.image as (HTMLImageElement | HTMLCanvasElement | ImageBitmap) | undefined;
    if (!img) return null;
    const w = (img as { width?: number }).width ?? 0;
    const h = (img as { height?: number }).height ?? 0;
    if (w < 4 || h < 4) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    let sumLum = 0;
    let count = 0;
    const stride = Math.max(4, Math.floor((w * h) / 4096) * 4);
    for (let i = 0; i < data.length; i += stride) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r + g + b <= 24) continue; // ignore black UV island padding
      sumLum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      count++;
    }
    if (count < 16) return null;

    const meanLum = sumLum / count;
    if (meanLum >= targetLum * 0.9 || meanLum <= 1) return null;

    const gamma = Math.max(0.46, Math.min(0.88, Math.log(targetLum / 255) / Math.log(meanLum / 255)));
    const gain = Math.min(1.28, (targetLum / 255) / Math.pow(meanLum / 255, gamma));
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      lut[v] = Math.min(255, Math.round(Math.pow(v / 255, gamma) * gain * 255));
    }

    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
    }
    ctx.putImageData(imgData, 0, 0);

    const lifted = new THREE.CanvasTexture(canvas);
    lifted.colorSpace = THREE.SRGBColorSpace;
    lifted.flipY = tex.flipY;
    lifted.wrapS = tex.wrapS;
    lifted.wrapT = tex.wrapT;
    lifted.anisotropy = 4;
    lifted.needsUpdate = true;
    return lifted;
  } catch {
    return null;
  }
}

/**
 * Loads, normalizes, and caches fal.ai textured 3D GLB vehicle models using
 * `loadBinaryAsset(url)` + `GLTFLoader.parse()` so both HTTP and `file://`
 * singlefile builds work cleanly with zero `fetch()` failures.
 */
export class ModelLibrary {
  private readonly loader = new GLTFLoader();
  private readonly templatesByUrl = new Map<string, THREE.Group>();
  private readonly loadingUrls = new Set<string>();
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private loadedCount = 0;
  private loadedVersion = 0;
  private disposed = false;

  constructor(autoStart = true) {
    if (autoStart) {
      this.preloadAll();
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

      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        this.loader.parse(
          arrayBuffer,
          '',
          (res) => resolve(res),
          (err) => reject(err)
        );
      });
      if (this.disposed) return;

      const normalized = this.normalizeScene(gltf.scene, spec);
      this.templatesByUrl.set(spec.url, normalized);
      this.loadedCount++;
      this.loadedVersion++;
    } catch (err) {
      console.warn(`[ModelLibrary] Failed to load GLB for ${kind}, keeping procedural fallback:`, err);
    } finally {
      this.loadingUrls.delete(spec.url);
    }
  }

  private normalizeScene(rawScene: THREE.Group, spec: ModelSpec): THREE.Group {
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
    const liftedMaps = new Map<THREE.Texture, THREE.Texture>();

    rawScene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      if (obj.geometry && !seenGeo.has(obj.geometry)) {
        seenGeo.add(obj.geometry);
        this.ownedGeometries.push(obj.geometry);
      }

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        this.ownedMaterials.push(m);

        if (m instanceof THREE.MeshStandardMaterial) {
          m.roughness = Math.max(0.55, m.roughness ?? 0.82);
          m.metalness = Math.min(0.38, m.metalness ?? 0.15);
          m.envMapIntensity = 0.8;

          if (m.map) {
            m.map.colorSpace = THREE.SRGBColorSpace;
            m.map.anisotropy = 4;
            let lifted = liftedMaps.get(m.map) ?? null;
            if (!lifted) {
              lifted = liftDarkTextureIfNeeded(m.map, spec.targetLum);
              if (lifted) {
                liftedMaps.set(m.map, lifted);
                this.ownedTextures.push(lifted);
              }
            }
            if (lifted) {
              this.ownedTextures.push(m.map);
              m.map = lifted;
            }
          }

          // Slightly lift overly dark scalar albedo multipliers if present
          const lum = 0.2126 * m.color.r + 0.7152 * m.color.g + 0.0722 * m.color.b;
          if (lum > 0.001 && lum < 0.35) {
            const lift = Math.min(2.0, 0.45 / lum);
            m.color.multiplyScalar(lift);
          }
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
