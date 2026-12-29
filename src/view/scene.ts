import * as THREE from 'three';
import { MAP_SIZE } from '../sim/constants';
import type { CoverLensData, RenderSnapshot, TrenchShape, TrenchType, Vec2, Vec3 } from '../sim/types';
import type { IWorldRenderer, OrderPingKind, PickingResult, PlacementGhost, TutorialBeacon } from './api';
import { BuildingMeshManager } from './buildingMesh';
import { CoverOverlay } from './coverOverlay';
import { TerrainMeshManager } from './terrainMesh';
import { createFieldTextures } from './textures';
import { UnitRenderer } from './unitRenderer';

const DEFAULT_HALF_HEIGHT = 68;
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 3.6;
const CAMERA_ELEVATION = 0.64; // ~39.8 deg isometric elevation
const CAMERA_DISTANCE = 220;
const FOG_COLOR = 0x869498;
const FOG_DENSITY = 0.0016;

interface ActiveFlashLight {
  light: THREE.PointLight;
  age: number;
  life: number;
  peakIntensity: number;
}

function createBattlefieldEnvMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(20, 24, 16);
  const pos = skyGeo.attributes.position as THREE.BufferAttribute;
  const cols = new Float32Array(pos.count * 3);
  const zenith = new THREE.Color(0x688096);
  const horizon = new THREE.Color(0xd6be99);
  const ground = new THREE.Color(0x2a2f22);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const ny = pos.getY(i) / 20;
    if (ny >= 0) {
      const t = Math.pow(Math.min(1, ny), 0.65);
      tmp.copy(horizon).lerp(zenith, t);
    } else {
      const t = Math.min(1, -ny * 2.2);
      tmp.copy(horizon).lerp(ground, t);
    }
    cols[i * 3] = tmp.r;
    cols[i * 3 + 1] = tmp.g;
    cols[i * 3 + 2] = tmp.b;
  }
  skyGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  // Soft warm amber sunbreak disc matching directional sun angle
  const sunDiscGeo = new THREE.CircleGeometry(3.2, 16);
  const sunDiscMat = new THREE.MeshBasicMaterial({ color: 0xffe4b8 });
  const sunDisc = new THREE.Mesh(sunDiscGeo, sunDiscMat);
  sunDisc.position.set(13, 6.4, 8.2);
  sunDisc.lookAt(0, 0, 0);
  envScene.add(sunDisc);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.04);

  skyGeo.dispose();
  skyMat.dispose();
  sunDiscGeo.dispose();
  sunDiscMat.dispose();
  pmrem.dispose();
  return rt;
}

export class WorldRenderer implements IWorldRenderer {
  private readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private readonly scene = new THREE.Scene();

  private readonly orthoCamera: THREE.OrthographicCamera;
  private readonly fpvCamera: THREE.PerspectiveCamera;
  private activeFpvDroneId: number | null = null;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly flashPool: ActiveFlashLight[] = [];
  private lastShadowHalfExtent = 110;
  private readonly terrain: TerrainMeshManager;
  private readonly buildings: BuildingMeshManager;
  private readonly units: UnitRenderer;
  private readonly overlay: CoverOverlay;

  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly projVec = new THREE.Vector3();

  // Camera state with smooth damping
  private targetX = MAP_SIZE * 0.5;
  private targetZ = MAP_SIZE * 0.5;
  private desiredTargetX = MAP_SIZE * 0.5;
  private desiredTargetZ = MAP_SIZE * 0.5;
  private zoom = 1.38;
  private desiredZoom = 1.38;
  private yaw = Math.PI * 0.25; // classic 45 deg isometric angle
  private desiredYaw = Math.PI * 0.25;

  private width = 1280;
  private height = 720;
  private lastSnapshot: RenderSnapshot | null = null;
  private webglFailed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const rect = canvas.getBoundingClientRect();
    this.width = Math.max(1, Math.floor(rect.width || window.innerWidth || 1280));
    this.height = Math.max(1, Math.floor(rect.height || window.innerHeight || 720));

    // Overcast Eastern European slate sky & exponential atmospheric haze
    const skyColor = new THREE.Color(FOG_COLOR);
    this.scene.background = skyColor;
    this.scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

    // Orthographic Isometric Camera
    const aspect = this.width / this.height;
    const hh = DEFAULT_HALF_HEIGHT / this.zoom;
    this.orthoCamera = new THREE.OrthographicCamera(-hh * aspect, hh * aspect, hh, -hh, 1, 760);

    // First-Person FPV Drone Perspective Camera
    this.fpvCamera = new THREE.PerspectiveCamera(84, aspect, 0.22, 480);

    // Crisp cool overcast sky vs grounded olive-mud bounce so daylight reads cleanly with real shadow depth
    const hemi = new THREE.HemisphereLight(0xa2bad0, 0x424735, 0.94);
    this.scene.add(hemi);

