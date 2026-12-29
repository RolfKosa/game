import type {
  BuildingLandmarkKind,
  BuildingRoofType,
  BuildingWindowSlot,
  Faction,
  WorldBuildingState,
} from '../types';

export const BUILDING_FLOOR_HEIGHT = 3.0;
export const BUILDING_PARAPET_HEIGHT = 0.95;

export interface BuildingBlueprint {
  id: number;
  name: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  floors: number; // 2 or 3 (roof is floor index = floors - 1)
  rotation: number;
  roofType: BuildingRoofType;
  landmarkKind: BuildingLandmarkKind;
}

/**
 * 10 enterable multi-story village buildings framing Flag B crossroads (192, 192)
 * and flanking the northern (Flag A: 192, 86) and southern (Flag C: 192, 298) ridge passes.
 * Every footprint stays well clear of the paved road polylines and capture circles.
 */
export const OSTKAMM_BUILDINGS: readonly BuildingBlueprint[] = [
  // Flag B village core (crossroads at 192, 192)
  { id: 1, name: 'Kirche St. Martin', x: 171, z: 173, width: 11, depth: 13, floors: 3, rotation: 0.04, roofType: 'pitched_dormer', landmarkKind: 'CHURCH' },
  { id: 2, name: 'Rathaus', x: 212, z: 173, width: 12, depth: 10, floors: 3, rotation: -0.05, roofType: 'flat_parapet', landmarkKind: 'TOWNHALL' },
  { id: 3, name: 'Gasthof Krone', x: 171, z: 212, width: 12, depth: 10, floors: 2, rotation: -0.06, roofType: 'pitched_dormer', landmarkKind: 'INN' },
  { id: 4, name: 'Bäckerei', x: 211, z: 211, width: 10, depth: 9, floors: 2, rotation: 0.07, roofType: 'pitched_dormer', landmarkKind: 'BAKERY' },
  // West & East village approach flanks
  { id: 5, name: 'Bauernhaus West', x: 152, z: 178, width: 10, depth: 8, floors: 2, rotation: 0.1, roofType: 'pitched_dormer', landmarkKind: 'FARMHOUSE' },
  { id: 6, name: 'Scheune Ost', x: 232, z: 207, width: 12, depth: 9, floors: 2, rotation: -0.09, roofType: 'pitched_dormer', landmarkKind: 'BARN' },
  // Northern saddle approaches (Flag A at 192, 86)
  { id: 7, name: 'Forsthaus Nord', x: 164, z: 118, width: 10, depth: 8, floors: 2, rotation: 0.14, roofType: 'pitched_dormer', landmarkKind: 'FORESTER' },
  { id: 8, name: 'Wachturm Nord', x: 211, z: 112, width: 8.5, depth: 8.5, floors: 3, rotation: 0.0, roofType: 'flat_parapet', landmarkKind: 'WATCHTOWER' },
  // Southern saddle approaches (Flag C at 192, 298)
  { id: 9, name: 'Mühle Süd', x: 173, z: 274, width: 11, depth: 9, floors: 2, rotation: -0.12, roofType: 'pitched_dormer', landmarkKind: 'MILL' },
  { id: 10, name: 'Speicher Süd', x: 219, z: 270, width: 10, depth: 9, floors: 3, rotation: 0.06, roofType: 'flat_parapet', landmarkKind: 'GRANARY' },
];

export interface BuildingPad {
  x: number;
  z: number;
  radius: number;
}

export function getBuildingFlattenPads(): BuildingPad[] {
  return OSTKAMM_BUILDINGS.map((b) => ({
    x: b.x,
    z: b.z,
    radius: Math.hypot(b.width * 0.5, b.depth * 0.5) + 3.0,
  }));
}

export function isPointInBuildingBox(
  b: Pick<WorldBuildingState, 'x' | 'z' | 'width' | 'depth' | 'rotation'>,
  px: number,
  pz: number,
  padding = 0
): boolean {
  const dx = px - b.x;
  const dz = pz - b.z;
  const cos = Math.cos(-b.rotation);
  const sin = Math.sin(-b.rotation);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  return (
    Math.abs(lx) <= b.width * 0.5 + padding &&
    Math.abs(lz) <= b.depth * 0.5 + padding
  );
}

/**
 * Returns the effective vertical height of a building that blocks LOS rays.
 * Rooftop units stand atop `(floors - 1) * BUILDING_FLOOR_HEIGHT` behind a low parapet.
 */
export function getBuildingOcclusionHeight(b: WorldBuildingState): number {
  if (b.collapsed || b.intactFloors <= 0) {
    return 0.95; // low rubble pile
  }
  if (b.intactFloors >= b.floors) {
    return (b.floors - 1) * BUILDING_FLOOR_HEIGHT + BUILDING_PARAPET_HEIGHT;
  }
  return b.intactFloors * BUILDING_FLOOR_HEIGHT;
}

