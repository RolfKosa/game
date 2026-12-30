import * as THREE from 'three';
import { CSMShadowNode } from 'three/examples/jsm/csm/CSMShadowNode.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { dot, float, max, mix, positionLocal, pow, smoothstep, uniform, uv, vec2, vec3, vec4, normalize } from 'three/tsl';
import { MeshBasicNodeMaterial, PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { CLOUD_SHADOW_URL, loadBinaryAsset, PBR_TEXTURE_ASSETS, SKY_HDRI_URL } from '../assets/manifest';
import { MAP_SIZE } from '../sim/constants';
import type {
  CoverLensData,
  ImpactDecalEvent,
  RenderSnapshot,
  TrenchShape,
  TrenchType,
  Vec2,
  Vec3,
} from '../sim/types';
import type {
  IWorldRenderer,
  OrderPingKind,
  PickingResult,
  PlacementGhost,
  QualityPreset,
  RenderStats,
  TutorialBeacon,
} from './api';
import { BuildingMeshManager } from './buildingMesh';
import { CoverOverlay } from './coverOverlay';
import { disposeObject3D } from './dispose';
import {
  detectDefaultQualityPreset,
  HAZE_COLOR_HEX,
  HAZE_FOG_FAR,
  HAZE_FOG_NEAR,
  PostProcessingPipeline,
} from './postProcessing';
import { TerrainMeshManager } from './terrainMesh';
import { UnitRenderer } from './unitRenderer';

const TACTICAL_FOV_DEG = 28;
const TACTICAL_NEAR = 1.5;
const TACTICAL_FAR = 1350;
const DOLLY_BASE_DIST = 186;
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 3.6;
const PITCH_OVERVIEW_RAD = 0.77; // ~44.1 deg steep strategic overview
const PITCH_CLOSEUP_RAD = 0.45; // ~25.8 deg cinematic close-up

const SUN_ELEVATION_DEG = 26;
const SUN_AZIMUTH_RAD = Math.atan2(150, 96);
const SUN_LIGHT_DISTANCE = 210;
const SKY_HORIZON_COLOR = new THREE.Color(HAZE_COLOR_HEX);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

const FLASH_POOL_SIZE = 2;
const DUST_PARTICLE_COUNT = 160;
const DUST_BOX_W = 160;
const DUST_BOX_H = 22;

interface ActiveFlashLight {
  light: THREE.PointLight;
  age: number;
  life: number;
  peakIntensity: number;
}

interface SubRendererHooks {
  getVisualSurfaceHeightAt?: (x: number, z: number) => number;
  setQualityPreset?: (preset: QualityPreset) => void;
  setMaxAnisotropy?: (anisotropy: number) => void;
  getLoadedSoldierModelsCount?: () => number;
  setCloudShadow?: (tex: THREE.Texture | null, offsetUniform: { value: THREE.Vector2 }) => void;
  applyDirtyChunks?: (chunks: number[]) => void;
  applyImpactDecals?: (decals: ImpactDecalEvent[]) => void;
  getRoadMaskAt?: (x: number, z: number) => boolean;
  stampTrackDecal?: (
    x: number,
    z: number,
    yaw: number,
    pitch: number,
    roll: number,
    kind: 'TRACK' | 'WHEEL' | 'SCORCH' | 'CRATER',
    scale?: number
  ) => void;
  setTerrainHooks?: (hooks: {
    stampTrackDecal?: (
      x: number,
      z: number,
      yaw: number,
      pitch: number,
      roll: number,
      kind: 'TRACK' | 'WHEEL' | 'SCORCH' | 'CRATER',
      scale?: number
    ) => void;
    getRoadMaskAt?: (x: number, z: number) => boolean;
  }) => void;
}

interface DustSeedData {
  baseX: Float32Array;
  baseY: Float32Array;
  baseZ: Float32Array;
  phase: Float32Array;
  scale: Float32Array;
}

interface AtmosphericDustSystem {
  mesh: THREE.InstancedMesh;
  geometry: THREE.PlaneGeometry;
  material: MeshBasicNodeMaterial;
  seeds: DustSeedData;
}

function computeSunDirection(): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - SUN_ELEVATION_DEG);
  return new THREE.Vector3().setFromSphericalCoords(1, phi, SUN_AZIMUTH_RAD).normalize();
}

/**
 * Pure TSL procedural late-afternoon sky dome shown immediately on frame 1
 * before `sky_afternoon.hdr` finishes loading (and reused if HDRI load fails).
 */
