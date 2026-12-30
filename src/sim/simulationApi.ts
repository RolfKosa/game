import type { SimCommand } from './commands';
import type {
  AfterActionReport,
  AudioEvent,
  CoverLensData,
  ImpactDecalEvent,
  MatchConfig,
  RadioEvent,
  RenderSnapshot,
  SaveGamePayload,
} from './types';

export interface ISimulation {
  enqueueCommand(cmd: SimCommand, playerId?: number, faction?: 'WEST' | 'EAST'): void;
  step(frameDtSec: number): void;
  stepFixedTick(): void;
  getSnapshot(): RenderSnapshot;
  drainAudioEvents(): AudioEvent[];
  drainRadioEvents(): RadioEvent[];
  drainImpactDecals(): ImpactDecalEvent[];
  getActiveFpvDroneId(): number | null;
  consumeDirtyChunks(): number[];
  computeCoverOverlay(originX: number, originZ: number, size: number, resolution?: number): CoverLensData;
  serializeSave(label: string): SaveGamePayload;
  loadSave(payload: SaveGamePayload): void;
  getAAR(): AfterActionReport;
  reset(config: MatchConfig): void;
  getWorldHeightAt(x: number, z: number): number;
  getTerrainArrays(): { heights: Float32Array; surface: Uint8Array };
  getBuildingAt(x: number, z: number): { id: number; name: string; floors: number; intactFloors: number; collapsed: boolean } | null;
}