    // Warm low grazing amber sunbreak directional key light
    this.sunLight = new THREE.DirectionalLight(0xffe2ba, 2.95);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 460;
    const s = 92;
    this.lastShadowHalfExtent = s;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = s;
    this.sunLight.shadow.camera.bottom = -s;
    this.sunLight.shadow.bias = -0.00028;
    this.sunLight.shadow.normalBias = 0.028;
    this.sunLight.shadow.radius = 2.6;
    this.scene.add(this.sunLight, this.sunLight.target);

    const rimLight = new THREE.DirectionalLight(0x8aaac8, 0.44);
    rimLight.position.set(-145, 78, -115);
    this.scene.add(rimLight);

    // Single pooled dynamic combat flash PointLight (no shadows, minimal GGX shader loop cost)
    const flashLight = new THREE.PointLight(0xff9a38, 0, 32, 1.7);
    flashLight.castShadow = false;
    this.scene.add(flashLight);
    this.flashPool.push({ light: flashLight, age: 1, life: 1, peakIntensity: 0 });

    // Earthy olive ground apron beyond 384m edge using seamless field texture
    const fieldTex = createFieldTextures();
    fieldTex.map.repeat.set(36, 36);
    fieldTex.bumpMap.repeat.set(36, 36);
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(1400, 1400),
      new THREE.MeshStandardMaterial({
        color: 0x6b7054,
        map: fieldTex.map,
        bumpMap: fieldTex.bumpMap,
        bumpScale: 0.32,
        roughness: 0.96,
      })
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(MAP_SIZE * 0.5, -0.35, MAP_SIZE * 0.5);
    apron.receiveShadow = false;
    apron.castShadow = false;
    this.scene.add(apron);

    // World sub-renderers
    this.terrain = new TerrainMeshManager();
    this.buildings = new BuildingMeshManager();
    this.units = new UnitRenderer((x, z) => this.terrain.getHeightAt(x, z));
    this.overlay = new CoverOverlay((x, z) => this.terrain.getHeightAt(x, z));

    this.scene.add(this.terrain.group, this.buildings.group, this.units.group, this.overlay.group);