function createFallbackGradientSkyDome(sunDir: THREE.Vector3): THREE.Mesh {
  const geo = new THREE.SphereGeometry(960, 32, 16);
  const uSun = uniform(sunDir.clone().normalize());
  const uHorizon = uniform(new THREE.Color(0xcab69c));
  const uZenith = uniform(new THREE.Color(0x527394));
  const uGround = uniform(new THREE.Color(0x474f3d));
  const uSunColor = uniform(new THREE.Color(0xffe2b8));

  const dir = normalize(positionLocal);
  const elev = dir.y;
  const skyT = smoothstep(float(-0.04), float(0.62), elev);
  const skyCol = mix(uHorizon, uZenith, skyT);
  const groundT = smoothstep(float(0.02), float(-0.18), elev);
  const baseCol = mix(skyCol, uGround, groundT);
  const sunDot = max(dot(dir, uSun), float(0.0));
  const halo = pow(sunDot, float(10.0)).mul(float(0.32));
  const disk = pow(sunDot, float(160.0)).mul(float(1.2));
  const finalCol = baseCol.add(uSunColor.mul(halo.add(disk)));

  const mat = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  mat.colorNode = vec4(finalCol, float(1.0));

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'fallback-gradient-sky';
  mesh.userData.noAO = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

/**
 * Builds a sculpted rolling-hill vista ring extending from the 384m map border out to ~960m.
 * Interior playable-area quads are omitted so there is zero overdraw or z-fighting with trenches.
 */
function createVistaSkirtGeometry(): THREE.BufferGeometry {
  const halfMap = MAP_SIZE * 0.5; // 192m
  const innerCut = halfMap - 6; // tucked 6m under playable edge
  const outerExtent = 960;
  const gridN = 84;
  const vertsPerSide = gridN + 1;

  const positions = new Float32Array(vertsPerSide * vertsPerSide * 3);
  const colors = new Float32Array(vertsPerSide * vertsPerSide * 3);
  const uvs = new Float32Array(vertsPerSide * vertsPerSide * 2);
  const localXZ = new Float32Array(vertsPerSide * vertsPerSide * 2);

  const nearCol = new THREE.Color(0x5b6248); // muted European olive border field
  const midCol = new THREE.Color(0x4a5543); // rolling pasture / hedgerow hills
  const farRidgeCol = new THREE.Color(0x45524f); // cool distant wooded slate ridges
  const tmpCol = new THREE.Color();

  for (let iz = 0; iz <= gridN; iz++) {
    const vz = (iz / gridN) * 2 - 1;
    const dz = Math.sign(vz) * Math.pow(Math.abs(vz), 1.35) * outerExtent;

    for (let ix = 0; ix <= gridN; ix++) {
      const vx = (ix / gridN) * 2 - 1;
      const dx = Math.sign(vx) * Math.pow(Math.abs(vx), 1.35) * outerExtent;

      const idx = iz * vertsPerSide + ix;
      localXZ[idx * 2] = dx;
      localXZ[idx * 2 + 1] = dz;

      const edgeDist = Math.max(0, Math.max(Math.abs(dx), Math.abs(dz)) - halfMap);
      const riseT = Math.min(1, edgeDist / 165);
      const smoothRise = riseT * riseT * (3 - 2 * riseT);

      const wx = dx + halfMap;
      const wz = dz + halfMap;
      const h1 = Math.sin(wx * 0.0062 + 0.7) * Math.cos(wz * 0.0054 - 0.3) * 22;
      const h2 = Math.sin(wx * 0.0135 - wz * 0.0098 + 1.4) * 11;
      const h3 = Math.cos(wx * 0.024 + wz * 0.019) * 4.2;
      const ridgeLift = 9 + Math.min(1, edgeDist / 500) * 34;

      // Subtle dip directly beneath the playable seam so terrain edges always win depth test
      const y = edgeDist <= 0 ? -0.58 : -0.58 + smoothRise * Math.max(1.5, ridgeLift + h1 + h2 + h3);

      positions[idx * 3] = dx;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = dz;

      uvs[idx * 2] = wx / 54;
      uvs[idx * 2 + 1] = wz / 54;

      const farT = Math.min(1, edgeDist / 600);
      const slopePatch = Math.max(0, Math.min(1, 0.5 + h2 / 24));
      tmpCol.copy(nearCol).lerp(midCol, Math.min(1, smoothRise * 0.65 + slopePatch * 0.35));
      tmpCol.lerp(farRidgeCol, farT * 0.72);
      colors[idx * 3] = tmpCol.r;
      colors[idx * 3 + 1] = tmpCol.g;
      colors[idx * 3 + 2] = tmpCol.b;
    }
  }

  const indices: number[] = [];
  for (let iz = 0; iz < gridN; iz++) {
    for (let ix = 0; ix < gridN; ix++) {
      const a = iz * vertsPerSide + ix;
      const b = a + 1;
      const c = a + vertsPerSide;
      const d = c + 1;

      const allInside =
        Math.abs(localXZ[a * 2]) < innerCut &&
        Math.abs(localXZ[a * 2 + 1]) < innerCut &&
        Math.abs(localXZ[b * 2]) < innerCut &&
        Math.abs(localXZ[b * 2 + 1]) < innerCut &&
        Math.abs(localXZ[c * 2]) < innerCut &&
        Math.abs(localXZ[c * 2 + 1]) < innerCut &&
        Math.abs(localXZ[d * 2]) < innerCut &&
        Math.abs(localXZ[d * 2 + 1]) < innerCut;

      if (allInside) continue;

      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Single-draw-call WebGPU/WebGL2-safe drifting sunlit dust motes using TSL radial-disc billboards.
 * Avoids raw `Points` primitives which WebGPU clamps to 1.0px.
 */
function createAtmosphericDustSystem(): AtmosphericDustSystem {
  const baseX = new Float32Array(DUST_PARTICLE_COUNT);
  const baseY = new Float32Array(DUST_PARTICLE_COUNT);
  const baseZ = new Float32Array(DUST_PARTICLE_COUNT);
  const phase = new Float32Array(DUST_PARTICLE_COUNT);
  const scale = new Float32Array(DUST_PARTICLE_COUNT);

  let rng = 20261229;
  const nextRand = (): number => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  for (let i = 0; i < DUST_PARTICLE_COUNT; i++) {
    baseX[i] = nextRand() * DUST_BOX_W;
    baseY[i] = nextRand() * DUST_BOX_H;
    baseZ[i] = nextRand() * DUST_BOX_W;
    phase[i] = nextRand() * Math.PI * 2;
    scale[i] = 0.14 + nextRand() * 0.2;
  }

  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    side: THREE.FrontSide,
  });

  const centered = uv().sub(vec2(0.5));
  const r2 = dot(centered, centered);
  const softDisc = smoothstep(float(0.25), float(0.015), r2);
  material.colorNode = vec3(0.91, 0.87, 0.78);
  material.opacityNode = softDisc.mul(float(0.21));

  const mesh = new THREE.InstancedMesh(geometry, material, DUST_PARTICLE_COUNT);
  mesh.name = 'atmospheric-dust-motes';
  mesh.userData.noAO = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;

  return {
    mesh,
    geometry,
    material,
    seeds: { baseX, baseY, baseZ, phase, scale },
  };
}

function wrapCoord(v: number, span: number): number {
  const half = span * 0.5;
  return ((((v + half) % span) + span) % span) - half;
}

function activeFlashLimitForPreset(preset: QualityPreset): number {
  if (preset === 'AAA') return FLASH_POOL_SIZE;
  if (preset === 'STANDARD') return 2;
  return 1;
}

export class WorldRenderer implements IWorldRenderer {
  private readonly canvas: HTMLCanvasElement;
  private renderer: WebGPURenderer | null = null;
  private pmrem: PMREMGenerator | null = null;
  private postProcessing: PostProcessingPipeline | null = null;
  private envRT: THREE.RenderTarget | null = null;
  private skyHdrTex: THREE.DataTexture | null = null;
  private cloudShadowTex: THREE.Texture | null = null;
  private vistaMap: THREE.Texture | null = null;
  private readonly cloudOffsetUniform = { value: new THREE.Vector2(0, 0) };
  private readonly deferredDisposals: Array<{
    fn: () => void;
    framesLeft: number;
    timeoutId: ReturnType<typeof setTimeout>;
    done: boolean;
  }> = [];

  private readonly scene = new THREE.Scene();

  private readonly tacticalCamera: THREE.PerspectiveCamera;
  private readonly fpvCamera: THREE.PerspectiveCamera;
  private activeFpvDroneId: number | null = null;

  private readonly sunDir: THREE.Vector3;
  private readonly lightRight = new THREE.Vector3();
  private readonly lightUp = new THREE.Vector3();
  private readonly snappedTarget = new THREE.Vector3();

  private fallbackSkyDome: THREE.Mesh | null = null;
  private readonly sunLight: THREE.DirectionalLight;
  private csmShadowNode: CSMShadowNode | null = null;
  private csmDisabled = false;
  private readonly flashPool: ActiveFlashLight[] = [];

  private readonly dustSystem: AtmosphericDustSystem;
  private readonly dustPos = new THREE.Vector3();
  private readonly dustScale = new THREE.Vector3();
  private readonly dustMatrix = new THREE.Matrix4();

  private readonly vistaMat: THREE.MeshStandardMaterial;
  private readonly vistaMesh: THREE.Mesh;

  private qualityPreset: QualityPreset = 'AAA';
  private shadowMapResolution = 2048;
  private lastShadowHalfExtent = 92;
  private backend: 'webgpu' | 'webgl2' = 'webgl2';
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private rendererFailed = false;
  private disposed = false;

  private readonly terrain: TerrainMeshManager;
  private readonly buildings: BuildingMeshManager;
  private readonly units: UnitRenderer;
  private readonly overlay: CoverOverlay;

  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly projVec = new THREE.Vector3();
  private readonly tmpTarget = new THREE.Vector3();

  // Camera state with smooth damping
  private targetX = MAP_SIZE * 0.5;
  private targetZ = MAP_SIZE * 0.5;
  private desiredTargetX = MAP_SIZE * 0.5;
  private desiredTargetZ = MAP_SIZE * 0.5;
  private zoom = 1.38;
  private desiredZoom = 1.38;
  private yaw = Math.PI * 0.25; // classic 45 deg tactical angle
  private desiredYaw = Math.PI * 0.25;

  private width = 1280;
  private height = 720;
  private elapsedSec = 0;
  private smoothedFps = 60;
  private smoothedFrameMs = 16.6;
  private lastStatsTimeMs = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const rect = canvas.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width || window.innerWidth || 1280));
    this.height = Math.max(1, Math.floor(rect.height || window.innerHeight || 720));

    this.sunDir = computeSunDirection();
    this.lightRight.crossVectors(WORLD_UP, this.sunDir).normalize();
    this.lightUp.crossVectors(this.sunDir, this.lightRight).normalize();

    // Linear far aerial haze keeps the entire 384m battlefield razor-sharp while vista ridges fade into mist
    this.scene.background = SKY_HORIZON_COLOR.clone();
    this.scene.fog = new THREE.Fog(HAZE_COLOR_HEX, HAZE_FOG_NEAR, HAZE_FOG_FAR);

    // Immediate frame-1 TSL gradient sky dome until `sky_afternoon.hdr` finishes loading
    this.fallbackSkyDome = createFallbackGradientSkyDome(this.sunDir);
    this.scene.add(this.fallbackSkyDome);

    // Tactical low-FOV Perspective Camera (CoH3 / WARNO parallax + crisp foreground)
    const aspect = this.width / this.height;
    this.tacticalCamera = new THREE.PerspectiveCamera(TACTICAL_FOV_DEG, aspect, TACTICAL_NEAR, TACTICAL_FAR);

    // First-Person FPV Drone Perspective Camera
    this.fpvCamera = new THREE.PerspectiveCamera(84, aspect, 0.22, 640);

    // Calibrated golden CoH3 late-afternoon contrast: rich shadows without bleached highlights
    const hemi = new THREE.HemisphereLight(0xb8d0ec, 0x484e38, 0.62);
    this.scene.add(hemi);

    // Warm golden late-afternoon sun directional key light (~26 deg elevation)
    this.sunLight = new THREE.DirectionalLight(0xffd9a0, 2.85);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.shadowMapResolution, this.shadowMapResolution);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 360;
    const s = 92;
    this.lastShadowHalfExtent = s;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = s;
    this.sunLight.shadow.camera.bottom = -s;
    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight, this.sunLight.target);

    // Cool sky rim fill from opposite horizon so shadow sides stay readable
    const rimLight = new THREE.DirectionalLight(0x82a9d2, 0.24);
    rimLight.position.set(-145, 78, -115);
    this.scene.add(rimLight);

    // 2 pooled dynamic muzzle/explosion flash PointLights (hidden when idle)
    for (let i = 0; i < FLASH_POOL_SIZE; i++) {
      const flashLight = new THREE.PointLight(0xff9a38, 0, 32, 1.7);
      flashLight.castShadow = false;
      flashLight.visible = false;
      this.scene.add(flashLight);
      this.flashPool.push({ light: flashLight, age: 1, life: 1, peakIntensity: 0 });
    }

    // Sculpted rolling hill vista skirt (384m -> 960m); texture binds freshly once loaded (no 2x2 overflow)
    this.vistaMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.vistaMesh = new THREE.Mesh(createVistaSkirtGeometry(), this.vistaMat);
    this.vistaMesh.name = 'outer-vista-hills';
    this.vistaMesh.position.set(MAP_SIZE * 0.5, 0, MAP_SIZE * 0.5);
    this.vistaMesh.receiveShadow = false;
    this.vistaMesh.castShadow = false;
    this.scene.add(this.vistaMesh);

    // Single-draw-call TSL billboarded sunlit dust motes
    this.dustSystem = createAtmosphericDustSystem();
    this.scene.add(this.dustSystem.mesh);

    // World sub-renderers (constructor signatures preserved for parallel Wave 2 compatibility)
    this.terrain = new TerrainMeshManager();
    this.buildings = new BuildingMeshManager();
    const heightSampler = (x: number, z: number): number => this.sampleSurfaceHeight(x, z);
    this.units = new UnitRenderer(heightSampler);
    this.overlay = new CoverOverlay(heightSampler);

    const terrainHooks = this.terrain as unknown as SubRendererHooks;
    const unitHooks = this.units as unknown as SubRendererHooks;
    unitHooks.setTerrainHooks?.({
      stampTrackDecal: (x, z, yaw, pitch, roll, kind, scale) => {
        terrainHooks.stampTrackDecal?.(x, z, yaw, pitch, roll, kind, scale);
      },
      getRoadMaskAt: (x, z) =>
        typeof terrainHooks.getRoadMaskAt === 'function' ? terrainHooks.getRoadMaskAt(x, z) : false,
    });

    this.scene.add(this.terrain.group, this.buildings.group, this.units.group, this.overlay.group);

    this.applyCameraTransform(0, 0);

    // Expose lightweight live stats hook for telemetry & E2E verification
    (window as unknown as { __scarplineStats?: () => RenderStats }).__scarplineStats = () =>
      this.getRenderStats();
  }

  public async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.initAsync();
    return this.initPromise;
  }

  private deferDispose(fn: () => void, frames = 10, delayMs = 2000): void {
    if (this.disposed) {
      try { fn(); } catch { /* ignore */ }
      return;
    }
    const entry = {
      fn,
      framesLeft: frames,
      done: false,
      timeoutId: setTimeout(() => {
        if (entry.done) return;
        entry.done = true;
        const idx = this.deferredDisposals.indexOf(entry);
        if (idx !== -1) this.deferredDisposals.splice(idx, 1);
        try { entry.fn(); } catch { /* ignore */ }
      }, delayMs),
    };
    this.deferredDisposals.push(entry);
  }

  private tickDeferredDisposals(): void {
    for (let i = this.deferredDisposals.length - 1; i >= 0; i--) {
      const entry = this.deferredDisposals[i];
      entry.framesLeft -= 1;
      if (entry.framesLeft <= 0) {
        this.deferredDisposals.splice(i, 1);
        if (!entry.done) {
          entry.done = true;
          clearTimeout(entry.timeoutId);
          try { entry.fn(); } catch { /* ignore */ }
        }
      }
    }
  }

  private flushDeferredDisposals(): void {
    while (this.deferredDisposals.length > 0) {
      const entry = this.deferredDisposals.pop()!;
      if (!entry.done) {
        entry.done = true;
        clearTimeout(entry.timeoutId);
        try { entry.fn(); } catch { /* ignore */ }
      }
    }
  }

  private async initAsync(): Promise<void> {
    try {
      const renderer = new WebGPURenderer({
        canvas: this.canvas,
        antialias: false,
        powerPreference: 'high-performance',
        alpha: false,
      });
      await renderer.init();

      if (this.disposed) {
        renderer.dispose();
        return;
      }

      this.renderer = renderer;
      const backendObj = renderer.backend as {
        isWebGPUBackend?: boolean;
        device?: { lost?: Promise<{ reason?: string; message?: string }> };
      } | undefined;
      this.backend = backendObj?.isWebGPUBackend === true ? 'webgpu' : 'webgl2';

      if (this.backend === 'webgpu' && backendObj?.device?.lost) {
        void backendObj.device.lost.then((info) => {
          console.warn(
            `[WorldRenderer] WebGPU device lost (${info?.reason ?? 'unknown'}): ${info?.message ?? ''}`
          );
        });
      }

      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.setClearColor(0x10161c, 1);
      renderer.toneMapping = THREE.AgXToneMapping;
      renderer.toneMappingExposure = 1.02;
      renderer.outputColorSpace = THREE.SRGBColorSpace;

      this.qualityPreset = detectDefaultQualityPreset(renderer);
      this.pmrem = new PMREMGenerator(renderer);

      // Build immediate fallback PMREM from procedural TSL sky so frame 1 PBR looks grounded
      await this.initFallbackEnvMap(renderer);

      this.postProcessing = new PostProcessingPipeline(
        renderer,
        this.scene,
        this.tacticalCamera,
        this.width,
        this.height,
        this.qualityPreset
      );
      this.postProcessing.setAtmosphere(this.sunDir, SKY_HORIZON_COLOR);

      this.applyQualityPresetSettings(this.qualityPreset);
      this.initialized = true;

      // Load Poly Haven 2k late-afternoon HDRI, cloud shadow mask, and outer vista albedo asynchronously
      void this.loadSkyHdriAndEnv(renderer);
      void this.loadCloudShadowMask();
      void this.loadVistaTexture();
    } catch (err) {
      this.rendererFailed = true;
      this.renderer = null;
      this.initialized = true;
      console.warn('[WorldRenderer] WebGPU/WebGL2 initialization failed, running headless fallback:', err);
    }
  }

  private async initFallbackEnvMap(renderer: WebGPURenderer): Promise<void> {
    const envScene = new THREE.Scene();
    const envSky = createFallbackGradientSkyDome(this.sunDir);
    envSky.scale.setScalar(0.15);
    envScene.add(envSky);

    const groundGeo = new THREE.SphereGeometry(60, 16, 8, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
    const groundMat = new THREE.MeshBasicMaterial({ color: 0x3b422f, side: THREE.BackSide });
    envScene.add(new THREE.Mesh(groundGeo, groundMat));

    const pmrem = this.pmrem ?? new PMREMGenerator(renderer);
    this.pmrem = pmrem;
    try {
      const rt = await pmrem.fromSceneAsync(envScene, 0, 0.1, 250);
      if (!this.disposed && rt?.texture?.isTexture) {
        rt.texture.userData.sharedTexture = true;
        this.envRT = rt;
        this.scene.environment = rt.texture;
        this.scene.environmentIntensity = 0.48;
        this.units.setEnvMap(rt.texture);
        this.buildings.setEnvMap(rt.texture);
        this.terrain.setEnvMap(rt.texture);
      } else if (rt) {
        this.deferDispose(() => rt.dispose());
      }
    } catch (err) {
      console.warn('[WorldRenderer] Fallback PMREM generation failed:', err);
    } finally {
      // Defer envScene disposal so no active BindGroup references deleted helper meshes
      this.deferDispose(() => disposeObject3D(envScene));
    }
  }

  private async loadSkyHdriAndEnv(renderer: WebGPURenderer): Promise<void> {
    try {
      const buffer = await loadBinaryAsset(SKY_HDRI_URL);
      if (this.disposed || this.renderer !== renderer) return;

      const hdrLoader = new HDRLoader();
      hdrLoader.setDataType(THREE.HalfFloatType);
      const texData = hdrLoader.parse(buffer) as {
        width: number;
        height: number;
        data: Uint16Array | Float32Array;
        type?: THREE.TextureDataType;
      };

      if (
        !texData ||
        !texData.data ||
        !(texData.width > 0) ||
        !(texData.height > 0) ||
        texData.data.length < texData.width * texData.height * 4
      ) {
        console.warn('[WorldRenderer] Invalid HDRI texture payload; keeping gradient sky fallback.');
        return;
      }

      const hdrTex = new THREE.DataTexture(
        texData.data,
        texData.width,
        texData.height,
        THREE.RGBAFormat,
        texData.type ?? THREE.HalfFloatType
      );
      hdrTex.mapping = THREE.EquirectangularReflectionMapping;
      hdrTex.colorSpace = THREE.LinearSRGBColorSpace;
      hdrTex.minFilter = THREE.LinearFilter;
      hdrTex.magFilter = THREE.LinearFilter;
      hdrTex.generateMipmaps = false;
      hdrTex.flipY = true;
      hdrTex.userData.sharedTexture = true;
      hdrTex.needsUpdate = true;

      // Reuse the singleton PMREMGenerator (disposing an intermediate instance breaks subsequent PMREM calls!)
      const pmrem = this.pmrem ?? new PMREMGenerator(renderer);
      this.pmrem = pmrem;
      const pmremEquirect = pmrem as unknown as {
        fromEquirectangularAsync?: (tex: THREE.Texture) => Promise<THREE.RenderTarget>;
        fromEquirectangular: (tex: THREE.Texture) => THREE.RenderTarget;
      };
      const nextEnvRT =
        typeof pmremEquirect.fromEquirectangularAsync === 'function'
          ? await pmremEquirect.fromEquirectangularAsync(hdrTex)
          : pmremEquirect.fromEquirectangular(hdrTex);

      if (this.disposed || this.renderer !== renderer) {
        this.deferDispose(() => {
          nextEnvRT?.dispose();
          hdrTex.dispose();
        });
        return;
      }

      const prevEnv = this.envRT;
      const prevHdr = this.skyHdrTex;
      this.skyHdrTex = hdrTex;
      this.scene.background = hdrTex;
      this.scene.backgroundIntensity = 0.96;

      if (nextEnvRT?.texture?.isTexture) {
        nextEnvRT.texture.userData.sharedTexture = true;
        this.envRT = nextEnvRT;
        this.scene.environment = nextEnvRT.texture;
        this.scene.environmentIntensity = 0.48;
        this.units.setEnvMap(nextEnvRT.texture);
        this.buildings.setEnvMap(nextEnvRT.texture);
        this.terrain.setEnvMap(nextEnvRT.texture);
      }

      // Defer removal disposal of the temporary gradient sky dome, previous envRT, and previous HDRI
      if (this.fallbackSkyDome) {
        const oldDome = this.fallbackSkyDome;
        this.fallbackSkyDome = null;
        this.scene.remove(oldDome);
        this.deferDispose(() => disposeObject3D(oldDome));
      }

      if (prevEnv) {
        this.deferDispose(() => prevEnv.dispose());
      }
      if (prevHdr) {
        this.deferDispose(() => prevHdr.dispose());
      }
    } catch (err) {
      console.warn('[WorldRenderer] Could not load sky_afternoon.hdr, keeping gradient sky fallback:', err);
    }
  }

  private async loadCloudShadowMask(): Promise<void> {
    try {
      const buffer = await loadBinaryAsset(CLOUD_SHADOW_URL);
      const blob = new Blob([buffer], { type: 'image/webp' });
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
      if (this.disposed) {
        bitmap.close();
        return;
      }
      const tex = new THREE.Texture(bitmap);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.LinearSRGBColorSpace;
      tex.flipY = false;
      tex.generateMipmaps = true;
      tex.anisotropy = 2;
      tex.userData.sharedTexture = true;
      tex.needsUpdate = true;

      const prevCloud = this.cloudShadowTex;
      this.cloudShadowTex = tex;
      const terrainHooks = this.terrain as unknown as SubRendererHooks;
      terrainHooks.setCloudShadow?.(tex, this.cloudOffsetUniform);
      if (prevCloud) {
        this.deferDispose(() => prevCloud.dispose());
      }
    } catch (err) {
      console.warn('[WorldRenderer] Cloud shadow mask unavailable:', err);
    }
  }

  private async loadVistaTexture(): Promise<void> {
    try {
      const buffer = await loadBinaryAsset(PBR_TEXTURE_ASSETS.ground_field.albedo);
      const blob = new Blob([buffer], { type: 'image/webp' });
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
      if (this.disposed) {
        bitmap.close();
        return;
      }
      const tex = new THREE.Texture(bitmap);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false;
      tex.generateMipmaps = true;
      tex.anisotropy = this.renderer ? Math.min(8, this.renderer.getMaxAnisotropy()) : 4;
      tex.userData.sharedTexture = true;
      tex.needsUpdate = true;

      const prevMap = this.vistaMap;
      this.vistaMap = tex;
      this.vistaMat.map = tex;
      this.vistaMat.needsUpdate = true;
      if (prevMap) {
        this.deferDispose(() => prevMap.dispose());
      }
    } catch (err) {
      console.warn('[WorldRenderer] Vista field texture unavailable, keeping vertex-colored ridges:', err);
    }
  }

  private disposeCsmShadow(immediate = false): void {
    if (!this.csmShadowNode) return;
    const csm = this.csmShadowNode;
    this.csmShadowNode = null;
    this.sunLight.shadow.shadowNode = undefined;
    const cleanup = (): void => {
      try {
        if (csm.lights.length > 0 && csm.lights[0].parent) {
          csm.dispose();
        } else {
          for (const l of csm.lights) {
            l.parent?.remove(l.target);
            l.parent?.remove(l);
          }
        }
      } catch (err) {
        console.warn('[WorldRenderer] Non-fatal error disposing CSMShadowNode:', err);
      }
    };
    if (immediate) {
      cleanup();
    } else {
      this.deferDispose(cleanup);
    }
  }

  private configureShadowsForPreset(preset: QualityPreset): void {
    const wantsCsm = (preset === 'AAA' || preset === 'STANDARD') && !this.csmDisabled && this.renderer !== null;
    const targetShadowRes = wantsCsm ? 2048 : preset === 'KOMPAKT' ? 1024 : 2048;

    if (wantsCsm && !this.csmShadowNode) {
      try {
        this.sunLight.shadow.mapSize.set(targetShadowRes, targetShadowRes);
        this.sunLight.shadow.camera.near = 10;
        this.sunLight.shadow.camera.far = 360;
        this.sunLight.shadow.bias = -0.0003;
        this.sunLight.shadow.normalBias = 0.03;

        const csm = new CSMShadowNode(this.sunLight, {
          cascades: 3,
          maxFar: 220,
          mode: 'practical',
          lightMargin: 40,
        });
        csm.fade = true;
        this.sunLight.shadow.shadowNode = csm;
        this.csmShadowNode = csm;
        this.shadowMapResolution = targetShadowRes;
        this.sunLight.shadow.needsUpdate = true;
      } catch (err) {
        console.warn('[WorldRenderer] CSMShadowNode unavailable, falling back to single 2048 shadow map:', err);
        this.csmDisabled = true;
        this.disposeCsmShadow();
      }
    } else if (!wantsCsm && this.csmShadowNode) {
      this.disposeCsmShadow();
    }

    if (!this.csmShadowNode && this.shadowMapResolution !== targetShadowRes) {
      this.shadowMapResolution = targetShadowRes;
      this.sunLight.shadow.mapSize.set(targetShadowRes, targetShadowRes);
      if (this.sunLight.shadow.map) {
        const oldShadowMap = this.sunLight.shadow.map;
        this.sunLight.shadow.map = null;
        this.deferDispose(() => oldShadowMap.dispose());
      }
      this.sunLight.shadow.needsUpdate = true;
    }
  }

  private sampleSurfaceHeight(x: number, z: number): number {
    const t = this.terrain as unknown as SubRendererHooks;
    if (typeof t.getVisualSurfaceHeightAt === 'function') {
      return t.getVisualSurfaceHeightAt(x, z);
    }
    return this.terrain.getHeightAt(x, z);
  }

  private applyQualityPresetSettings(preset: QualityPreset): void {
    this.qualityPreset = preset;

    this.postProcessing?.setPreset(preset);
    this.dustSystem.mesh.visible = preset !== 'KOMPAKT';

    this.configureShadowsForPreset(preset);

    const maxFlashes = activeFlashLimitForPreset(preset);
    for (let i = maxFlashes; i < this.flashPool.length; i++) {
      this.flashPool[i].light.intensity = 0;
      this.flashPool[i].light.visible = false;
      this.flashPool[i].age = this.flashPool[i].life;
    }

    const hwMaxAniso = this.renderer ? this.renderer.getMaxAnisotropy() : 4;
    const targetAniso =
      preset === 'AAA' ? Math.min(16, hwMaxAniso) : preset === 'STANDARD' ? Math.min(8, hwMaxAniso) : 2;
    if (this.vistaMap) {
      this.vistaMap.anisotropy = targetAniso;
    }

    const subRenderers: SubRendererHooks[] = [
      this.terrain as unknown as SubRendererHooks,
      this.buildings as unknown as SubRendererHooks,
      this.units as unknown as SubRendererHooks,
    ];
    for (const sub of subRenderers) {
      if (typeof sub.setMaxAnisotropy === 'function') {
        sub.setMaxAnisotropy(targetAniso);
      }
      if (typeof sub.setQualityPreset === 'function') {
        sub.setQualityPreset(preset);
      }
    }
  }

  public setQualityPreset(preset: QualityPreset): void {
    this.applyQualityPresetSettings(preset);
  }

  public getQualityPreset(): QualityPreset {
    return this.qualityPreset;
  }

  public getCameraMode(): 'PERSPECTIVE' {
    return 'PERSPECTIVE';
  }

  public getCameraYaw(): number {
    return this.yaw;
  }

  /** Optional exact heightmap binding when simulation exposes raw arrays. */
  public setRawTerrain(heights: Float32Array, surface: Uint8Array): void {
    this.terrain.setRawTerrain(heights, surface);
  }

  public getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));

    if (this.postProcessing) {
      this.postProcessing.resize(this.width, this.height, window.devicePixelRatio || 1);
    } else if (this.renderer) {
      this.renderer.setSize(this.width, this.height, false);
    }

    const aspect = this.width / this.height;
    this.tacticalCamera.aspect = aspect;
    this.tacticalCamera.updateProjectionMatrix();
    this.fpvCamera.aspect = aspect;
    this.fpvCamera.updateProjectionMatrix();
  }

  private applyCameraTransform(shakeX: number, shakeZ: number): void {
    const groundY = this.sampleSurfaceHeight(this.targetX, this.targetZ);

    const dist = DOLLY_BASE_DIST / Math.max(MIN_ZOOM, this.zoom);
    const rawT = Math.max(0, Math.min(1, (this.zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)));
    const smoothZoomT = rawT * rawT * (3 - 2 * rawT);
    const elevation = PITCH_OVERVIEW_RAD + (PITCH_CLOSEUP_RAD - PITCH_OVERVIEW_RAD) * smoothZoomT;

    const cosE = Math.cos(elevation);
    const sinE = Math.sin(elevation);
    const ox = Math.sin(this.yaw) * cosE * dist;
    const oy = sinE * dist;
    const oz = Math.cos(this.yaw) * cosE * dist;

    this.tacticalCamera.position.set(
      this.targetX + ox + shakeX,
      groundY + oy,
      this.targetZ + oz + shakeZ
    );
    this.tacticalCamera.lookAt(this.targetX + shakeX, groundY, this.targetZ + shakeZ);
    this.tacticalCamera.updateMatrixWorld();

    if (this.fallbackSkyDome) {
      this.fallbackSkyDome.position.copy(this.tacticalCamera.position);
    }

    if (this.csmShadowNode) {
      // Keep directional sun vector anchored cleanly for CSM cascade orientation
      this.sunLight.target.position.set(this.targetX, groundY, this.targetZ);
      this.sunLight.position.copy(this.sunLight.target.position).addScaledVector(this.sunDir, SUN_LIGHT_DISTANCE);
      this.sunLight.target.updateMatrixWorld();
      return;
    }

    // Standard single-shadow-map fallback with light-space texel snapping
    const s = Math.max(42, Math.min(120, 128 / Math.max(MIN_ZOOM, this.zoom)));
    if (Math.abs(s - this.lastShadowHalfExtent) > 1.2) {
      this.lastShadowHalfExtent = s;
      this.sunLight.shadow.camera.left = -s;
      this.sunLight.shadow.camera.right = s;
      this.sunLight.shadow.camera.top = s;
      this.sunLight.shadow.camera.bottom = -s;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }

    const texelWorld = (this.lastShadowHalfExtent * 2) / this.shadowMapResolution;
    this.tmpTarget.set(this.targetX, groundY, this.targetZ);
    const u = this.tmpTarget.dot(this.lightRight);
    const v = this.tmpTarget.dot(this.lightUp);
    const w = this.tmpTarget.dot(this.sunDir);
    const uSnap = Math.round(u / texelWorld) * texelWorld;
    const vSnap = Math.round(v / texelWorld) * texelWorld;

    this.snappedTarget
      .set(0, 0, 0)
      .addScaledVector(this.lightRight, uSnap)
      .addScaledVector(this.lightUp, vSnap)
      .addScaledVector(this.sunDir, w);

    this.sunLight.target.position.copy(this.snappedTarget);
    this.sunLight.position.copy(this.snappedTarget).addScaledVector(this.sunDir, SUN_LIGHT_DISTANCE);
    this.sunLight.target.updateMatrixWorld();
  }

  private updateDustSystem(anchorX: number, anchorY: number, anchorZ: number, camera: THREE.Camera): void {
    if (!this.dustSystem.mesh.visible) return;
    const { baseX, baseY, baseZ, phase, scale } = this.dustSystem.seeds;
    const q = camera.quaternion;
    const t = this.elapsedSec;

    for (let i = 0; i < DUST_PARTICLE_COUNT; i++) {
      const p = phase[i];
      const rx = wrapCoord(baseX[i] + t * (1.25 + (p / (Math.PI * 2)) * 0.85) - anchorX, DUST_BOX_W);
      const ry = wrapCoord(baseY[i] + Math.sin(t * 0.55 + p) * 1.15 - anchorY, DUST_BOX_H);
      const rz = wrapCoord(baseZ[i] + t * 0.42 - anchorZ, DUST_BOX_W);

      this.dustPos.set(anchorX + rx, Math.max(0.45, anchorY + ry + 8.5), anchorZ + rz);
      const s = scale[i];
      this.dustScale.set(s, s, 1);
      this.dustMatrix.compose(this.dustPos, q, this.dustScale);
      this.dustSystem.mesh.setMatrixAt(i, this.dustMatrix);
    }
    this.dustSystem.mesh.instanceMatrix.needsUpdate = true;
  }

  private updateFlashLights(dtSec: number): void {
    const flashes = this.units.consumeFlashEvents();
    const maxActive = activeFlashLimitForPreset(this.qualityPreset);

    if (flashes.length > 0 && maxActive > 0) {
      flashes.sort((a, b) => b.intensity - a.intensity);
      const count = Math.min(flashes.length, maxActive);

      for (let f = 0; f < count; f++) {
        const ev = flashes[f];
        let targetSlot: ActiveFlashLight | null = null;
        let lowestIntensity = Infinity;

        for (let i = 0; i < maxActive; i++) {
          const slot = this.flashPool[i];
          const curT = slot.age < slot.life ? Math.max(0, 1 - slot.age / Math.max(0.01, slot.life)) : 0;
          const curI = slot.peakIntensity * curT * curT;
          if (curI <= 0.01) {
            targetSlot = slot;
            lowestIntensity = 0;
            break;
          }
          if (curI < lowestIntensity) {
            lowestIntensity = curI;
            targetSlot = slot;
          }
        }

        if (targetSlot && ev.intensity >= lowestIntensity) {
          targetSlot.light.position.set(ev.x, ev.y + 1.4, ev.z);
          targetSlot.light.color.setHex(ev.color);
          targetSlot.light.distance = ev.distance;
          targetSlot.peakIntensity = ev.intensity;
          targetSlot.life = ev.life;
          targetSlot.age = 0;
          targetSlot.light.visible = true;
        }
      }
    }

    for (let i = 0; i < this.flashPool.length; i++) {
      const slot = this.flashPool[i];
      if (i >= maxActive || slot.age >= slot.life) {
        slot.light.intensity = 0;
        slot.light.visible = false;
      } else {
        slot.age += dtSec;
        const t = Math.max(0, 1 - slot.age / Math.max(0.01, slot.life));
        const intensity = slot.peakIntensity * t * t;
        slot.light.intensity = intensity;
        slot.light.visible = intensity > 0.01;
      }
    }
  }

  private renderSceneWithCamera(camera: THREE.PerspectiveCamera, fpvActive: boolean): void {
    if (!this.renderer) return;
    try {
      if (this.postProcessing) {
        this.postProcessing.render(camera, fpvActive);
      } else {
        this.renderer.render(this.scene, camera);
      }
    } catch (err) {
      if (this.csmShadowNode) {
        console.warn('[WorldRenderer] Render failed with CSMShadowNode active; falling back to single shadow map:', err);
        this.csmDisabled = true;
        this.disposeCsmShadow();
        this.configureShadowsForPreset(this.qualityPreset);
        try {
          this.renderer.render(this.scene, camera);
          return;
        } catch (innerErr) {
          console.warn('[WorldRenderer] Secondary render fallback failed:', innerErr);
        }
      } else {
        console.warn('[WorldRenderer] Frame render error:', err);
      }
    }
  }

  public update(
    snapshot: RenderSnapshot,
    dtSec: number,
    dirtyChunks?: number[],
    impactDecals?: ImpactDecalEvent[]
  ): void {
    this.tickDeferredDisposals();
    const nowMs = performance.now();
    if (this.lastStatsTimeMs > 0) {
      const rawMs = Math.max(0.5, nowMs - this.lastStatsTimeMs);
      this.smoothedFrameMs = this.smoothedFrameMs * 0.9 + rawMs * 0.1;
      this.smoothedFps = this.smoothedFps * 0.9 + Math.min(240, 1000 / rawMs) * 0.1;
    }
    this.lastStatsTimeMs = nowMs;

    const safeDt = Math.min(0.05, Math.max(0.001, dtSec));
    if (!snapshot.paused) {
      this.elapsedSec += safeDt;
      // Gentle late-afternoon westerly cloud drift
      this.cloudOffsetUniform.value.x = (this.cloudOffsetUniform.value.x + safeDt * 0.0085) % 1;
      this.cloudOffsetUniform.value.y = (this.cloudOffsetUniform.value.y + safeDt * 0.0038) % 1;
    }

    // Smooth camera damping
    const damp = 1 - Math.exp(-12 * safeDt);
    this.targetX += (this.desiredTargetX - this.targetX) * damp;
    this.targetZ += (this.desiredTargetZ - this.targetZ) * damp;
    this.zoom += (this.desiredZoom - this.zoom) * damp;
    this.yaw += (this.desiredYaw - this.yaw) * damp;

    // Sync FPV drone override safely BEFORE updating terrain/units/overlay
    const fpvDrone =
      this.activeFpvDroneId !== null
        ? snapshot.drones.find((d) => d.id === this.activeFpvDroneId && d.alive && !d.detonated) ?? null
        : null;
    if (this.activeFpvDroneId !== null && !fpvDrone) {
      this.activeFpvDroneId = null;
    }

    const activeFpvId = fpvDrone ? fpvDrone.id : null;
    const fpvActive = activeFpvId !== null;

    // Forward Wave 1 dirty chunk indices & impact decals without cloning on idle frames
    const terrainHooks = this.terrain as unknown as SubRendererHooks;
    const hasDirty = Boolean(dirtyChunks && dirtyChunks.length > 0);
    if (hasDirty && typeof terrainHooks.applyDirtyChunks === 'function') {
      terrainHooks.applyDirtyChunks(dirtyChunks!);
    }
    if (impactDecals && impactDecals.length > 0) {
      if (typeof terrainHooks.applyImpactDecals === 'function') {
        terrainHooks.applyImpactDecals(impactDecals);
      } else if (typeof terrainHooks.stampTrackDecal === 'function') {
        for (let i = 0; i < impactDecals.length; i++) {
          const ev = impactDecals[i];
          terrainHooks.stampTrackDecal(ev.x, ev.z, ev.rotation, 0, 0, ev.kind, ev.radius);
        }
      }
    }

    const terrainSnap =
      hasDirty && typeof terrainHooks.applyDirtyChunks !== 'function'
        ? { ...snapshot, dirtyChunkIndices: dirtyChunks! }
        : snapshot;

    // Update terrain, enterable buildings, units, effects, combat flash lights
    this.terrain.update(terrainSnap, safeDt, fpvActive);
    this.buildings.update(snapshot.worldBuildings);
    this.units.update(snapshot, safeDt, activeFpvId);
    this.updateFlashLights(safeDt);
    this.overlay.update(snapshot, safeDt);
    this.overlay.group.visible = !fpvActive;

    // Subtle micro screen-shake on nearby artillery/FPV blasts
    const shakeAmp = this.units.consumeShake();
    const shakeX = shakeAmp > 0.01 ? (Math.random() - 0.5) * shakeAmp * 1.4 : 0;
    const shakeZ = shakeAmp > 0.01 ? (Math.random() - 0.5) * shakeAmp * 1.4 : 0;

    if (fpvDrone) {
      const vib = 0.04;
      const vx = fpvDrone.vx;
      const vz = fpvDrone.vz;
      const bank = Math.max(
        -0.22,
        Math.min(0.22, (Math.cos(fpvDrone.yaw) * vx - Math.sin(fpvDrone.yaw) * vz) * -0.012)
      );
      this.fpvCamera.position.set(
        fpvDrone.x + (Math.random() - 0.5) * vib,
        fpvDrone.y + (Math.random() - 0.5) * vib,
        fpvDrone.z
      );
      const euler = new THREE.Euler(fpvDrone.pitch, fpvDrone.yaw + Math.PI, bank, 'YXZ');
      this.fpvCamera.quaternion.setFromEuler(euler);
      this.fpvCamera.updateMatrixWorld();
      if (this.fallbackSkyDome) {
        this.fallbackSkyDome.position.copy(this.fpvCamera.position);
      }
      this.updateDustSystem(fpvDrone.x, fpvDrone.y, fpvDrone.z, this.fpvCamera);
      this.renderSceneWithCamera(this.fpvCamera, true);
    } else {
      this.applyCameraTransform(shakeX, shakeZ);
      this.updateDustSystem(
        this.targetX,
        this.sampleSurfaceHeight(this.targetX, this.targetZ),
        this.targetZ,
        this.tacticalCamera
      );
      this.renderSceneWithCamera(this.tacticalCamera, false);
    }
  }

  private getActiveCamera(): THREE.PerspectiveCamera {
    return this.activeFpvDroneId !== null ? this.fpvCamera : this.tacticalCamera;
  }

  public projectWorldToScreen(x: number, y: number, z: number): { x: number; y: number; inView: boolean } | null {
    const cam = this.getActiveCamera();
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width || this.width);
    const h = Math.max(1, rect.height || this.height);

    this.projVec.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    const inFront = this.projVec.z < -0.1;
    this.projVec.applyMatrix4(cam.projectionMatrix);

    if (!Number.isFinite(this.projVec.x) || !Number.isFinite(this.projVec.y) || !Number.isFinite(this.projVec.z)) {
      return null;
    }
    const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * w;
    const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * h;
    const inView =
      inFront &&
      this.projVec.z >= -1 &&
      this.projVec.z <= 1 &&
      this.projVec.x >= -1 &&
      this.projVec.x <= 1 &&
      this.projVec.y >= -1 &&
      this.projVec.y <= 1;
    return { x: sx, y: sy, inView };
  }

  public screenToWorld(clientX: number, clientY: number): Vec3 | null {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width || this.width);
    const h = Math.max(1, rect.height || this.height);
    this.ndc.set(((clientX - rect.left) / w) * 2 - 1, -((clientY - rect.top) / h) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.getActiveCamera());

    const hits = this.raycaster.intersectObjects(this.terrain.terrainMeshes, false);
    if (hits.length > 0) {
      const p = hits[0].point;
      return {
        x: Math.max(0, Math.min(MAP_SIZE, p.x)),
        y: p.y,
        z: Math.max(0, Math.min(MAP_SIZE, p.z)),
      };
    }

    const fallback = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.groundPlane, fallback)) {
      return {
        x: Math.max(0, Math.min(MAP_SIZE, fallback.x)),
        y: this.sampleSurfaceHeight(fallback.x, fallback.z),
        z: Math.max(0, Math.min(MAP_SIZE, fallback.z)),
      };
    }
    return null;
  }

  private projectToClient(
    x: number,
    y: number,
    z: number,
    rect: DOMRect
  ): { cx: number; cy: number; inFront: boolean } {
    const cam = this.getActiveCamera();
    this.projVec.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    const front = this.projVec.z < -0.1;
    this.projVec.applyMatrix4(cam.projectionMatrix);
    return {
      cx: rect.left + (this.projVec.x * 0.5 + 0.5) * (rect.width || this.width),
      cy: rect.top + (-this.projVec.y * 0.5 + 0.5) * (rect.height || this.height),
      inFront: front && this.projVec.z >= -1 && this.projVec.z <= 1,
    };
  }

  public pickEntityAtScreen(clientX: number, clientY: number, snapshot: RenderSnapshot): PickingResult {
    const worldPoint = this.screenToWorld(clientX, clientY);
    const rect = this.canvas.getBoundingClientRect();
    const hitSquadIds: number[] = [];
    const hitVehicleIds: number[] = [];
    let hitWorldBuildingId: number | null = null;
    let hitBuildingId: number | null = null;

    let bestVehDist = 30;
    let bestVehId: number | null = null;
    for (const v of snapshot.vehicles) {
      if (!v.alive) continue;
      const pt = this.projectToClient(v.x, v.y + 1.2, v.z, rect);
      if (!pt.inFront) continue;
      const d = Math.hypot(pt.cx - clientX, pt.cy - clientY);
      if (d < bestVehDist) {
        bestVehDist = d;
        bestVehId = v.id;
      }
    }
    if (bestVehId !== null) hitVehicleIds.push(bestVehId);

    let bestSqDist = 30;
    let bestSqId: number | null = null;
    for (const sq of snapshot.squads) {
      if (sq.aliveCount <= 0 && sq.downedCount <= 0) continue;
      const y = this.sampleSurfaceHeight(sq.center.x, sq.center.z) + 1.4;
      const pt = this.projectToClient(sq.center.x, y, sq.center.z, rect);
      if (!pt.inFront) continue;
      const d = Math.hypot(pt.cx - clientX, pt.cy - clientY);
      if (d < bestSqDist) {
        bestSqDist = d;
        bestSqId = sq.id;
      }
    }
    if (bestSqId !== null) hitSquadIds.push(bestSqId);

    if (hitSquadIds.length === 0) {
      let bestSolDist = 20;
      for (const s of snapshot.soldiers) {
        if (!s.alive) continue;
        const pt = this.projectToClient(s.x, s.y + 0.9, s.z, rect);
        if (!pt.inFront) continue;
        const d = Math.hypot(pt.cx - clientX, pt.cy - clientY);
        if (d < bestSolDist) {
          bestSolDist = d;
          bestSqId = s.squadId;
        }
      }
      if (bestSqId !== null) hitSquadIds.push(bestSqId);
    }

    if (worldPoint) {
      for (const wb of snapshot.worldBuildings) {
        if (wb.collapsed) continue;
        const dx = worldPoint.x - wb.x;
        const dz = worldPoint.z - wb.z;
        const cos = Math.cos(-wb.rotation);
        const sin = Math.sin(-wb.rotation);
        const lx = dx * cos - dz * sin;
        const lz = dx * sin + dz * cos;
        if (Math.abs(lx) <= wb.width * 0.58 && Math.abs(lz) <= wb.depth * 0.58) {
          hitWorldBuildingId = wb.id;
          break;
        }
      }

      let bestBldDist = Infinity;
      for (const b of snapshot.buildings) {
        if (!b.alive) continue;
        const d = Math.hypot(worldPoint.x - b.x, worldPoint.z - b.z);
        if (d <= b.radius + 2.5 && d < bestBldDist) {
          bestBldDist = d;
          hitBuildingId = b.id;
        }
      }
    }

    if (hitBuildingId === null) {
      let bestBldPx = 46;
      for (const b of snapshot.buildings) {
        if (!b.alive || b.faction !== snapshot.playerFaction) continue;
        const pt = this.projectToClient(b.x, b.y + 2.6, b.z, rect);
        if (!pt.inFront) continue;
        const d = Math.hypot(pt.cx - clientX, pt.cy - clientY);
        if (d < bestBldPx) {
          bestBldPx = d;
          hitBuildingId = b.id;
        }
      }
    }

    return { worldPoint, hitSquadIds, hitVehicleIds, hitWorldBuildingId, hitBuildingId };
  }

  public pickEntitiesInBox(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    snapshot: RenderSnapshot,
    faction: 'WEST' | 'EAST'
  ): { squadIds: number[]; vehicleIds: number[] } {
    const rect = this.canvas.getBoundingClientRect();
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);

    const squadIds: number[] = [];
    const vehicleIds: number[] = [];

    for (const sq of snapshot.squads) {
      if (sq.faction !== faction || (sq.aliveCount <= 0 && sq.downedCount <= 0)) continue;
      const y = this.sampleSurfaceHeight(sq.center.x, sq.center.z) + 1.0;
      const pt = this.projectToClient(sq.center.x, y, sq.center.z, rect);
      if (pt.inFront && pt.cx >= minX && pt.cx <= maxX && pt.cy >= minY && pt.cy <= maxY) {
        squadIds.push(sq.id);
      }
    }

    for (const v of snapshot.vehicles) {
      if (v.faction !== faction || !v.alive) continue;
      const pt = this.projectToClient(v.x, v.y + 1.0, v.z, rect);
      if (pt.inFront && pt.cx >= minX && pt.cx <= maxX && pt.cy >= minY && pt.cy <= maxY) {
        vehicleIds.push(v.id);
      }
    }

    return { squadIds, vehicleIds };
  }

  public panCamera(dx: number, dz: number): void {
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const wx = dx * cosY + dz * sinY;
    const wz = -dx * sinY + dz * cosY;
    this.desiredTargetX = Math.max(16, Math.min(MAP_SIZE - 16, this.desiredTargetX + wx));
    this.desiredTargetZ = Math.max(16, Math.min(MAP_SIZE - 16, this.desiredTargetZ + wz));
  }

  public zoomCamera(delta: number): void {
    this.desiredZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.desiredZoom * Math.exp(delta * 0.14)));
  }

  public rotateCamera(deltaRad: number): void {
    this.desiredYaw += deltaRad;
  }

  public focusCamera(x: number, z: number): void {
    this.desiredTargetX = Math.max(16, Math.min(MAP_SIZE - 16, x));
    this.desiredTargetZ = Math.max(16, Math.min(MAP_SIZE - 16, z));
  }

  public getCameraTarget(): Vec2 {
    return { x: this.targetX, z: this.targetZ };
  }

  public getCameraZoom(): number {
    return this.zoom;
  }

  public setCoverLens(lens: CoverLensData | null): void {
    this.overlay.setCoverLens(lens);
  }

  public setFloorViewCutaway(enabled: boolean): void {
    this.buildings.setFloorViewCutaway(enabled);
  }

  public isFloorViewCutaway(): boolean {
    return this.buildings.isFloorViewCutaway();
  }

  public setTrenchPreview(points: Vec2[], shape: TrenchShape, type: TrenchType, active: boolean): void {
    this.overlay.setTrenchPreview(points, shape, type, active);
  }

  public setPlacementGhost(ghost: PlacementGhost | null): void {
    this.overlay.setPlacementGhost(ghost);
  }

  public addOrderPing(x: number, z: number, kind: OrderPingKind): void {
    this.overlay.addOrderPing(x, z, kind);
  }

  public setTutorialBeacon(beacon: TutorialBeacon | null): void {
    this.overlay.setTutorialBeacon(beacon);
  }

  public setFpvMode(droneId: number | null): void {
    this.activeFpvDroneId = droneId;
  }

  public getLoadedModelsCount(): number {
    return this.units.getLoadedModelsCount() + this.terrain.getLoadedBaseModelsCount();
  }

  public getTexturedModelsCount(): number {
    return this.units.getTexturedModelsCount() + this.terrain.getLoadedBaseModelsCount();
  }

  public getLoadedBaseModelsCount(): number {
    return this.terrain.getLoadedBaseModelsCount();
  }

  public getLoadedSoldierModelsCount(): number {
    return this.units.getLoadedSoldierModelsCount();
  }

  public getLoadedPropModelsCount(): number {
    return this.terrain.getLoadedPropModelsCount();
  }

  public getTexturedPropModelsCount(): number {
    return this.terrain.getTexturedPropModelsCount();
  }

  public getRenderStats(): RenderStats {
    const infoRender = this.renderer?.info.render as
      | { drawCalls?: number; calls?: number; triangles?: number }
      | undefined;
    const active = !this.rendererFailed && this.renderer !== null;
    return {
      backend: this.backend,
      fps: Math.round(this.smoothedFps),
      frameMs: Math.round(this.smoothedFrameMs * 10) / 10,
      drawCalls: infoRender?.drawCalls ?? infoRender?.calls ?? 0,
      triangles: infoRender?.triangles ?? 0,
      renderWidth: this.canvas.width,
      renderHeight: this.canvas.height,
      webglActive: active,
      rendererActive: active,
    };
  }

  public getDebugStats(): RenderStats & { fpvActive: boolean } {
    return {
      ...this.getRenderStats(),
      fpvActive: this.activeFpvDroneId !== null,
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.scene.environment = null;
    this.scene.background = null;
    this.disposeCsmShadow(true);
    this.postProcessing?.dispose();
    this.postProcessing = null;
    this.terrain.dispose();
    this.buildings.dispose();
    this.units.dispose();
    this.overlay.dispose();
    if (this.fallbackSkyDome) {
      this.scene.remove(this.fallbackSkyDome);
      disposeObject3D(this.fallbackSkyDome);
      this.fallbackSkyDome = null;
    }
    disposeObject3D(this.vistaMesh);
    this.vistaMap?.dispose();
    this.vistaMap = null;
    this.dustSystem.geometry.dispose();
    this.dustSystem.material.dispose();
    this.cloudShadowTex?.dispose();
    this.cloudShadowTex = null;
    this.skyHdrTex?.dispose();
    this.skyHdrTex = null;
    this.envRT?.dispose();
    this.envRT = null;
    this.pmrem?.dispose();
    this.pmrem = null;
    this.flushDeferredDisposals();
    this.renderer?.dispose();
    this.renderer = null;
    const win = window as unknown as { __scarplineStats?: () => RenderStats };
    delete win.__scarplineStats;
  }
}

export function createWorldRenderer(canvas: HTMLCanvasElement): WorldRenderer {
  return new WorldRenderer(canvas);
}
