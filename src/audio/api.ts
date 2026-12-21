import type { AudioEvent, RadioCueKind } from '../sim/types';

export interface IAudioEngine {
  unlock(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  setVolume(volume: number): void;
  getVolume(): number;
  processEvents(
    events: AudioEvent[],
    listenerX: number,
    listenerZ: number,
    cameraZoom: number
  ): void;
  playRadio(cue: RadioCueKind): void;
  setAmbienceActive(active: boolean): void;
  updateDroneLoop(activeFpv: boolean, nearestDroneDist: number, signalStrength: number): void;
  playUiClick(): void;
  dispose(): void;
}
