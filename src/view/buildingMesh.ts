import * as THREE from 'three';
import type { WorldBuildingState } from '../sim/types';
import {
  createBuildingWallTextures,
  createRoofTexture,
  createWindowTexture,
  createWoodSandbagTextures,
} from './textures';

interface BuildingEntry {
  group: THREE.Group;
  floorGroups: THREE.Group[];
  roofGroup: THREE.Group;
  rubbleGroup: THREE.Group;
  signature: string;
}

const FLOOR_HEIGHT = 2.85;

interface WallPalette {
  wall: number;
  trim: number;
  roof: number;
  useBrick: boolean;
}

function pickWallPalette(id: number): WallPalette {
  const palettes: WallPalette[] = [
    { wall: 0xc8bfa8, trim: 0x7e7668, roof: 0x7c4636, useBrick: false }, // warm stucco + weathered terracotta
    { wall: 0xb0b5ae, trim: 0x6f736d, roof: 0x454d54, useBrick: false }, // Soviet muted concrete + slate
    { wall: 0xc2a984, trim: 0x7c6a52, roof: 0x5c4234, useBrick: false }, // ochre plaster + oxide roof
    { wall: 0xc9aba0, trim: 0x74665c, roof: 0x3d4349, useBrick: true },  // weathered brick + dark charcoal slate
  ];
  return palettes[id % palettes.length];
}