    this.initWebGL();
    this.applyCameraTransform(0, 0);
  }

  private initWebGL(): void {
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(this.width, this.height, false);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.16;
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;

      this.envRT = createBattlefieldEnvMap(this.renderer);
      this.units.setEnvMap(this.envRT.texture);
      this.buildings.setEnvMap(this.envRT.texture);
      this.terrain.setEnvMap(this.envRT.texture);
    } catch (err) {
      this.webglFailed = true;
      this.renderer = null;
      console.warn('[WorldRenderer] WebGL2 unavailable, running in headless fallback mode:', err);
    }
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
    if (this.renderer) {
      this.renderer.setSize(this.width, this.height, false);
    }
    this.updateOrthoFrustum();
    this.fpvCamera.aspect = this.width / this.height;
    this.fpvCamera.updateProjectionMatrix();
  }

  private updateOrthoFrustum(): void {
    const aspect = this.width / this.height;
    const hh = DEFAULT_HALF_HEIGHT / this.zoom;
    this.orthoCamera.left = -hh * aspect;
    this.orthoCamera.right = hh * aspect;
    this.orthoCamera.top = hh;
    this.orthoCamera.bottom = -hh;
    this.orthoCamera.updateProjectionMatrix();
  }

  private applyCameraTransform(shakeX: number, shakeZ: number): void {
    const groundY = this.terrain.getHeightAt(this.targetX, this.targetZ);
    const cosE = Math.cos(CAMERA_ELEVATION);
    const sinE = Math.sin(CAMERA_ELEVATION);
    const ox = Math.sin(this.yaw) * cosE * CAMERA_DISTANCE;
    const oy = sinE * CAMERA_DISTANCE;
    const oz = Math.cos(this.yaw) * cosE * CAMERA_DISTANCE;

    this.orthoCamera.position.set(this.targetX + ox + shakeX, groundY + oy, this.targetZ + oz + shakeZ);
    this.orthoCamera.lookAt(this.targetX + shakeX, groundY, this.targetZ + shakeZ);
    this.orthoCamera.updateMatrixWorld();

    // Zoom-adaptive texel-snapped directional shadow frustum for razor-sharp close-up shadows
    const s = Math.max(58, Math.min(132, (DEFAULT_HALF_HEIGHT / this.zoom) * 1.65));
    if (Math.abs(s - this.lastShadowHalfExtent) > 1.5) {
      this.lastShadowHalfExtent = s;
      this.sunLight.shadow.camera.left = -s;
      this.sunLight.shadow.camera.right = s;
      this.sunLight.shadow.camera.top = s;
      this.sunLight.shadow.camera.bottom = -s;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }
    const texel = (this.lastShadowHalfExtent * 2) / 2048;
    const sx = Math.round(this.targetX / texel) * texel;
    const sz = Math.round(this.targetZ / texel) * texel;
    this.sunLight.target.position.set(sx, groundY, sz);
    this.sunLight.position.set(sx + 150, groundY + 74, sz + 96);
    this.sunLight.target.updateMatrixWorld();
  }

  private updateFlashLights(dtSec: number): void {
    const flashes = this.units.consumeFlashEvents();
    const slot = this.flashPool[0];
    if (slot && flashes.length > 0) {
      let best = flashes[0];
      for (let i = 1; i < flashes.length; i++) {
        if (flashes[i].intensity > best.intensity) best = flashes[i];
      }
      const curT = slot.age < slot.life ? Math.max(0, 1 - slot.age / Math.max(0.01, slot.life)) : 0;
      const curIntensity = slot.peakIntensity * curT * curT;
      if (best.intensity >= curIntensity) {
        slot.light.position.set(best.x, best.y + 1.4, best.z);
        slot.light.color.setHex(best.color);
        slot.light.distance = best.distance;
        slot.peakIntensity = best.intensity;
        slot.life = best.life;
        slot.age = 0;
      }
    }

    if (slot) {
      if (slot.age >= slot.life) {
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

    // Smooth camera damping
    const damp = 1 - Math.exp(-12 * safeDt);
    this.targetX += (this.desiredTargetX - this.targetX) * damp;
    this.targetZ += (this.desiredTargetZ - this.targetZ) * damp;
    this.zoom += (this.desiredZoom - this.zoom) * damp;
    this.yaw += (this.desiredYaw - this.yaw) * damp;
    this.updateOrthoFrustum();

    // Sync FPV drone override safely BEFORE updating terrain/units/overlay (zero 1-frame signpost flicker!)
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

    // Subtle micro screen-shake on nearby artillery/FPV blasts
    const shakeAmp = this.units.consumeShake();
    const shakeX = shakeAmp > 0.01 ? (Math.random() - 0.5) * shakeAmp * 1.4 : 0;
    const shakeZ = shakeAmp > 0.01 ? (Math.random() - 0.5) * shakeAmp * 1.4 : 0;

    if (fpvDrone) {
      const vib = 0.04;
      const vx = fpvDrone.vx;
      const vz = fpvDrone.vz;
      const bank = Math.max(-0.22, Math.min(0.22, (Math.cos(fpvDrone.yaw) * vx - Math.sin(fpvDrone.yaw) * vz) * -0.012));
      this.fpvCamera.position.set(
        fpvDrone.x + (Math.random() - 0.5) * vib,
        fpvDrone.y + (Math.random() - 0.5) * vib,
        fpvDrone.z
      );
      const euler = new THREE.Euler(fpvDrone.pitch, fpvDrone.yaw + Math.PI, bank, 'YXZ');
      this.fpvCamera.quaternion.setFromEuler(euler);
      this.fpvCamera.updateMatrixWorld();
      this.renderer?.render(this.scene, this.fpvCamera);
    } else {
      this.applyCameraTransform(shakeX, shakeZ);
      this.renderer?.render(this.scene, this.orthoCamera);
    }
  }

  private getActiveCamera(): THREE.Camera {
    return this.activeFpvDroneId !== null ? this.fpvCamera : this.orthoCamera;
  }

  public projectWorldToScreen(x: number, y: number, z: number): { x: number; y: number; inView: boolean } | null {
    const cam = this.getActiveCamera();
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width || this.width);
    const h = Math.max(1, rect.height || this.height);
    this.projVec.set(x, y, z).project(cam);
    if (!Number.isFinite(this.projVec.x) || !Number.isFinite(this.projVec.y) || !Number.isFinite(this.projVec.z)) {
      return null;
    }
    const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * w;
    const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * h;
    const inView =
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
        y: this.terrain.getHeightAt(fallback.x, fallback.z),
        z: Math.max(0, Math.min(MAP_SIZE, fallback.z)),
      };
    }
    return null;
  }

  private projectToClient(x: number, y: number, z: number, rect: DOMRect): { cx: number; cy: number; inFront: boolean } {
    const cam = this.getActiveCamera();
    this.projVec.set(x, y, z).project(cam);
    return {
      cx: rect.left + (this.projVec.x * 0.5 + 0.5) * (rect.width || this.width),
      cy: rect.top + (-this.projVec.y * 0.5 + 0.5) * (rect.height || this.height),
      inFront: this.projVec.z >= -1 && this.projVec.z <= 1,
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
      const y = this.terrain.getHeightAt(sq.center.x, sq.center.z) + 1.4;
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
        if (!s.alive && !s.downed) continue;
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
      let bestBldPx = 42;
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
      const y = this.terrain.getHeightAt(sq.center.x, sq.center.z) + 1.0;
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
    return this.units.getLoadedModelsCount();
  }

  public getTexturedModelsCount(): number {
    return this.units.getTexturedModelsCount();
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
    this.terrain.dispose();
    this.buildings.dispose();
    this.units.dispose();
    this.overlay.dispose();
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
