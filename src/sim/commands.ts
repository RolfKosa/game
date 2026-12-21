import type {
  BuildingKind,
  DrillKind,
  Faction,
  FortificationKind,
  Stance,
  TrenchShape,
  TrenchType,
  UnitKind,
  Vec2,
} from './types';

export type SimCommand =
  | { type: 'MOVE'; squadIds: number[]; vehicleIds: number[]; x: number; z: number }
  | { type: 'ATTACK_MOVE'; squadIds: number[]; vehicleIds: number[]; x: number; z: number }
  | { type: 'SET_DRILL'; squadIds: number[]; drill: DrillKind }
  | { type: 'SET_STANCE'; squadIds: number[]; stance: Stance }
  | { type: 'GARRISON'; squadIds: number[]; buildingId: number; floor?: number }
  | { type: 'EXIT_GARRISON'; squadIds: number[] }
  | { type: 'FORTIFY_BUILDING'; buildingId: number; faction: Faction }
  | { type: 'CALL_SMOKE'; squadIds: number[]; x: number; z: number }
  | {
      type: 'DIG_TRENCH';
      faction: Faction;
      points: Vec2[];
      shape: TrenchShape;
      trenchType: TrenchType;
      facingX: number;
      facingZ: number;
      instant?: boolean;
    }
  | {
      type: 'PLACE_FORTIFICATION';
      faction: Faction;
      kind: FortificationKind;
      x: number;
      z: number;
      rotation: number;
      instant?: boolean;
    }
  | { type: 'BUILD_STRUCTURE'; faction: Faction; kind: BuildingKind; x: number; z: number; instant?: boolean }
  | { type: 'PRODUCE_UNIT'; faction: Faction; buildingId: number; unitKind: UnitKind }
  | { type: 'LAUNCH_FPV'; faction: Faction; squadId: number; manual: boolean; targetX?: number; targetZ?: number }
  | { type: 'PILOT_FPV_INPUT'; droneId: number; throttle: number; yawInput: number; pitchInput: number; dive: boolean }
  | { type: 'EXIT_FPV' }
  | { type: 'SANDBOX_SPAWN'; faction: Faction; unitKind: UnitKind; x: number; z: number }
  | { type: 'SANDBOX_GIVE_SUPPLY'; faction: Faction; amount: number }
  | { type: 'SANDBOX_HEAL_ALL' }
  | { type: 'CALL_ARTILLERY'; faction: Faction; x: number; z: number }
  | { type: 'SANDBOX_ARTILLERY'; x: number; z: number }
  | { type: 'TOGGLE_PAUSE'; paused?: boolean }
  | { type: 'SET_GAME_SPEED'; speed: number };

export interface QueuedCommand {
  tick: number;
  playerId: number;
  faction: Faction;
  cmd: SimCommand;
}