/** BoxGeometry with world-space scaled UVs so brick/plaster never stretches. */
function makeWallBoxGeo(w: number, h: number, d: number, tileMeters = 4.2): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  // Face ordering in Three.js BoxGeometry: +X, -X, +Y, -Y, +Z, -Z (4 verts each)
  const scales: [number, number][] = [
    [d / tileMeters, h / tileMeters],
    [d / tileMeters, h / tileMeters],
    [w / tileMeters, d / tileMeters],
    [w / tileMeters, d / tileMeters],
    [w / tileMeters, h / tileMeters],
    [w / tileMeters, h / tileMeters],
  ];
  for (let f = 0; f < 6; f++) {
    const [su, sv] = scales[f];
    const base = f * 4;
    for (let i = 0; i < 4; i++) {
      uv.setXY(base + i, uv.getX(base + i) * su, uv.getY(base + i) * sv);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/** Builds a pitched gable roof with overhanging eaves, ridge beam, and brick chimney. */
function buildGableRoof(
  w: number,
  d: number,
  roofY: number,
  roofMat: THREE.MeshStandardMaterial,
  wallMat: THREE.MeshStandardMaterial,
  trimMat: THREE.MeshStandardMaterial,
  chimneyMat: THREE.MeshStandardMaterial,
  capMat: THREE.MeshStandardMaterial,
  hipped: boolean,
  buildingId: number
): THREE.Group {
  const rg = new THREE.Group();
  const overhang = 0.48;
  const hw = w * 0.5 + overhang;
  const hd = d * 0.5 + overhang;
  const pitchH = Math.max(1.75, Math.min(3.1, Math.min(w, d) * 0.34));

  // Eaves soffit trim deck
  const eaves = new THREE.Mesh(new THREE.BoxGeometry(w + overhang * 1.9, 0.22, d + overhang * 1.9), trimMat);
  eaves.position.y = roofY + 0.08;
  eaves.castShadow = true;
  eaves.receiveShadow = true;
  rg.add(eaves);

  if (hipped) {
    // Clean 4-slope hipped roof with properly tiled UVs
    const ridgeInset = Math.max(0.15, (Math.max(w, d) - Math.min(w, d)) * 0.5);
    const alongX = w >= d;
    const rx = alongX ? ridgeInset : 0;
    const rz = alongX ? 0 : ridgeInset;
    const y0 = roofY + 0.16;
    const y1 = roofY + 0.16 + pitchH;

    const pos: number[] = [];
    const uvs: number[] = [];

    const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
      pos.push(...a, ...b, ...c);
      uvs.push(a[0] / 3.8, (a[1] + a[2]) / 3.8, b[0] / 3.8, (b[1] + b[2]) / 3.8, c[0] / 3.8, (c[1] + c[2]) / 3.8);
    };
    const pushQuad = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      dPt: [number, number, number],
      uLen: number,
      vLen: number
    ) => {
      pos.push(...a, ...b, ...c, ...a, ...c, ...dPt);
      uvs.push(0, 0, uLen / 3.6, 0, uLen / 3.6, vLen / 3.0, 0, 0, uLen / 3.6, vLen / 3.0, 0, vLen / 3.0);
    };

    if (alongX) {
      const rL: [number, number, number] = [-rx, y1, 0];
      const rR: [number, number, number] = [rx, y1, 0];
      const slopeLen = Math.hypot(hd, pitchH);
      pushQuad([-hw, y0, hd], [hw, y0, hd], rR, rL, hw * 2, slopeLen);
      pushQuad([hw, y0, -hd], [-hw, y0, -hd], rL, rR, hw * 2, slopeLen);
      pushTri([hw, y0, hd], [hw, y0, -hd], rR);
      pushTri([-hw, y0, -hd], [-hw, y0, hd], rL);

      const ridgeBeam = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.8, rx * 2 + 0.12), 0.18, 0.22), capMat);
      ridgeBeam.position.set(0, y1 + 0.04, 0);
      rg.add(ridgeBeam);
    } else {
      const rF: [number, number, number] = [0, y1, rz];
      const rB: [number, number, number] = [0, y1, -rz];
      const slopeLen = Math.hypot(hw, pitchH);
      pushQuad([hw, y0, hd], [hw, y0, -hd], rB, rF, hd * 2, slopeLen);
      pushQuad([-hw, y0, -hd], [-hw, y0, hd], rF, rB, hd * 2, slopeLen);
      pushTri([-hw, y0, hd], [hw, y0, hd], rF);
      pushTri([hw, y0, -hd], [-hw, y0, -hd], rB);

      const ridgeBeam = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.18, Math.max(0.8, rz * 2 + 0.12)), capMat);
      ridgeBeam.position.set(0, y1 + 0.04, 0);
      rg.add(ridgeBeam);
    }

    const hipGeo = new THREE.BufferGeometry();
    hipGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    hipGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    hipGeo.computeVertexNormals();
    const hipMesh = new THREE.Mesh(hipGeo, roofMat);
    hipMesh.castShadow = true;
    hipMesh.receiveShadow = true;
    rg.add(hipMesh);
  } else {
    // Classic Eastern European pitched gable roof along longer axis
    const alongX = w >= d;
    const span = alongX ? d : w;
    const run = alongX ? w : d;
    const halfSpan = span * 0.5;
    const slopeHyp = Math.hypot(halfSpan + overhang, pitchH);
    const slopeAng = Math.atan2(pitchH, halfSpan + overhang);

    const roofLen = run + overhang * 2;
    const planeGeo = alongX
      ? makeWallBoxGeo(roofLen, 0.18, slopeHyp, 3.2)
      : makeWallBoxGeo(slopeHyp, 0.18, roofLen, 3.2);

    const yPivot = roofY + 0.16 + pitchH * 0.5;
    for (const side of [-1, 1]) {
      const slope = new THREE.Mesh(planeGeo, roofMat);
      slope.castShadow = true;
      slope.receiveShadow = true;
      if (alongX) {
        slope.position.set(0, yPivot, side * (halfSpan + overhang) * 0.5);
        slope.rotation.x = side * slopeAng;
      } else {
        slope.position.set(side * (halfSpan + overhang) * 0.5, yPivot, 0);
        slope.rotation.z = -side * slopeAng;
      }
      rg.add(slope);
    }

    // Triangular gable end walls (wallMat)
    const gShape = new THREE.Shape();
    gShape.moveTo(-halfSpan, 0);
    gShape.lineTo(halfSpan, 0);
    gShape.lineTo(0, pitchH);
    gShape.closePath();
    const gGeo = new THREE.ShapeGeometry(gShape);
    // Normalize gable UVs in world meters
    const guv = gGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < guv.count; i++) {
      guv.setXY(i, guv.getX(i) / 4.2, guv.getY(i) / 4.2);
    }
    for (const end of [-1, 1]) {
      const gMesh = new THREE.Mesh(gGeo, wallMat);
      if (alongX) {
        gMesh.position.set(end * (run * 0.5 - 0.04), roofY + 0.12, 0);
        gMesh.rotation.y = end > 0 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        gMesh.position.set(0, roofY + 0.12, end * (run * 0.5 - 0.04));
        if (end < 0) gMesh.rotation.y = Math.PI;
      }
      gMesh.castShadow = true;
      gMesh.receiveShadow = true;
      rg.add(gMesh);
    }

    // Ridge cap beam
    const ridgeBeam = new THREE.Mesh(
      alongX
        ? new THREE.BoxGeometry(roofLen + 0.08, 0.18, 0.28)
        : new THREE.BoxGeometry(0.28, 0.18, roofLen + 0.08),
      capMat
    );
    ridgeBeam.position.y = roofY + 0.16 + pitchH + 0.06;
    rg.add(ridgeBeam);
  }

  // Brick chimney with dark soot cap
  const chX = (buildingId % 2 === 0 ? 1 : -1) * (w * 0.22);
  const chZ = (buildingId % 3 === 0 ? -1 : 1) * (d * 0.16);
  const chH = pitchH + 1.05;
  const chimney = new THREE.Mesh(makeWallBoxGeo(0.72, chH, 0.72, 2.0), chimneyMat);
  chimney.position.set(chX, roofY + chH * 0.5 + 0.15, chZ);
  chimney.castShadow = true;
  chimney.receiveShadow = true;
  rg.add(chimney);

  const chCap = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.16, 0.92), capMat);
  chCap.position.set(chX, roofY + chH + 0.22, chZ);
  rg.add(chCap);

  return rg;
}

