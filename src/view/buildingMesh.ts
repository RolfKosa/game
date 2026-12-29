import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { WorldBuildingState } from '../sim/types';
import {
  createBuildingWallTextures,
  createContactShadowTexture,
  createRoofTexture,
  createWindowTexture,
  createWoodSandbagTextures,
} from './textures';

/**
 * Merges static child meshes sharing the same material and shadow flags inside `root`
 * into single draw calls while preserving relative transforms and FloorView cutaway groups.
 */
function mergeStaticGroupByMaterial(root: THREE.Group): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();

  interface Bucket {
    material: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    geos: THREE.BufferGeometry[];
  }
  const buckets = new Map<string, Bucket>();
  const origMeshes: THREE.Mesh[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (Array.isArray(obj.material)) return;
    origMeshes.push(obj);
    const key = `${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: obj.material,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        geos: [],
      };
      buckets.set(key, bucket);
    }

    const baseGeo = obj.geometry;
    const g = baseGeo.index ? baseGeo.toNonIndexed() : baseGeo.clone();
    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    for (const attrName of Object.keys(g.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
        g.deleteAttribute(attrName);
      }
    }
    relMat.multiplyMatrices(invRoot, obj.matrixWorld);
    g.applyMatrix4(relMat);
    bucket.geos.push(g);
  });

  if (origMeshes.length <= 1) {
    for (const bucket of buckets.values()) {
      for (const g of bucket.geos) g.dispose();
    }
    return;
  }

  const mergedResults: Array<{ geo: THREE.BufferGeometry; bucket: Bucket }> = [];
  let ok = true;
  for (const bucket of buckets.values()) {
    const merged = mergeGeometries(bucket.geos, false);
    for (const g of bucket.geos) g.dispose();
    if (!merged) {
      ok = false;
      break;
    }
    mergedResults.push({ geo: merged, bucket });
  }

  if (!ok) {
    for (const r of mergedResults) r.geo.dispose();
    return;
  }

  const disposedOrigGeos = new Set<THREE.BufferGeometry>();
  for (const m of origMeshes) {
    if (!disposedOrigGeos.has(m.geometry)) {
      disposedOrigGeos.add(m.geometry);
      m.geometry.dispose();
    }
  }
  root.clear();
  for (const r of mergedResults) {
    const mesh = new THREE.Mesh(r.geo, r.bucket.material);
    mesh.castShadow = r.bucket.castShadow;
    mesh.receiveShadow = r.bucket.receiveShadow;
    root.add(mesh);
  }
}

interface BuildingEntry {
  group: THREE.Group;
  exteriorGroup: THREE.Group;
  cutawayStubsGroup: THREE.Group;
  slabsGroup: THREE.Group;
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
    { wall: 0xb8af9a, trim: 0x716a5d, roof: 0x8a5240, useBrick: false }, // warm stucco + weathered terracotta
    { wall: 0x9fa59e, trim: 0x626660, roof: 0x525a62, useBrick: false }, // muted concrete + slate
    { wall: 0xb39b78, trim: 0x6e5e48, roof: 0x694c3c, useBrick: false }, // ochre plaster + oxide roof
    { wall: 0xb89a8f, trim: 0x675b52, roof: 0x484f57, useBrick: true },  // weathered brick + dark charcoal slate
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
interface RoofDetailMats {
  gutterMat: THREE.MeshStandardMaterial;
}

function buildGableRoof(
  w: number,
  d: number,
  roofY: number,
  roofMat: THREE.MeshStandardMaterial,
  wallMat: THREE.MeshStandardMaterial,
  trimMat: THREE.MeshStandardMaterial,
  chimneyMat: THREE.MeshStandardMaterial,
  capMat: THREE.MeshStandardMaterial,
  detailMats: RoofDetailMats,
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

  const alongX = w >= d;
  if (hipped) {
    // Clean 4-slope hipped roof with properly tiled UVs
    const ridgeInset = Math.max(0.15, (Math.max(w, d) - Math.min(w, d)) * 0.5);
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

    // Triangular gable end walls (wallMat) + attic louver vents
    const gShape = new THREE.Shape();
    gShape.moveTo(-halfSpan, 0);
    gShape.lineTo(halfSpan, 0);
    gShape.lineTo(0, pitchH);
    gShape.closePath();
    const gGeo = new THREE.ShapeGeometry(gShape);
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

      // Attic louver vent centered on gable triangle
      const ventGroup = new THREE.Group();
      if (alongX) {
        ventGroup.position.set(end * (run * 0.5 + 0.02), roofY + 0.12 + pitchH * 0.42, 0);
        ventGroup.rotation.y = end > 0 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        ventGroup.position.set(0, roofY + 0.12 + pitchH * 0.42, end * (run * 0.5 + 0.02));
        if (end < 0) ventGroup.rotation.y = Math.PI;
      }
      const vBack = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.56, 0.08), capMat);
      vBack.receiveShadow = true;
      ventGroup.add(vBack);
      const vFrame = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.1, 0.12), trimMat);
      vFrame.position.y = 0.28;
      vFrame.receiveShadow = true;
      ventGroup.add(vFrame);
      const vSill = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.09, 0.14), trimMat);
      vSill.position.y = -0.28;
      vSill.receiveShadow = true;
      ventGroup.add(vSill);
      for (const ly of [-0.14, 0, 0.14]) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.05, 0.1), trimMat);
        slat.position.set(0, ly, 0.03);
        slat.rotation.x = 0.35;
        slat.receiveShadow = true;
        ventGroup.add(slat);
      }
      rg.add(ventGroup);
    }

    // Ridge cap beam
    const ridgeBeam = new THREE.Mesh(
      alongX
        ? new THREE.BoxGeometry(roofLen + 0.08, 0.18, 0.28)
        : new THREE.BoxGeometry(0.28, 0.18, roofLen + 0.08),
      capMat
    );
    ridgeBeam.position.y = roofY + 0.16 + pitchH + 0.06;
    ridgeBeam.receiveShadow = true;
    rg.add(ridgeBeam);
  }

  // Weathered zinc eaves gutters + vertical corner downspouts (hide cleanly in FloorView cutaway)
  const gutterLen = (alongX ? w : d) + overhang * 1.9;
  for (const side of [-1, 1]) {
    const gutter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, gutterLen, 5),
      detailMats.gutterMat
    );
    if (alongX) {
      gutter.rotation.z = Math.PI / 2;
      gutter.position.set(0, roofY + 0.04, side * (d * 0.5 + overhang * 0.96));
    } else {
      gutter.rotation.x = Math.PI / 2;
      gutter.position.set(side * (w * 0.5 + overhang * 0.96), roofY + 0.04, 0);
    }
    gutter.receiveShadow = true;
    rg.add(gutter);
  }
  const pipeH = Math.max(0.5, roofY - 0.12);
  for (const end of [-1, 1]) {
    const side = end;
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, pipeH, 5), detailMats.gutterMat);
    const px = end * (w * 0.5 + 0.06);
    const pz = side * (d * 0.5 + 0.06);
    pipe.position.set(px, 0.14 + pipeH * 0.5, pz);
    pipe.receiveShadow = true;
    rg.add(pipe);
  }

  // Brick chimney with zinc flashing collar, soot cap & twin chimney pots
  const chX = (buildingId % 2 === 0 ? 1 : -1) * (w * 0.22);
  const chZ = (buildingId % 3 === 0 ? -1 : 1) * (d * 0.16);
  const chH = pitchH + 1.05;
  const chimney = new THREE.Mesh(makeWallBoxGeo(0.72, chH, 0.72, 2.0), chimneyMat);
  chimney.position.set(chX, roofY + chH * 0.5 + 0.15, chZ);
  chimney.castShadow = true;
  chimney.receiveShadow = true;
  rg.add(chimney);

  const flashing = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.14, 0.9), detailMats.gutterMat);
  flashing.position.set(chX, roofY + pitchH * 0.56, chZ);
  flashing.receiveShadow = true;
  rg.add(flashing);

  const chCap = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.16, 0.92), capMat);
  chCap.position.set(chX, roofY + chH + 0.22, chZ);
  chCap.receiveShadow = true;
  rg.add(chCap);

  for (const ox of [-0.18, 0.18]) {
    const pot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.115, 0.34, 6),
      chimneyMat
    );
    pot.position.set(chX + ox, roofY + chH + 0.46, chZ);
    pot.castShadow = true;
    pot.receiveShadow = true;
    rg.add(pot);
  }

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
  private readonly contactShadowTex = createContactShadowTexture();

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
  private readonly gutterMat: THREE.MeshStandardMaterial;
  private readonly shutterGreenMat: THREE.MeshStandardMaterial;
  private readonly shutterBrownMat: THREE.MeshStandardMaterial;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;

  private readonly sharedMats: Set<THREE.Material>;

  constructor() {
    this.group.name = 'world-buildings-root';

    const wallNormalProps = this.wallTex.normalMap
      ? { normalMap: this.wallTex.normalMap }
      : { bumpMap: this.wallTex.bumpMap };

    this.winMat = new THREE.MeshStandardMaterial({
      map: this.winTex,
      roughness: 0.3,
      metalness: 0.22,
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
      ...wallNormalProps,
      ...(this.wallTex.normalMap ? { normalScale: new THREE.Vector2(0.7, 0.7) } : { bumpScale: 0.16 }),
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
      ...wallNormalProps,
      ...(this.wallTex.normalMap ? { normalScale: new THREE.Vector2(1.2, 1.2) } : { bumpScale: 0.25 }),
      color: 0x666057,
      roughness: 0.97,
    });
    this.brickRubbleMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.brickMap,
      ...wallNormalProps,
      ...(this.wallTex.normalMap ? { normalScale: new THREE.Vector2(1.25, 1.25) } : { bumpScale: 0.22 }),
      color: 0x9b7e70,
      roughness: 0.95,
    });
    this.chimneyMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.brickMap,
      ...wallNormalProps,
      ...(this.wallTex.normalMap ? { normalScale: new THREE.Vector2(0.95, 0.95) } : { bumpScale: 0.18 }),
      color: 0xa47b6e,
      roughness: 0.94,
    });
    this.capMat = new THREE.MeshStandardMaterial({
      color: 0x222528,
      roughness: 0.9,
      metalness: 0.08,
    });
    this.gutterMat = new THREE.MeshStandardMaterial({
      color: 0x4d5359,
      roughness: 0.54,
      metalness: 0.48,
      userData: { usesEnvMap: true },
    });
    this.shutterGreenMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x4d5f4a,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.shutterBrownMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x604938,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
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
      this.gutterMat,
      this.shutterGreenMat,
      this.shutterBrownMat,
      this.contactShadowMat,
    ]);
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    this.winMat.envMap = tex;
    this.winMat.envMapIntensity = 0.9;
    this.winMat.needsUpdate = true;
    this.gutterMat.envMap = tex;
    this.gutterMat.envMapIntensity = 0.85;
    this.gutterMat.needsUpdate = true;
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
    entry.exteriorGroup.visible = !this.cutaway;
    entry.cutawayStubsGroup.visible = this.cutaway;
  }

  private addFramedWindow(
    parent: THREE.Group,
    x: number,
    y: number,
    z: number,
    rotY: number,
    fortified: boolean,
    shutterMat: THREE.MeshStandardMaterial | null = null
  ): void {
    const winGroup = new THREE.Group();
    winGroup.position.set(x, y, z);
    winGroup.rotation.y = rotY;

    // Dark recessed reveal creating deep architectural shadow behind sash glass
    const recess = new THREE.Mesh(new THREE.BoxGeometry(1.18, 1.38, 0.06), this.capMat);
    recess.position.set(0, 0, 0.015);
    recess.receiveShadow = true;
    winGroup.add(recess);

    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 1.28), this.winMat);
    pane.position.z = 0.052;
    pane.receiveShadow = true;
    winGroup.add(pane);

    // Side stone jambs framing the recessed opening
    for (const side of [-1, 1]) {
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.38, 0.14), this.sillMat);
      jamb.position.set(side * 0.59, 0, 0.06);
      jamb.receiveShadow = true;
      winGroup.add(jamb);
    }

    // Sloped concrete sill ledge & top lintel
    const sill = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.12, 0.28), this.sillMat);
    sill.position.set(0, -0.68, 0.1);
    sill.rotation.x = 0.06;
    sill.receiveShadow = true;
    winGroup.add(sill);

    const lintel = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.14, 0.18), this.sillMat);
    lintel.position.set(0, 0.71, 0.055);
    lintel.receiveShadow = true;
    winGroup.add(lintel);

    // Slightly angled wooden rural shutters on stucco buildings
    if (shutterMat && !fortified) {
      for (const side of [-1, 1]) {
        const shutter = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.28, 0.05), shutterMat);
        shutter.position.set(side * 0.84, 0, 0.12);
        shutter.rotation.y = -side * 0.3;
        shutter.receiveShadow = true;
        winGroup.add(shutter);
      }
    }

    if (fortified) {
      // Staggered sandbag barricade tucked cleanly across window base
      const lowerBag = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.34, 0.42), this.sandbagMat);
      lowerBag.position.set(0, -0.44, 0.24);
      lowerBag.receiveShadow = true;
      winGroup.add(lowerBag);

      const upperBag = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.26, 0.36), this.sandbagMat);
      upperBag.position.set(0.08, -0.15, 0.22);
      upperBag.rotation.z = 0.04;
      upperBag.receiveShadow = true;
      winGroup.add(upperBag);
    }

    parent.add(winGroup);
  }

  private createEntry(b: WorldBuildingState): BuildingEntry {
    const group = new THREE.Group();
    const pal = pickWallPalette(b.id);
    const shutterMat = !pal.useBrick && b.id % 2 === 0
      ? (b.id % 4 === 0 ? this.shutterGreenMat : this.shutterBrownMat)
      : null;

    const wallMat = new THREE.MeshStandardMaterial({
      map: pal.useBrick ? this.wallTex.brickMap : this.wallTex.plasterMap,
      ...(this.wallTex.normalMap
        ? {
            normalMap: this.wallTex.normalMap,
            normalScale: new THREE.Vector2(pal.useBrick ? 1.1 : 0.75, pal.useBrick ? 1.1 : 0.75),
          }
        : { bumpMap: this.wallTex.bumpMap, bumpScale: pal.useBrick ? 0.22 : 0.16 }),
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
      bumpScale: 0.36,
      color: pal.roof,
      roughness: 0.88,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const facColor = b.fortifyFaction === 'WEST' ? 0x3b8eea : b.fortifyFaction === 'EAST' ? 0xd93e3e : 0x0;

    const exteriorGroup = new THREE.Group();
    exteriorGroup.name = 'exterior-group';
    const cutawayStubsGroup = new THREE.Group();
    cutawayStubsGroup.name = 'cutaway-stubs-group';
    cutawayStubsGroup.visible = false;
    const slabsGroup = new THREE.Group();
    slabsGroup.name = 'slabs-group';
    const rubbleGroup = new THREE.Group();

    const w = b.width;
    const d = b.depth;
    const intact = Math.max(0, Math.min(b.floors, b.intactFloors));
    const wallT = 0.36;

    // Soft feathered ground contact AO shadow skirt anchoring building to the earth
    const aoGeo = new THREE.PlaneGeometry(w + 2.8, d + 2.8);
    aoGeo.rotateX(-Math.PI / 2);
    const aoMesh = new THREE.Mesh(aoGeo, this.contactShadowMat);
    aoMesh.position.y = 0.04;
    aoMesh.castShadow = false;
    aoMesh.receiveShadow = false;
    group.add(aoMesh);

    // Ground stone foundation plinth
    const plinth = new THREE.Mesh(makeWallBoxGeo(w + 0.56, 0.4, d + 0.56, 3.6), trimMat);
    plinth.position.y = 0.2;
    plinth.receiveShadow = true;
    plinth.castShadow = true;
    group.add(plinth);

    if (!b.collapsed) {
      for (let f = 0; f < intact; f++) {
        const floorY = 0.36 + f * FLOOR_HEIGHT;

        // Interior floor slab (always visible in both normal and FloorView cutaway modes)
        const slab = new THREE.Mesh(makeWallBoxGeo(w - 0.1, 0.22, d - 0.1, 3.0), this.floorInnerMat);
        slab.position.y = floorY + 0.11;
        slab.receiveShadow = true;
        slabsGroup.add(slab);

        // Full exterior walls merged once across all floors + roof (~165 draw calls saved!)
        const fullWalls = new THREE.Group();
        fullWalls.position.y = floorY;

        // Front & back walls
        for (const sz of [-1, 1]) {
          const wall = new THREE.Mesh(makeWallBoxGeo(w, FLOOR_HEIGHT, wallT), wallMat);
          wall.position.set(0, FLOOR_HEIGHT * 0.5, sz * (d * 0.5 - wallT * 0.5));
          wall.castShadow = true;
          wall.receiveShadow = true;
          fullWalls.add(wall);

          const winCount = Math.max(2, Math.floor(w / 2.8));
          const centerSlot = Math.floor(winCount / 2);
          const doorSlot = f === 0 && sz === 1 ? centerSlot : -1;
          const balconySlot = f === 1 && intact >= 2 && sz === 1 ? centerSlot : -1;
          for (let i = 0; i < winCount; i++) {
            const wx = ((i + 0.5) / winCount - 0.5) * (w - 1.5);
            if (i === doorSlot) {
              // Ground-floor wooden entry door + frame + pitched porch canopy + brackets + grounded steps
              const frame = new THREE.Mesh(new THREE.BoxGeometry(1.36, 2.08, 0.14), this.sillMat);
              frame.position.set(wx, 1.04, sz * (d * 0.5 + 0.02));
              frame.receiveShadow = true;
              fullWalls.add(frame);

              const door = new THREE.Mesh(new THREE.BoxGeometry(1.08, 1.92, 0.08), this.doorMat);
              door.position.set(wx, 0.98, sz * (d * 0.5 + 0.06));
              door.receiveShadow = true;
              fullWalls.add(door);

              const canopy = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.09, 0.96), this.gutterMat);
              canopy.position.set(wx, 2.24, sz * (d * 0.5 + 0.44));
              canopy.rotation.x = sz * 0.22;
              canopy.receiveShadow = true;
              fullWalls.add(canopy);

              for (const bx of [-0.74, 0.74]) {
                const brace = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.78), this.gutterMat);
                brace.position.set(wx + bx, 1.98, sz * (d * 0.5 + 0.34));
                brace.rotation.x = -sz * 0.62;
                brace.receiveShadow = true;
                fullWalls.add(brace);
              }

              const stepUpper = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.16, 0.54), this.sillMat);
              stepUpper.position.set(wx, 0.12, sz * (d * 0.5 + 0.26));
              stepUpper.receiveShadow = true;
              fullWalls.add(stepUpper);

              const stepLower = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.24, 0.92), this.sillMat);
              stepLower.position.set(wx, -0.06, sz * (d * 0.5 + 0.46));
              stepLower.receiveShadow = true;
              fullWalls.add(stepLower);
              continue;
            }
            this.addFramedWindow(
              fullWalls,
              wx,
              1.48,
              sz * (d * 0.5),
              sz > 0 ? 0 : Math.PI,
              b.fortified,
              i === balconySlot ? null : shutterMat
            );

            // Upper-floor concrete balcony with weathered zinc-iron railings & balusters
            if (i === balconySlot) {
              const balW = 1.96;
              const balD = 1.04;
              const balZ = sz * (d * 0.5 + balD * 0.5);
              const balSlab = new THREE.Mesh(new THREE.BoxGeometry(balW, 0.16, balD), this.sillMat);
              balSlab.position.set(wx, 0.16, balZ);
              balSlab.receiveShadow = true;
              fullWalls.add(balSlab);

              for (const bx of [-0.72, 0.72]) {
                const bSupport = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.34, 0.78), this.sillMat);
                bSupport.position.set(wx + bx, -0.02, sz * (d * 0.5 + 0.36));
                bSupport.receiveShadow = true;
                fullWalls.add(bSupport);
              }

              const frontZ = sz * (d * 0.5 + balD - 0.04);
              const topRail = new THREE.Mesh(new THREE.BoxGeometry(balW, 0.05, 0.05), this.gutterMat);
              topRail.position.set(wx, 1.08, frontZ);
              topRail.receiveShadow = true;
              fullWalls.add(topRail);

              const botRail = new THREE.Mesh(new THREE.BoxGeometry(balW, 0.04, 0.04), this.gutterMat);
              botRail.position.set(wx, 0.32, frontZ);
              botRail.receiveShadow = true;
              fullWalls.add(botRail);

              for (const sxRail of [-1, 1]) {
                const sTop = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, balD), this.gutterMat);
                sTop.position.set(wx + sxRail * (balW * 0.5 - 0.025), 1.08, balZ);
                sTop.receiveShadow = true;
                fullWalls.add(sTop);

                const cornerPost = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.88, 0.06), this.gutterMat);
                cornerPost.position.set(wx + sxRail * (balW * 0.5 - 0.025), 0.68, frontZ);
                cornerPost.receiveShadow = true;
                fullWalls.add(cornerPost);
              }

              for (let k = -3; k <= 3; k++) {
                const baluster = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.78, 0.03), this.gutterMat);
                baluster.position.set(wx + k * 0.25, 0.68, frontZ);
                baluster.receiveShadow = true;
                fullWalls.add(baluster);
              }
            }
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
              b.fortified,
              shutterMat
            );
          }
        }

        // Architectural corner quoins & inter-floor stringcourse ledge (hides floor seams cleanly)
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const col = new THREE.Mesh(makeWallBoxGeo(0.52, FLOOR_HEIGHT + 0.02, 0.52, 2.4), trimMat);
            col.position.set(sx * (w * 0.5 - 0.08), FLOOR_HEIGHT * 0.5, sz * (d * 0.5 - 0.08));
            col.receiveShadow = true;
            fullWalls.add(col);
          }
        }

        if (f > 0) {
          const belt = new THREE.Mesh(new THREE.BoxGeometry(w + 0.24, 0.2, d + 0.24), trimMat);
          belt.position.y = 0.04;
          belt.receiveShadow = true;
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
        exteriorGroup.add(fullWalls);

        // Waist-high cutaway stub walls + low interior room divider (FloorView ON)
        const stubWalls = new THREE.Group();
        stubWalls.position.y = floorY;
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
        cutawayStubsGroup.add(stubWalls);
      }

      // Pitched gable or hipped roof with overhanging eaves, gutters, vents & chimney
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
          { gutterMat: this.gutterMat },
          b.id % 2 === 1,
          b.id
        );
        exteriorGroup.add(pitched);
      } else if (intact > 0) {
        const brokenSlab = new THREE.Mesh(makeWallBoxGeo(w + 0.12, 0.32, d + 0.12, 3.4), this.slabMat);
        brokenSlab.position.y = roofY + 0.16;
        brokenSlab.receiveShadow = true;
        exteriorGroup.add(brokenSlab);

        // Jagged charred broken brick parapet stubs around blast-damaged perimeter
        const stubs = 8;
        for (let i = 0; i < stubs; i++) {
          const edge = i % 4;
          const along = ((i * 37) % 100) / 100 - 0.5;
          const sw = 0.9 + (i % 3) * 0.55;
          const sh = 0.36 + ((i * 19) % 7) * 0.11;
          const stub = new THREE.Mesh(
            new THREE.BoxGeometry(edge < 2 ? sw : 0.42, sh, edge < 2 ? 0.42 : sw),
            i % 3 === 0 ? this.rubbleMat : this.brickRubbleMat
          );
          const px = edge < 2 ? along * (w - 1.4) : (edge === 2 ? -1 : 1) * (w * 0.5 - 0.22);
          const pz = edge < 2 ? (edge === 0 ? -1 : 1) * (d * 0.5 - 0.22) : along * (d - 1.4);
          stub.position.set(px, roofY + 0.3 + sh * 0.5, pz);
          stub.rotation.set(((i % 3) - 1) * 0.08, ((i % 5) - 2) * 0.07, ((i % 2) - 0.5) * 0.12);
          stub.castShadow = true;
          stub.receiveShadow = true;
          exteriorGroup.add(stub);
        }
        // Protruding charred timber beams over damaged roof edge
        for (let k = 0; k < 3; k++) {
          const beam = new THREE.Mesh(new THREE.BoxGeometry(2.4 + k * 0.4, 0.16, 0.18), this.capMat);
          beam.position.set((k - 1) * (w * 0.22), roofY + 0.38, (k % 2 === 0 ? 1 : -1) * (d * 0.34));
          beam.rotation.set(0.14 * (k - 1), 0.35 + k * 0.6, -0.22);
          beam.receiveShadow = true;
          exteriorGroup.add(beam);
        }
      }

      mergeStaticGroupByMaterial(exteriorGroup);
      mergeStaticGroupByMaterial(cutawayStubsGroup);
      mergeStaticGroupByMaterial(slabsGroup);
      group.add(slabsGroup);
      group.add(exteriorGroup);
      group.add(cutawayStubsGroup);
      rubbleGroup.visible = false;
    } else {
      // Gritty collapsed brick & concrete rubble mound
      exteriorGroup.visible = false;
      cutawayStubsGroup.visible = false;
      slabsGroup.visible = false;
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
      mergeStaticGroupByMaterial(rubbleGroup);
      group.add(rubbleGroup);
      rubbleGroup.visible = true;
    }

    const entry: BuildingEntry = {
      group,
      exteriorGroup,
      cutawayStubsGroup,
      slabsGroup,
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
