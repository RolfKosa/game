import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { MAP_SIZE } from '../sim/constants';
import type { CoverLensData, RenderSnapshot, TrenchShape, TrenchType, Vec2, Vec3 } from '../sim/types';
import type { IWorldRenderer, OrderPingKind, PickingResult, PlacementGhost, QualityPreset, TutorialBeacon } from './api';
import { BuildingMeshManager } from './buildingMesh';
import { CoverOverlay } from './coverOverlay';
import { detectDefaultQualityPreset, PostProcessingPipeline } from './postProcessing';
import { TerrainMeshManager } from './terrainMesh';
import { createFieldTextures } from './textures';
import { UnitRenderer } from './unitRenderer';

const TACTICAL_FOV_DEG = 28;
const TACTICAL_NEAR = 1.5;
const TACTICAL_FAR = 950;
const DOLLY_BASE_DIST = 186;
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 3.6;
const PITCH_OVERVIEW_RAD = 0.77; // ~44.1 deg steep strategic overview
const PITCH_CLOSEUP_RAD = 0.45; // ~25.8 deg cinematic close-up

const SUN_ELEVATION_DEG = 26;
const SUN_AZIMUTH_RAD = Math.atan2(150, 96);
const SUN_LIGHT_DISTANCE = 210;
const SKY_HORIZON_COLOR = new THREE.Color(0x96a8b6);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

const FLASH_POOL_SIZE = 4;
const DUST_PARTICLE_COUNT = 220;

interface ActiveFlashLight {
  light: THREE.PointLight;
  age: number;
  life: number;
  peakIntensity: number;
}

interface Phase2SubRendererHooks {
  getVisualSurfaceHeightAt?: (x: number, z: number) => number;
  setQualityPreset?: (preset: QualityPreset) => void;
  setMaxAnisotropy?: (anisotropy: number) => void;
  getLoadedSoldierModelsCount?: () => number;
}

function computeSunDirection(): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - SUN_ELEVATION_DEG);
  return new THREE.Vector3().setFromSphericalCoords(1, phi, SUN_AZIMUTH_RAD).normalize();
}

function createPhysicalSky(sunDir: THREE.Vector3, scale: number): Sky {
  const sky = new Sky();
  sky.scale.setScalar(scale);
  const uniforms = sky.material.uniforms;
  uniforms['turbidity'].value = 3.8;
  uniforms['rayleigh'].value = 1.4;
  uniforms['mieCoefficient'].value = 0.004;
  uniforms['mieDirectionalG'].value = 0.82;
  (uniforms['sunPosition'].value as THREE.Vector3).copy(sunDir);
  return sky;
}

/**
 * Generates a true linear-HDR PMREM environment map from Three.js's physical Preetham `Sky`
 * paired with a dark olive-earth ground bounce hemisphere (zero external HDRI bytes).
 */