export class BuildingMeshManager {
  public readonly group = new THREE.Group();
  private readonly entries = new Map<number, BuildingEntry>();
  private cutaway = false;

  private readonly wallTex = createBuildingWallTextures();
  private readonly roofTex = createRoofTexture();
  private readonly woodSandTex = createWoodSandbagTextures();
  private readonly winTex = createWindowTexture();

  private readonly winMat: THREE.MeshStandardMaterial;
  private readonly sillMat: THREE.MeshStandardMaterial;
  private readonly doorMat: THREE.MeshStandardMaterial;
  private readonly slabMat: THREE.MeshStandardMaterial;
  private readonly floorInnerMat: THREE.MeshStandardMaterial;
  private readonly sandbagMat: THREE.MeshStandardMaterial;
  private readonly rubbleMat: THREE.MeshStandardMaterial;
  private readonly brickRubbleMat: THREE.MeshStandardMaterial;
  private readonly chimneyMat: THREE.MeshStandardMaterial;
  private readonly capMat: THREE.MeshStandardMaterial;

  private readonly sharedMats: Set<THREE.Material>;

  constructor() {
    this.group.name = 'world-buildings-root';

    this.winMat = new THREE.MeshStandardMaterial({
      map: this.winTex,
      roughness: 0.35,
      metalness: 0.18,
    });
    this.sillMat = new THREE.MeshStandardMaterial({
      color: 0x8d887d,
      roughness: 0.92,
    });
    this.doorMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x7a624a,
      roughness: 0.9,
    });
    this.slabMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      bumpMap: this.wallTex.bumpMap,
      bumpScale: 0.16,
      color: 0x726f66,
      roughness: 0.95,
    });
    this.floorInnerMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x6f6554,
      roughness: 0.94,
    });
    this.sandbagMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.sandbagMap,
      bumpMap: this.woodSandTex.sandbagMap,
      bumpScale: 0.18,
      color: 0xc8baa0,
      roughness: 0.96,
    });
    this.rubbleMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      bumpMap: this.wallTex.bumpMap,
      bumpScale: 0.25,
      color: 0x666057,
      roughness: 0.97,
    });
    this.brickRubbleMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.brickMap,
      bumpMap: this.wallTex.bumpMap,
      bumpScale: 0.22,
      color: 0x9b7e70,
      roughness: 0.95,
    });
    this.chimneyMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.brickMap,
      bumpMap: this.wallTex.bumpMap,
      bumpScale: 0.18,
      color: 0xa47b6e,
      roughness: 0.94,
    });
    this.capMat = new THREE.MeshStandardMaterial({
      color: 0x35373a,
      roughness: 0.88,
      metalness: 0.1,
    });

    this.sharedMats = new Set([
      this.winMat,
      this.sillMat,
      this.doorMat,
      this.slabMat,
      this.floorInnerMat,
      this.sandbagMat,
      this.rubbleMat,
      this.brickRubbleMat,
      this.chimneyMat,
      this.capMat,
    ]);
  }

  public setFloorViewCutaway(enabled: boolean): void {
    if (this.cutaway === enabled) return;
    this.cutaway = enabled;
    for (const entry of this.entries.values()) {
      this.applyCutaway(entry);
    }
  }

  public isFloorViewCutaway(): boolean {
    return this.cutaway;
  }

  private applyCutaway(entry: BuildingEntry): void {
    if (entry.rubbleGroup.visible) return;
    entry.roofGroup.visible = !this.cutaway;
    for (let f = 0; f < entry.floorGroups.length; f++) {
      const fg = entry.floorGroups[f];
      const fullWalls = fg.getObjectByName('full-walls');
      if (fullWalls) fullWalls.visible = !this.cutaway;
      const stubWalls = fg.getObjectByName('stub-walls');
      if (stubWalls) stubWalls.visible = this.cutaway;
    }
  }

  private addFramedWindow(
    parent: THREE.Group,
    x: number,
    y: number,
    z: number,
    rotY: number,
    fortified: boolean
  ): void {
    const winGroup = new THREE.Group();
    winGroup.position.set(x, y, z);
    winGroup.rotation.y = rotY;

    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.12, 1.32), this.winMat);
    pane.position.z = 0.03;
    winGroup.add(pane);

    // Protruding concrete sill ledge & top lintel
    const sill = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.14, 0.24), this.sillMat);
    sill.position.set(0, -0.68, 0.08);
    winGroup.add(sill);

    const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.12, 0.14), this.sillMat);
    lintel.position.set(0, 0.70, 0.04);
    winGroup.add(lintel);

    if (fortified) {
      // Staggered sandbag barricade tucked cleanly across window base
      const lowerBag = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.34, 0.42), this.sandbagMat);
      lowerBag.position.set(0, -0.44, 0.22);
      lowerBag.receiveShadow = true;
      winGroup.add(lowerBag);

      const upperBag = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.26, 0.36), this.sandbagMat);
      upperBag.position.set(0.08, -0.15, 0.2);
      upperBag.rotation.z = 0.04;
      winGroup.add(upperBag);
    }

    parent.add(winGroup);
  }

  private createEntry(b: WorldBuildingState): BuildingEntry {
    const group = new THREE.Group();
    const pal = pickWallPalette(b.id);
    const wallMat = new THREE.MeshStandardMaterial({
      map: pal.useBrick ? this.wallTex.brickMap : this.wallTex.plasterMap,
      bumpMap: this.wallTex.bumpMap,
      bumpScale: pal.useBrick ? 0.22 : 0.16,
      color: pal.wall,
      roughness: 0.92,
      metalness: 0.02,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      color: pal.trim,
      roughness: 0.94,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      map: this.roofTex.map,
      bumpMap: this.roofTex.bumpMap,
      bumpScale: 0.28,
      color: pal.roof,
      roughness: 0.88,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const facColor = b.fortifyFaction === 'WEST' ? 0x3b8eea : b.fortifyFaction === 'EAST' ? 0xd93e3e : 0x0;

    const floorGroups: THREE.Group[] = [];
    const roofGroup = new THREE.Group();
    const rubbleGroup = new THREE.Group();

    const w = b.width;
    const d = b.depth;
    const intact = Math.max(0, Math.min(b.floors, b.intactFloors));
    const wallT = 0.36;

    // Ground stone foundation plinth
    const plinth = new THREE.Mesh(makeWallBoxGeo(w + 0.56, 0.4, d + 0.56, 3.6), trimMat);
    plinth.position.y = 0.2;
    plinth.receiveShadow = true;
    plinth.castShadow = true;
    group.add(plinth);

    if (!b.collapsed) {
      for (let f = 0; f < intact; f++) {
        const fg = new THREE.Group();
        fg.position.y = 0.36 + f * FLOOR_HEIGHT;

        // Interior floor slab (textured wood plank floor clear in FloorView cutaway)
        const slab = new THREE.Mesh(makeWallBoxGeo(w - 0.1, 0.22, d - 0.1, 3.0), this.floorInnerMat);
        slab.position.y = 0.11;
        slab.receiveShadow = true;
        fg.add(slab);

        // Full exterior walls (hidden during cutaway so squads inside read cleanly)
        const fullWalls = new THREE.Group();
        fullWalls.name = 'full-walls';

        // Front & back walls
        for (const sz of [-1, 1]) {
          const wall = new THREE.Mesh(makeWallBoxGeo(w, FLOOR_HEIGHT, wallT), wallMat);
          wall.position.set(0, FLOOR_HEIGHT * 0.5, sz * (d * 0.5 - wallT * 0.5));
          wall.castShadow = true;
          wall.receiveShadow = true;
          fullWalls.add(wall);

          const winCount = Math.max(2, Math.floor(w / 2.8));
          const doorSlot = f === 0 && sz === 1 ? Math.floor(winCount / 2) : -1;
          for (let i = 0; i < winCount; i++) {
            const wx = ((i + 0.5) / winCount - 0.5) * (w - 1.5);
            if (i === doorSlot) {
              // Ground-floor wooden entry door + frame + stone stoop
              const frame = new THREE.Mesh(new THREE.BoxGeometry(1.36, 2.08, 0.14), this.sillMat);
              frame.position.set(wx, 1.04, sz * (d * 0.5 + 0.02));
              fullWalls.add(frame);

              const door = new THREE.Mesh(new THREE.BoxGeometry(1.08, 1.92, 0.08), this.doorMat);
              door.position.set(wx, 0.98, sz * (d * 0.5 + 0.06));
              fullWalls.add(door);

              const step = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.18, 0.65), this.sillMat);
              step.position.set(wx, 0.09, sz * (d * 0.5 + 0.34));
              step.receiveShadow = true;
              fullWalls.add(step);
              continue;
            }
            this.addFramedWindow(
              fullWalls,
              wx,
              1.48,
              sz * (d * 0.5),
              sz > 0 ? 0 : Math.PI,
              b.fortified
            );
          }
        }

        // Left & right walls
        for (const sx of [-1, 1]) {
          const wall = new THREE.Mesh(makeWallBoxGeo(wallT, FLOOR_HEIGHT, d - wallT * 2), wallMat);
          wall.position.set(sx * (w * 0.5 - wallT * 0.5), FLOOR_HEIGHT * 0.5, 0);
          wall.castShadow = true;
          wall.receiveShadow = true;
          fullWalls.add(wall);

          const winCount = Math.max(2, Math.floor(d / 2.8));
          for (let i = 0; i < winCount; i++) {
            const wz = ((i + 0.5) / winCount - 0.5) * (d - 1.5);
            this.addFramedWindow(
              fullWalls,
              sx * (w * 0.5),
              1.48,
              wz,
              sx > 0 ? Math.PI / 2 : -Math.PI / 2,
              b.fortified
            );
          }
        }

        // Architectural corner quoins & inter-floor stringcourse ledge (hides floor seams cleanly)
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const col = new THREE.Mesh(makeWallBoxGeo(0.52, FLOOR_HEIGHT + 0.02, 0.52, 2.4), trimMat);
            col.position.set(sx * (w * 0.5 - 0.08), FLOOR_HEIGHT * 0.5, sz * (d * 0.5 - 0.08));
            fullWalls.add(col);
          }
        }

        if (f > 0) {
          const belt = new THREE.Mesh(new THREE.BoxGeometry(w + 0.24, 0.2, d + 0.24), trimMat);
          belt.position.y = 0.04;
          fullWalls.add(belt);
        }

        // Fortification faction cloth marker band
        if (b.fortified && b.fortifyFaction && f === 0) {
          const strip = new THREE.Mesh(
            new THREE.BoxGeometry(w + 0.28, 0.22, d + 0.28),
            new THREE.MeshBasicMaterial({ color: facColor })
          );
          strip.position.y = FLOOR_HEIGHT - 0.24;
          fullWalls.add(strip);
        }
        fg.add(fullWalls);

        // Waist-high cutaway stub walls + low interior room divider (FloorView ON)
        const stubWalls = new THREE.Group();
        stubWalls.name = 'stub-walls';
        stubWalls.visible = false;
        const stubH = 0.68;
        for (const sz of [-1, 1]) {
          const st = new THREE.Mesh(makeWallBoxGeo(w, stubH, 0.26, 3.0), trimMat);
          st.position.set(0, stubH * 0.5 + 0.2, sz * (d * 0.5 - 0.13));
          stubWalls.add(st);
        }
        for (const sx of [-1, 1]) {
          const st = new THREE.Mesh(makeWallBoxGeo(0.26, stubH, d - 0.52, 3.0), trimMat);
          st.position.set(sx * (w * 0.5 - 0.13), stubH * 0.5 + 0.2, 0);
          stubWalls.add(st);
        }
        const div = new THREE.Mesh(new THREE.BoxGeometry(w * 0.6, 0.42, 0.18), trimMat);
        div.position.set(-w * 0.1, 0.42, 0);
        stubWalls.add(div);
        fg.add(stubWalls);

        floorGroups.push(fg);
        group.add(fg);
      }

      // Pitched gable or hipped roof with overhanging eaves & chimney
      const roofY = 0.36 + intact * FLOOR_HEIGHT;
      if (intact >= b.floors && intact > 0) {
        const pitched = buildGableRoof(
          w,
          d,
          roofY,
          roofMat,
          wallMat,
          trimMat,
          this.chimneyMat,
          this.capMat,
          b.id % 2 === 1,
          b.id
        );
        roofGroup.add(pitched);
      } else if (intact > 0) {
        const brokenSlab = new THREE.Mesh(makeWallBoxGeo(w + 0.12, 0.32, d + 0.12, 3.4), this.slabMat);
        brokenSlab.position.y = roofY + 0.16;
        brokenSlab.receiveShadow = true;
        roofGroup.add(brokenSlab);
        // Damaged low parapet debris
        for (let i = 0; i < 4; i++) {
          const deb = new THREE.Mesh(
            new THREE.BoxGeometry(1.1 + (i % 2) * 0.5, 0.42, 0.7),
            i % 2 === 0 ? this.brickRubbleMat : this.rubbleMat
          );
          deb.position.set((i - 1.5) * (w * 0.22), roofY + 0.38, (i % 2 === 0 ? 1 : -1) * (d * 0.32));
          deb.rotation.set(0.18, i * 0.7, -0.14);
          roofGroup.add(deb);
        }
      }
      group.add(roofGroup);
      rubbleGroup.visible = false;
    } else {
      // Gritty collapsed brick & concrete rubble mound
      roofGroup.visible = false;
      const baseMound = new THREE.Mesh(
        new THREE.CylinderGeometry(Math.max(w, d) * 0.42, Math.max(w, d) * 0.68, 1.55, 10),
        this.rubbleMat
      );
      baseMound.position.y = 0.72;
      baseMound.scale.set(1, 1, d / Math.max(1, w));
      baseMound.receiveShadow = true;
      rubbleGroup.add(baseMound);

      for (let i = 0; i < 14; i++) {
        const ang = (i / 14) * Math.PI * 2 + b.id * 0.4;
        const dist = (0.16 + (i % 3) * 0.16) * Math.min(w, d);
        const chunk = new THREE.Mesh(
          new THREE.BoxGeometry(1.1 + (i % 3) * 0.6, 0.45 + (i % 2) * 0.42, 0.85 + ((i + 1) % 3) * 0.5),
          i % 3 === 0 ? this.brickRubbleMat : this.rubbleMat
        );
        chunk.position.set(Math.cos(ang) * dist, 0.78 + (i % 3) * 0.36, Math.sin(ang) * dist);
        chunk.rotation.set((i % 5) * 0.24, ang, ((i + 2) % 4) * 0.22);
        chunk.castShadow = true;
        chunk.receiveShadow = true;
        rubbleGroup.add(chunk);
      }
      group.add(rubbleGroup);
      rubbleGroup.visible = true;
    }

    const entry: BuildingEntry = {
      group,
      floorGroups,
      roofGroup,
      rubbleGroup,
      signature: this.makeSignature(b),
    };
    this.applyCutaway(entry);
    return entry;
  }

  private makeSignature(b: WorldBuildingState): string {
    return `${b.intactFloors}|${b.collapsed ? 1 : 0}|${b.fortified ? 1 : 0}|${b.fortifyFaction ?? ''}`;
  }

  public update(buildings: WorldBuildingState[]): void {
    const aliveIds = new Set<number>();
    for (const b of buildings) {
      aliveIds.add(b.id);
      const sig = this.makeSignature(b);
      let entry = this.entries.get(b.id);
      if (!entry || entry.signature !== sig) {
        if (entry) {
          this.disposeGroup(entry.group);
          this.group.remove(entry.group);
        }
        entry = this.createEntry(b);
        this.entries.set(b.id, entry);
        this.group.add(entry.group);
      }
      entry.group.position.set(b.x, b.y, b.z);
      entry.group.rotation.y = b.rotation;
    }

    for (const [id, entry] of this.entries) {
      if (!aliveIds.has(id)) {
        this.disposeGroup(entry.group);
        this.group.remove(entry.group);
        this.entries.delete(id);
      }
    }
  }

  private disposeGroup(g: THREE.Group): void {
    const disposedMats = new Set<THREE.Material>();
    g.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const m = obj.material;
        if (m instanceof THREE.Material && !this.sharedMats.has(m) && !disposedMats.has(m)) {
          disposedMats.add(m);
          m.dispose();
        }
      }
    });
  }

  public dispose(): void {
    for (const entry of this.entries.values()) {
      this.disposeGroup(entry.group);
    }
    this.entries.clear();
    for (const m of this.sharedMats) {
      m.dispose();
    }
  }
}
