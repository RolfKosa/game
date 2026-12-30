import type {
  BuildingKind,
  CoverLensData,
  FortificationKind,
  ImpactDecalEvent,
  RenderSnapshot,
  TrenchShape,
  TrenchType,
  Vec2,
  Vec3,
} from '../sim/types';

export interface RenderStats {
  backend: 'webgpu' | 'webgl2';
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  renderWidth: number;
  renderHeight: number;
  webglActive: boolean;
  rendererActive: boolean;
}

export interface PickingResult {
  worldPoint: Vec3 | null;
  hitSquadIds: number[];
  hitVehicleIds: number[];
  hitWorldBuildingId: number | null;
  hitBuildingId: number | null;
}

export interface PlacementGhost {
  kind: 'BUILDING' | 'FORTIFICATION';
  buildingKind?: BuildingKind;
  fortificationKind?: FortificationKind;
  x: number;
  z: number;
  rotation: number;
  valid: boolean;
}

export type OrderPingKind = 'MOVE' | 'ATTACK' | 'GARRISON' | 'TRENCH' | 'ARTILLERY';

export type QualityPreset = 'AAA' | 'STANDARD' | 'KOMPAKT';

export interface TutorialBeacon {
  x: number;
  z: number;
  radius: number;
  label?: string;
}

export interface IWorldRenderer {
  init(): Promise<void>;
  getCanvas(): HTMLCanvasElement;
  resize(width: number, height: number): void;
  update(
    snapshot: RenderSnapshot,
    dtSec: number,
    dirtyChunks?: number[],
    impactDecals?: ImpactDecalEvent[]
  ): void;
  setRawTerrain(heights: Float32Array, surface: Uint8Array): void;
  screenToWorld(clientX: number, clientY: number): Vec3 | null;
  projectWorldToScreen(x: number, y: number, z: number): { x: number; y: number; inView: boolean } | null;
  pickEntityAtScreen(clientX: number, clientY: number, snapshot: RenderSnapshot): PickingResult;
  pickEntitiesInBox(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    snapshot: RenderSnapshot,
    faction: 'WEST' | 'EAST'
  ): { squadIds: number[]; vehicleIds: number[] };

  // Camera controls (macOS Trackpad + Magic Mouse + WASD/QE)
  panCamera(dx: number, dz: number): void;
  zoomCamera(delta: number): void;
  rotateCamera(deltaRad: number): void;
  focusCamera(x: number, z: number): void;
  getCameraTarget(): Vec2;
  getCameraZoom(): number;
  getCameraYaw(): number;

  // Quality presets (AAA / STANDARD / KOMPAKT)
  setQualityPreset(preset: QualityPreset): void;
  getQualityPreset(): QualityPreset;
  getRenderStats(): RenderStats;

  // Tactical cover overlays, order feedback, tutorial beacons & FloorView
  setCoverLens(lens: CoverLensData | null): void;
  setFloorViewCutaway(enabled: boolean): void;
  isFloorViewCutaway(): boolean;
  setTrenchPreview(points: Vec2[], shape: TrenchShape, type: TrenchType, active: boolean): void;
  setPlacementGhost(ghost: PlacementGhost | null): void;
  addOrderPing(x: number, z: number, kind: OrderPingKind): void;
  setTutorialBeacon(beacon: TutorialBeacon | null): void;

  // FPV Drone camera override
  setFpvMode(droneId: number | null): void;

  dispose(): void;
}