function buildWindowSlots(
  bp: BuildingBlueprint,
  baseY: number,
  startSlotId: number
): { slots: BuildingWindowSlot[]; nextSlotId: number } {
  const slots: BuildingWindowSlot[] = [];
  let nextId = startSlotId;
  const halfW = bp.width * 0.5;
  const halfD = bp.depth * 0.5;
  const inset = 0.5;
  const cos = Math.cos(bp.rotation);
  const sin = Math.sin(bp.rotation);

  const pushLocal = (
    floor: number,
    localX: number,
    localZ: number,
    localNx: number,
    localNz: number,
    isRoof: boolean
  ) => {
    const worldX = bp.x + localX * cos - localZ * sin;
    const worldZ = bp.z + localX * sin + localZ * cos;
    const normalX = localNx * cos - localNz * sin;
    const normalZ = localNx * sin + localNz * cos;
    const worldY = baseY + floor * BUILDING_FLOOR_HEIGHT;
    slots.push({
      id: nextId++,
      floor,
      localX,
      localZ,
      worldX,
      worldY,
      worldZ,
      normalX,
      normalZ,
      occupantId: null,
      isRoof,
    });
  };

  const countX = Math.max(2, Math.floor(bp.width / 3.8));
  const countZ = Math.max(2, Math.floor(bp.depth / 3.8));

  for (let floor = 0; floor < bp.floors; floor++) {
    const isRoof = floor === bp.floors - 1;
    const edgeInset = isRoof ? 0.75 : inset;

    // North (-Z) and South (+Z) facades
    for (let i = 0; i < countX; i++) {
      const t = countX === 1 ? 0 : (i / (countX - 1)) * 2 - 1;
      const lx = t * (halfW - 1.5);
      pushLocal(floor, lx, -(halfD - edgeInset), 0, -1, isRoof);
      pushLocal(floor, lx, halfD - edgeInset, 0, 1, isRoof);
    }

    // West (-X) and East (+X) facades
    for (let i = 0; i < countZ; i++) {
      const t = countZ === 1 ? 0 : (i / (countZ - 1)) * 2 - 1;
      const lz = t * (halfD - 1.5);
      pushLocal(floor, -(halfW - edgeInset), lz, -1, 0, isRoof);
      pushLocal(floor, halfW - edgeInset, lz, 1, 0, isRoof);
    }
  }

  return { slots, nextSlotId: nextId };
}

export interface SerializedBuildingsState {
  buildings: WorldBuildingState[];
  nextSlotId: number;
}

export class BuildingSystem {
  private buildings: WorldBuildingState[] = [];
  private byId = new Map<number, WorldBuildingState>();
  private nextSlotId = 1;
  private onGeometryChanged: (building: WorldBuildingState, fullyCollapsed: boolean) => void;

  constructor(
    getHeightAt: (x: number, z: number) => number,
    onGeometryChanged: (building: WorldBuildingState, fullyCollapsed: boolean) => void
  ) {
    this.onGeometryChanged = onGeometryChanged;
    this.init(getHeightAt);
  }

  private init(getHeightAt: (x: number, z: number) => number): void {
    this.buildings = [];
    this.byId.clear();
    this.nextSlotId = 1;

    for (const bp of OSTKAMM_BUILDINGS) {
      const baseY = getHeightAt(bp.x, bp.z);
      const { slots, nextSlotId } = buildWindowSlots(bp, baseY, this.nextSlotId);
      this.nextSlotId = nextSlotId;

      const areaFactor = Math.max(0.85, Math.min(1.25, (bp.width * bp.depth) / 100));
      const baseHp = bp.floors >= 3 ? 980 : 720;
      const maxHp = Math.round(baseHp * areaFactor);

      const state: WorldBuildingState = {
        id: bp.id,
        name: bp.name,
        x: bp.x,
        y: baseY,
        z: bp.z,
        width: bp.width,
        depth: bp.depth,
        floors: bp.floors,
        rotation: bp.rotation,
        roofType: bp.roofType,
        landmarkKind: bp.landmarkKind,
        hp: maxHp,
        maxHp,
        intactFloors: bp.floors,
        collapsed: false,
        fortified: false,
        fortifyFaction: null,
        windows: slots,
        occupantIds: [],
      };

      this.buildings.push(state);
      this.byId.set(state.id, state);
    }
  }

  getBuildings(): WorldBuildingState[] {
    return this.buildings;
  }

  getBuildingById(id: number): WorldBuildingState | null {
    return this.byId.get(id) ?? null;
  }