function createBattlefieldEnvMap(renderer: THREE.WebGLRenderer, sunDir: THREE.Vector3): THREE.WebGLRenderTarget {
  const envScene = new THREE.Scene();

  const envSky = createPhysicalSky(sunDir, 120);
  envScene.add(envSky);

  // Dark olive-earth lower bounce hemisphere so vehicle undersides & eaves receive realistic ground fill
  const groundGeo = new THREE.SphereGeometry(55, 24, 12, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
  const groundMat = new THREE.MeshBasicMaterial({ color: 0x262b1f, side: THREE.BackSide });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  envScene.add(groundMesh);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(envScene, 0, 0.1, 250);

  envSky.geometry.dispose();
  envSky.material.dispose();
  groundGeo.dispose();
  groundMat.dispose();
  pmrem.dispose();
  return rt;
}

function createAtmosphericDustPoints(): { points: THREE.Points; material: THREE.ShaderMaterial; geometry: THREE.BufferGeometry } {
  const positions = new Float32Array(DUST_PARTICLE_COUNT * 3);
  const seeds = new Float32Array(DUST_PARTICLE_COUNT * 3);

  // Deterministic LCG for crisp repeatable particle distribution
  let rng = 20261229;
  const nextRand = (): number => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  for (let i = 0; i < DUST_PARTICLE_COUNT; i++) {
    positions[i * 3] = nextRand() * 160;
    positions[i * 3 + 1] = nextRand() * 22;
    positions[i * 3 + 2] = nextRand() * 160;

    seeds[i * 3] = nextRand(); // phase
    seeds[i * 3 + 1] = 0.65 + nextRand() * 0.85; // size weight
    seeds[i * 3 + 2] = 0.5 + nextRand() * 0.5; // brightness/opacity weight
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAnchor: { value: new THREE.Vector3(MAP_SIZE * 0.5, 2, MAP_SIZE * 0.5) },
      uPixelRatio: { value: 1 },
      uColor: { value: new THREE.Color(0xe6decb) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform vec3 uAnchor;
      uniform float uPixelRatio;
      varying float vAlpha;

      void main() {
        vec3 box = vec3(160.0, 22.0, 160.0);
        vec3 drift = vec3(uTime * (1.3 + aSeed.x * 0.9), sin(uTime * 0.55 + aSeed.x * 6.2831) * 1.1, uTime * 0.45);
        vec3 rel = mod(position + drift - uAnchor + box * 0.5, box) - box * 0.5;
        vec3 worldPos = vec3(uAnchor.x + rel.x, max(0.35, uAnchor.y + rel.y + 8.5), uAnchor.z + rel.z);

        vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
        gl_Position = projectionMatrix * mvPos;

        float dist = max(12.0, -mvPos.z);
        gl_PointSize = clamp((135.0 / dist) * aSeed.y * uPixelRatio, 1.5, 4.8);

        float edgeFade = 1.0 - smoothstep(55.0, 78.0, length(rel.xz));
        float distFade = smoothstep(260.0, 55.0, dist);
        vAlpha = edgeFade * distFade * aSeed.z * 0.24;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vAlpha;

      void main() {
        vec2 d = gl_PointCoord - vec2(0.5);
        float r2 = dot(d, d);
        if (r2 > 0.25) discard;
        float soft = smoothstep(0.25, 0.02, r2);
        gl_FragColor = vec4(uColor, soft * vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.name = 'atmospheric-dust-motes';
  points.userData.noAO = true;
  points.frustumCulled = false;
  points.renderOrder = 8;
  return { points, material, geometry };
}

function shadowMapSizeForPreset(preset: QualityPreset): number {
  if (preset === 'AAA') return 4096;
  if (preset === 'STANDARD') return 2048;
  return 1024;
}

function activeFlashLimitForPreset(preset: QualityPreset): number {
  if (preset === 'AAA') return FLASH_POOL_SIZE;
  if (preset === 'STANDARD') return 2;
  return 1;
}

export class WorldRenderer implements IWorldRenderer {
  private readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private postProcessing: PostProcessingPipeline | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private readonly scene = new THREE.Scene();

  private readonly tacticalCamera: THREE.PerspectiveCamera;
  private readonly fpvCamera: THREE.PerspectiveCamera;
  private activeFpvDroneId: number | null = null;

  private readonly sunDir: THREE.Vector3;
  private readonly lightRight = new THREE.Vector3();
  private readonly lightUp = new THREE.Vector3();
  private readonly snappedTarget = new THREE.Vector3();

  private readonly skyDome: Sky;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly flashPool: ActiveFlashLight[] = [];
  private readonly dustPoints: THREE.Points;
  private readonly dustMat: THREE.ShaderMaterial;
  private readonly dustGeo: THREE.BufferGeometry;

  private readonly apronMap: THREE.Texture;
  private readonly apronBumpMap: THREE.Texture;
  private readonly apronMesh: THREE.Mesh;

  private qualityPreset: QualityPreset = 'AAA';
  private shadowMapResolution = 2048;
  private lastShadowHalfExtent = 92;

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
  private lastSnapshot: RenderSnapshot | null = null;
  private webglFailed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const rect = canvas.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width || window.innerWidth || 1280));
    this.height = Math.max(1, Math.floor(rect.height || window.innerHeight || 720));

    this.sunDir = computeSunDirection();
    this.lightRight.crossVectors(WORLD_UP, this.sunDir).normalize();
    this.lightUp.crossVectors(this.sunDir, this.lightRight).normalize();

    // Clean sky backdrop (uniform FogExp2 grey veil removed; physical aerial haze handled in post-processing)
    this.scene.background = SKY_HORIZON_COLOR.clone();
    this.scene.fog = null;

    // Visible physical Preetham sky dome for low-pitch horizon views & FPV flights
    this.skyDome = createPhysicalSky(this.sunDir, 900);
    this.skyDome.userData.noAO = true;
    this.skyDome.frustumCulled = false;
    this.skyDome.renderOrder = -10;
    this.skyDome.material.depthWrite = false;
    this.scene.add(this.skyDome);

    // Tactical low-FOV Perspective Camera (CoH3 / WARNO parallax + crisp foreground)
    const aspect = this.width / this.height;
    this.tacticalCamera = new THREE.PerspectiveCamera(TACTICAL_FOV_DEG, aspect, TACTICAL_NEAR, TACTICAL_FAR);

    // First-Person FPV Drone Perspective Camera
    this.fpvCamera = new THREE.PerspectiveCamera(84, aspect, 0.22, 560);

    // Balanced daylight lighting: restrained cool sky / dark olive-earth bounce + punchy grazing sun key
    const hemi = new THREE.HemisphereLight(0x9cb8d4, 0x353a2a, 0.46);
    this.scene.add(hemi);

    // Warm grazing amber sun directional key light
    this.sunLight = new THREE.DirectionalLight(0xffe0b2, 3.55);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.shadowMapResolution, this.shadowMapResolution);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 520;
    const s = 92;
    this.lastShadowHalfExtent = s;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = s;
    this.sunLight.shadow.camera.bottom = -s;
    this.sunLight.shadow.bias = -0.00022;
    this.sunLight.shadow.normalBias = 0.024;
    this.scene.add(this.sunLight, this.sunLight.target);

    // Subtle cool sky rim fill from opposite horizon so shadow sides stay readable without flattening contrast
    const rimLight = new THREE.DirectionalLight(0x7ba0c4, 0.18);
    rimLight.position.set(-145, 78, -115);
    this.scene.add(rimLight);

    // 4 pooled dynamic combat flash PointLights (muzzle / explosions / wreck blasts)
    for (let i = 0; i < FLASH_POOL_SIZE; i++) {
      const flashLight = new THREE.PointLight(0xff9a38, 0, 32, 1.7);
      flashLight.castShadow = false;
      this.scene.add(flashLight);
      this.flashPool.push({ light: flashLight, age: 1, life: 1, peakIntensity: 0 });
    }

    // Earthy olive ground apron beyond 384m edge — clone shared fieldTex so terrain singleton is never mutated!
    const fieldTex = createFieldTextures();
    this.apronMap = fieldTex.map.clone();
    this.apronMap.repeat.set(36, 36);
    this.apronMap.needsUpdate = true;
    this.apronBumpMap = fieldTex.bumpMap.clone();
    this.apronBumpMap.repeat.set(36, 36);
    this.apronBumpMap.needsUpdate = true;
    this.apronMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1800, 1800),
      new THREE.MeshStandardMaterial({
        color: 0x62674d,
        map: this.apronMap,
        bumpMap: this.apronBumpMap,
        bumpScale: 0.32,
        roughness: 0.96,
      })
    );
    this.apronMesh.rotation.x = -Math.PI / 2;
    this.apronMesh.position.set(MAP_SIZE * 0.5, -0.35, MAP_SIZE * 0.5);
    this.apronMesh.receiveShadow = false;
    this.apronMesh.castShadow = false;
    this.scene.add(this.apronMesh);

    // Subtle drifting sunlit battlefield dust / ash motes (tagged noAO = true)
    const dust = createAtmosphericDustPoints();
    this.dustPoints = dust.points;
    this.dustMat = dust.material;
    this.dustGeo = dust.geometry;
    this.scene.add(this.dustPoints);

    // World sub-renderers
    this.terrain = new TerrainMeshManager();
    this.buildings = new BuildingMeshManager();
    const heightSampler = (x: number, z: number): number => this.sampleSurfaceHeight(x, z);
    this.units = new UnitRenderer(heightSampler);
    this.overlay = new CoverOverlay(heightSampler);

    this.scene.add(this.terrain.group, this.buildings.group, this.units.group, this.overlay.group);

    this.initWebGL();
    this.applyCameraTransform(0, 0);
  }

  private sampleSurfaceHeight(x: number, z: number): number {
    const t = this.terrain as unknown as Phase2SubRendererHooks;
    if (typeof t.getVisualSurfaceHeightAt === 'function') {
      return t.getVisualSurfaceHeightAt(x, z);
    }
    return this.terrain.getHeightAt(x, z);
  }

  private initWebGL(): void {
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      });
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.toneMapping = THREE.AgXToneMapping;
      this.renderer.toneMappingExposure = 1.06;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;

      const gl = this.renderer.getContext();
      this.qualityPreset = detectDefaultQualityPreset(gl);

      // True linear-HDR physical Sky PMREM environment lighting globally on scene.environment
      this.envRT = createBattlefieldEnvMap(this.renderer, this.sunDir);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.72;
      this.units.setEnvMap(this.envRT.texture);
      this.buildings.setEnvMap(this.envRT.texture);
      this.terrain.setEnvMap(this.envRT.texture);

      this.postProcessing = new PostProcessingPipeline(
        this.renderer,
        this.scene,
        this.tacticalCamera,
        this.width,
        this.height,
        this.qualityPreset
      );
      this.postProcessing.setAtmosphere(this.sunDir, SKY_HORIZON_COLOR);

      this.applyQualityPresetSettings(this.qualityPreset);
    } catch (err) {
      this.webglFailed = true;
      this.renderer = null;
      console.warn('[WorldRenderer] WebGL2 unavailable, running in headless fallback mode:', err);
    }
  }

  private applyQualityPresetSettings(preset: QualityPreset): void {
    this.qualityPreset = preset;

    // 1. Update post-processing pipeline & DPR
    this.postProcessing?.setPreset(preset);
    const effDpr = this.postProcessing?.getEffectivePixelRatio() ?? 1;
    this.dustMat.uniforms.uPixelRatio.value = effDpr;
    this.dustPoints.visible = preset !== 'KOMPAKT';

    // 2. Update shadow map resolution cleanly (dispose old GPU shadow RT so Three.js reallocates)
    const targetShadowRes = shadowMapSizeForPreset(preset);
    if (this.shadowMapResolution !== targetShadowRes) {
      this.shadowMapResolution = targetShadowRes;
      this.sunLight.shadow.mapSize.set(targetShadowRes, targetShadowRes);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.sunLight.shadow.needsUpdate = true;
    }

    // 3. Zero out flash lights beyond preset cap
    const maxFlashes = activeFlashLimitForPreset(preset);
    for (let i = maxFlashes; i < this.flashPool.length; i++) {
      this.flashPool[i].light.intensity = 0;
      this.flashPool[i].age = this.flashPool[i].life;
    }

    // 4. Anisotropy & Phase 2 sub-renderer hooks (runtime-guarded)
    const hwMaxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 4;
    const targetAniso =
      preset === 'AAA' ? Math.min(16, hwMaxAniso) : preset === 'STANDARD' ? Math.min(8, hwMaxAniso) : 2;
    this.apronMap.anisotropy = targetAniso;
    this.apronBumpMap.anisotropy = Math.min(4, targetAniso);

    const subRenderers: Phase2SubRendererHooks[] = [
      this.terrain as unknown as Phase2SubRendererHooks,
      this.buildings as unknown as Phase2SubRendererHooks,
      this.units as unknown as Phase2SubRendererHooks,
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
      this.dustMat.uniforms.uPixelRatio.value = this.postProcessing.getEffectivePixelRatio();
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

    // Zoom-coupled dolly distance + smooth pitch transition (overview -> cinematic close-up)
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

    // Keep physical sky dome centered on camera
    this.skyDome.position.copy(this.tacticalCamera.position);

    // Zoom-adaptive shadow frustum with TRUE light-space texel snapping (zero diagonal pan shimmer!)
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

  private updateFlashLights(dtSec: number): void {
    const flashes = this.units.consumeFlashEvents();
    const maxActive = activeFlashLimitForPreset(this.qualityPreset);

    if (flashes.length > 0 && maxActive > 0) {
      // Assign strongest combat flashes first across up to 4 pooled lights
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
        }
      }
    }

    for (let i = 0; i < this.flashPool.length; i++) {
      const slot = this.flashPool[i];
      if (i >= maxActive || slot.age >= slot.life) {
        slot.light.intensity = 0;
      } else {
        slot.age += dtSec;
        const t = Math.max(0, 1 - slot.age / Math.max(0.01, slot.life));
        slot.light.intensity = slot.peakIntensity * t * t;
      }
    }
  }

  public update(snapshot: RenderSnapshot, dtSec: number): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dtSec));
    this.lastSnapshot = snapshot;
    if (!snapshot.paused) {
      this.elapsedSec += safeDt;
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

    // Update terrain, enterable buildings, units, effects, combat flash lights
    this.terrain.update(snapshot, safeDt, fpvActive);
    this.buildings.update(snapshot.worldBuildings);
    this.units.update(snapshot, safeDt, activeFpvId);
    this.updateFlashLights(safeDt);
    this.overlay.update(snapshot, safeDt);
    this.overlay.group.visible = !fpvActive;

    // Update drifting dust motes volume anchor & time
    this.dustMat.uniforms.uTime.value = this.elapsedSec;
    (this.dustMat.uniforms.uAnchor.value as THREE.Vector3).set(
      fpvDrone ? fpvDrone.x : this.targetX,
      fpvDrone ? fpvDrone.y : this.sampleSurfaceHeight(this.targetX, this.targetZ),
      fpvDrone ? fpvDrone.z : this.targetZ
    );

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
      this.skyDome.position.copy(this.fpvCamera.position);

      if (this.postProcessing) {
        this.postProcessing.render(this.fpvCamera, true);
      } else {
        this.renderer?.render(this.scene, this.fpvCamera);
      }
    } else {
      this.applyCameraTransform(shakeX, shakeZ);
      if (this.postProcessing) {
        this.postProcessing.render(this.tacticalCamera, false);
      } else {
        this.renderer?.render(this.scene, this.tacticalCamera);
      }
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

    // Check camera view-space Z first so behind-camera points never mirror into positive NDC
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

    // 1. Check vehicles in screen space (generous pick radius for smooth trackpad clicks)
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

    // 2. Check squads by center badge and member proximity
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

    // Also allow clicking individual soldier within squad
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

    // 3. World & base building hit check (padded +2.5m for reliable clicking on HQ/Kaserne/Fabrik/etc.)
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

    // Screen-space fallback for base building roof/signpost clicks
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
    // Rotate screen-space pan vector (dx=right, dz=down) by camera yaw so WASD & trackpad match screen axes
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

  public getDebugStats(): { webglActive: boolean; drawCalls: number; triangles: number; fpvActive: boolean } {
    return {
      webglActive: !this.webglFailed && this.renderer !== null,
      drawCalls: this.renderer?.info.render.calls ?? 0,
      triangles: this.renderer?.info.render.triangles ?? 0,
      fpvActive: this.activeFpvDroneId !== null,
    };
  }

  public dispose(): void {
    this.postProcessing?.dispose();
    this.postProcessing = null;
    this.terrain.dispose();
    this.buildings.dispose();
    this.units.dispose();
    this.overlay.dispose();
    this.skyDome.geometry.dispose();
    this.skyDome.material.dispose();
    this.apronMesh.geometry.dispose();
    (this.apronMesh.material as THREE.Material).dispose();
    this.apronMap.dispose();
    this.apronBumpMap.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.envRT?.dispose();
    this.envRT = null;
    this.renderer?.dispose();
    this.renderer = null;
    void this.lastSnapshot;
  }
}

export function createWorldRenderer(canvas: HTMLCanvasElement): WorldRenderer {
  return new WorldRenderer(canvas);
}