  getBuildingAt(x: number, z: number, padding = 0): WorldBuildingState | null {
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (isPointInBuildingBox(b, x, z, padding)) {
        return b;
      }
    }
    return null;
  }

  isInsideIntactBuilding(x: number, z: number, padding = 0): boolean {
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (!b.collapsed && b.intactFloors > 0 && isPointInBuildingBox(b, x, z, padding)) {
        return true;
      }
    }
    return false;
  }

  claimBuildingSlot(
    buildingId: number,
    soldierId: number,
    preferredFloor?: number
  ): BuildingWindowSlot | null {
    const b = this.byId.get(buildingId);
    if (!b || b.collapsed || b.intactFloors <= 0) return null;

    // Already occupying a valid intact slot in this building?
    const existing = b.windows.find(
      (s) => s.occupantId === soldierId && s.floor < b.intactFloors
    );
    if (existing) {
      if (preferredFloor === undefined) {
        return existing;
      }
      const clampedPref = Math.max(0, Math.min(preferredFloor, b.intactFloors - 1));
      if (existing.floor === clampedPref) {
        return existing;
      }
    }

    const available = b.windows.filter(
      (s) => s.occupantId === null && s.floor < b.intactFloors
    );
    if (available.length === 0) {
      return existing ?? null;
    }

    let chosen: BuildingWindowSlot;
    if (preferredFloor !== undefined) {
      const targetFloor = Math.max(0, Math.min(preferredFloor, b.intactFloors - 1));
      const exact = available.filter((s) => s.floor === targetFloor);
      if (exact.length > 0) {
        chosen = exact[0];
      } else {
        // Prefer closest intact floor (tie-break higher floor for better sightlines)
        available.sort((a, c) => {
          const da = Math.abs(a.floor - targetFloor);
          const dc = Math.abs(c.floor - targetFloor);
          if (da !== dc) return da - dc;
          return c.floor - a.floor;
        });
        chosen = available[0];
      }
    } else {
      // Spread soldiers across intact floors starting with lower/mid cover, then roof
      chosen = available[0];
    }

    if (existing) {
      existing.occupantId = null;
    }
    chosen.occupantId = soldierId;
    if (!b.occupantIds.includes(soldierId)) {
      b.occupantIds.push(soldierId);
    }
    return chosen;
  }

  releaseBuildingSlot(buildingId: number, soldierId: number): void {
    const b = this.byId.get(buildingId);
    if (!b) return;
    for (let i = 0; i < b.windows.length; i++) {
      if (b.windows[i].occupantId === soldierId) {
        b.windows[i].occupantId = null;
      }
    }
    const idx = b.occupantIds.indexOf(soldierId);
    if (idx !== -1) {
      b.occupantIds.splice(idx, 1);
    }
  }

  fortifyBuilding(buildingId: number, faction: Faction): boolean {
    const b = this.byId.get(buildingId);
    if (!b || b.collapsed || b.intactFloors <= 0 || b.fortified) {
      return false;
    }
    b.fortified = true;
    b.fortifyFaction = faction;
    b.maxHp = Math.round(b.maxHp * 1.75);
    b.hp = Math.min(b.maxHp, Math.round(b.hp * 1.75));
    return true;
  }

  damageBuilding(
    buildingId: number,
    damage: number
  ): { collapsedFloor: boolean; fullyCollapsed: boolean; crushedOccupantIds: number[] } {
    const b = this.byId.get(buildingId);
    if (!b || b.collapsed || damage <= 0) {
      return { collapsedFloor: false, fullyCollapsed: false, crushedOccupantIds: [] };
    }

    b.hp = Math.max(0, b.hp - damage);
    const prevIntact = b.intactFloors;
    let nextIntact: number;
    let fullyCollapsed = false;

    if (b.hp <= 0) {
      nextIntact = 0;
      fullyCollapsed = true;
      b.collapsed = true;
    } else {
      nextIntact = Math.max(1, Math.ceil((b.hp / b.maxHp) * b.floors));
    }

    const crushedSet = new Set<number>();
    let collapsedFloor = false;

    if (nextIntact < prevIntact) {
      collapsedFloor = true;
      b.intactFloors = nextIntact;

      for (let i = 0; i < b.windows.length; i++) {
        const w = b.windows[i];
        if (w.floor >= nextIntact && w.occupantId !== null) {
          crushedSet.add(w.occupantId);
          w.occupantId = null;
        }
      }

      if (fullyCollapsed) {
        for (let i = 0; i < b.occupantIds.length; i++) {
          crushedSet.add(b.occupantIds[i]);
        }
        b.occupantIds.length = 0;
      } else if (crushedSet.size > 0) {
        b.occupantIds = b.occupantIds.filter((id) => !crushedSet.has(id));
      }

      this.onGeometryChanged(b, fullyCollapsed);
    }

    return {
      collapsedFloor,
      fullyCollapsed,
      crushedOccupantIds: Array.from(crushedSet),
    };
  }

  serialize(): SerializedBuildingsState {
    return {
      nextSlotId: this.nextSlotId,
      buildings: this.buildings.map((b) => ({
        ...b,
        occupantIds: [...b.occupantIds],
        windows: b.windows.map((w) => ({ ...w })),
      })),
    };
  }

  deserialize(data: SerializedBuildingsState): void {
    this.nextSlotId = data.nextSlotId;
    this.buildings = data.buildings.map((b) => {
      const bp = OSTKAMM_BUILDINGS.find((o) => o.id === b.id);
      return {
        ...b,
        roofType: b.roofType ?? bp?.roofType ?? 'pitched_dormer',
        landmarkKind: b.landmarkKind ?? bp?.landmarkKind ?? 'FARMHOUSE',
        occupantIds: [...b.occupantIds],
        windows: b.windows.map((w) => ({ ...w })),
      };
    });
    this.byId.clear();
    for (const b of this.buildings) {
      this.byId.set(b.id, b);
    }
  }
}
