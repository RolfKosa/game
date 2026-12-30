import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingLandmarkKind, BuildingWindowSlot, WorldBuildingState } from '../sim/types';
import { BUILDING_FLOOR_HEIGHT, BUILDING_PARAPET_HEIGHT } from '../sim/world/buildings';
import type { QualityPreset } from './api';
import { disposeObject3D } from './dispose';
import {
  createBuildingWallTextures,
  createCobblestoneTextures,
  createConcretePadTextures,
  createContactShadowTexture,
  createRoofTexture,
  createWindowAtlasTexture,
  createWoodSandbagTextures,
  setTextureMaxAnisotropy,
} from './textures';

const FLOOR_HEIGHT = BUILDING_FLOOR_HEIGHT; // 3.0m synced with sim/world/buildings.ts
const WALL_THICKNESS = 0.36; // 36cm thick masonry walls -> true 30cm-deep recessed openings

/**
 * Merges static child meshes sharing the same material and shadow flags inside `root`
 * into single draw calls while preserving relative transforms, FloorView cutaway groups,
 * and `userData.noAO` flags.
 */
function mergeStaticGroupByMaterial(root: THREE.Group): void {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();

  interface Bucket {
    material: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    noAO: boolean;
    geos: THREE.BufferGeometry[];
  }
  const buckets = new Map<string, Bucket>();
  const origMeshes: THREE.Mesh[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (Array.isArray(obj.material)) return;
    origMeshes.push(obj);
    const noAO = Boolean(obj.userData?.noAO);
    const key = `${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${noAO ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: obj.material,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        noAO,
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
    if (r.bucket.noAO) {
      mesh.userData.noAO = true;
    }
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

interface LandmarkPalette {
  wallKind: 'plaster' | 'brick' | 'timber';
  upperKind?: 'plaster' | 'brick' | 'timber';
  wallHex: number;
  trimHex: number;
  roofHex: number;
  shutterHex: number | null;
  tileM: number;
}

function getLandmarkPalette(kind: BuildingLandmarkKind): LandmarkPalette {
  switch (kind) {
    case 'CHURCH':
      return { wallKind: 'plaster', wallHex: 0xd8d1c2, trimHex: 0x8d877c, roofHex: 0x4f5a64, shutterHex: null, tileM: 4.0 };
    case 'TOWNHALL':
      return { wallKind: 'plaster', wallHex: 0xd6c4a2, trimHex: 0x908776, roofHex: 0x5c646c, shutterHex: 0x475a45, tileM: 4.0 };
    case 'INN':
      return { wallKind: 'plaster', wallHex: 0xdcd3bf, trimHex: 0x5a4533, roofHex: 0x9c5a44, shutterHex: 0x4d6247, tileM: 4.0 };
    case 'BAKERY':
      return { wallKind: 'brick', upperKind: 'plaster', wallHex: 0xd4b9a6, trimHex: 0x7b7369, roofHex: 0x945745, shutterHex: 0x6b4738, tileM: 2.5 };
    case 'FARMHOUSE':
      return { wallKind: 'plaster', wallHex: 0xd5cdbe, trimHex: 0x7e7a70, roofHex: 0x965a47, shutterHex: 0x3f5841, tileM: 4.0 };
    case 'BARN':
      return { wallKind: 'brick', upperKind: 'timber', wallHex: 0xcab5a2, trimHex: 0x614c39, roofHex: 0x785244, shutterHex: null, tileM: 2.5 };
    case 'FORESTER':
      return { wallKind: 'plaster', upperKind: 'timber', wallHex: 0xc8c0ad, trimHex: 0x584635, roofHex: 0x545d64, shutterHex: 0x3e523a, tileM: 4.0 };
    case 'WATCHTOWER':
      return { wallKind: 'brick', wallHex: 0xb2a89d, trimHex: 0x736f67, roofHex: 0x555c62, shutterHex: null, tileM: 2.5 };
    case 'MILL':
      return { wallKind: 'brick', upperKind: 'timber', wallHex: 0xc8b09e, trimHex: 0x685745, roofHex: 0x865646, shutterHex: 0x5c4635, tileM: 2.5 };
    case 'GRANARY':
      return { wallKind: 'brick', wallHex: 0xcfa795, trimHex: 0x70675f, roofHex: 0x525860, shutterHex: null, tileM: 2.5 };
  }
}

/** BoxGeometry with world-space scaled UVs so brick, plaster, timber & cobble never stretch. */
function makeWallBoxGeo(w: number, h: number, d: number, tileMeters = 3.2): THREE.BoxGeometry {
  const safeW = Math.max(0.01, w);
  const safeH = Math.max(0.01, h);
  const safeD = Math.max(0.01, d);
  const geo = new THREE.BoxGeometry(safeW, safeH, safeD);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  // Face ordering in Three.js BoxGeometry: +X, -X, +Y, -Y, +Z, -Z (4 verts each)
  const scales: [number, number][] = [
    [safeD / tileMeters, safeH / tileMeters],
    [safeD / tileMeters, safeH / tileMeters],
    [safeW / tileMeters, safeD / tileMeters],
    [safeW / tileMeters, safeD / tileMeters],
    [safeW / tileMeters, safeH / tileMeters],
    [safeW / tileMeters, safeH / tileMeters],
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

/** Creates a PlaneGeometry with UVs remapped into one of the 4 quadrants of the 2x2 window atlas. */
function makeAtlasPaneGeo(w: number, h: number, variant: number): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(w, h);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const vIdx = ((variant % 4) + 4) % 4;
  // Variant 0: top-left (u 0..0.5, v 0.5..1); Variant 1: top-right (0.5..1, 0.5..1)
  // Variant 2: bot-left (0..0.5, 0..0.5); Variant 3: bot-right (0.5..1, 0..0.5)
  const u0 = (vIdx % 2) * 0.5 + 0.008;
  const u1 = u0 + 0.484;
  const v0 = vIdx < 2 ? 0.508 : 0.008;
  const v1 = v0 + 0.484;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    uv.setXY(i, u0 + u * (u1 - u0), v0 + v * (v1 - v0));
  }
  uv.needsUpdate = true;
  return geo;
}

interface WallOpening {
  /** Center position along the wall's local horizontal axis (-span/2 .. +span/2). */
  center: number;
  width: number;
  sillY: number;
  headY: number;
  kind: 'window' | 'door' | 'arch_window' | 'shop_window' | 'barn_door';
  variant: number;
  fortified: boolean;
}

interface FacadeMaterials {
  wallMat: THREE.MeshStandardMaterial;
  trimMat: THREE.MeshStandardMaterial;
  stoneMat: THREE.MeshStandardMaterial;
  sashMat: THREE.MeshStandardMaterial;
  windowAtlasMat: THREE.MeshStandardMaterial;
  doorMat: THREE.MeshStandardMaterial;
  metalMat: THREE.MeshStandardMaterial;
  interiorDarkMat: THREE.MeshStandardMaterial;
  sandbagMat: THREE.MeshStandardMaterial;
  shutterMat: THREE.MeshStandardMaterial | null;
  tileM: number;
  microShadows: boolean;
}

/**
 * Builds a TRUE 30cm-deep perforated masonry wall section with real architectural cutouts,
 * inner plaster reveals, chamfered sills, lintels, recessed 3D window frames, 4-variant interior
 * glass/curtains/broken-pane/shutter atlas, optional angled shutters, and fortified sandbags.
 */
function buildPerforatedFacade(
  parent: THREE.Group,
  span: number,
  height: number,
  wallT: number,
  openings: WallOpening[],
  mats: FacadeMaterials
): void {
  const halfSpan = span * 0.5;
  const sorted = [...openings]
    .filter((o) => o.center - o.width * 0.5 > -halfSpan + 0.35 && o.center + o.width * 0.5 < halfSpan - 0.35)
    .sort((a, b) => a.center - b.center);

  // De-overlap openings defensively so piers never collapse or Z-fight
  const clean: WallOpening[] = [];
  for (const op of sorted) {
    if (clean.length === 0) {
      clean.push(op);
      continue;
    }
    const prev = clean[clean.length - 1];
    if (op.center - op.width * 0.5 >= prev.center + prev.width * 0.5 + 0.24) {
      clean.push(op);
    }
  }

  const addWallSeg = (x0: number, x1: number, y0: number, y1: number) => {
    const sw = x1 - x0;
    const sh = y1 - y0;
    if (sw < 0.04 || sh < 0.04) return;
    const seg = new THREE.Mesh(makeWallBoxGeo(sw, sh, wallT, mats.tileM), mats.wallMat);
    seg.position.set((x0 + x1) * 0.5, (y0 + y1) * 0.5, 0);
    seg.castShadow = true;
    seg.receiveShadow = true;
    parent.add(seg);
  };

  let cursor = -halfSpan;
  for (const op of clean) {
    const ox0 = op.center - op.width * 0.5;
    const ox1 = op.center + op.width * 0.5;

    // Solid full-height masonry pier to the left of the opening
    addWallSeg(cursor, ox0, 0, height);
    // Lower masonry spandrel below sill (omitted for full-height doors)
    if (op.sillY > 0.06) {
      addWallSeg(ox0, ox1, 0, op.sillY);
    }
    // Upper masonry wall above lintel head
    if (op.headY < height - 0.04) {
      addWallSeg(ox0, ox1, op.headY, height);
    }

    // Build deep 3D recessed opening detail inside [ox0..ox1] x [sillY..headY]
    const opH = op.headY - op.sillY;
    const midY = (op.sillY + op.headY) * 0.5;
    const outZ = wallT * 0.5; // Outer face is +Z in facade-local space
    const recessDepth = wallT - 0.06; // ~30cm real architectural depth

    // Inner stone/plaster jamb & soffit reveals lining the cutout
    const revealT = 0.055;
    for (const side of [-1, 1]) {
      const jamb = new THREE.Mesh(new THREE.BoxGeometry(revealT, opH, recessDepth), mats.stoneMat);
      jamb.position.set(op.center + side * (op.width * 0.5 - revealT * 0.5), midY, 0.01);
      jamb.castShadow = mats.microShadows;
      jamb.receiveShadow = true;
      parent.add(jamb);
    }
    const soffit = new THREE.Mesh(new THREE.BoxGeometry(op.width, revealT, recessDepth), mats.stoneMat);
    soffit.position.set(op.center, op.headY - revealT * 0.5, 0.01);
    soffit.receiveShadow = true;
    parent.add(soffit);

    // Exterior protruding stone lintel / arched keystone crown
    const lintelH = op.kind === 'arch_window' ? 0.22 : 0.16;
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(op.width + 0.28, lintelH, 0.18), mats.stoneMat);
    lintel.position.set(op.center, op.headY + lintelH * 0.42, outZ + 0.03);
    lintel.castShadow = mats.microShadows;
    lintel.receiveShadow = true;
    parent.add(lintel);

    if (op.kind === 'arch_window') {
      const keystone = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.3, 0.22), mats.stoneMat);
      keystone.position.set(op.center, op.headY + 0.16, outZ + 0.05);
      keystone.castShadow = mats.microShadows;
      keystone.receiveShadow = true;
      parent.add(keystone);
    }

    if (op.kind === 'door' || op.kind === 'barn_door') {
      // Deeply recessed paneled timber door set 22cm inside masonry reveal
      const doorZ = outZ - 0.22;
      const doorMesh = new THREE.Mesh(
        makeWallBoxGeo(op.width - 0.1, opH - 0.06, 0.09, 1.8),
        mats.doorMat
      );
      doorMesh.position.set(op.center, midY, doorZ);
      doorMesh.castShadow = true;
      doorMesh.receiveShadow = true;
      parent.add(doorMesh);

      // Door trim cross-rails / iron hinge straps
      const frameTop = new THREE.Mesh(new THREE.BoxGeometry(op.width - 0.04, 0.09, 0.14), mats.sashMat);
      frameTop.position.set(op.center, op.headY - 0.05, doorZ + 0.03);
      parent.add(frameTop);

      if (op.kind === 'barn_door') {
        // Heavy cross-braced double barn doors + central seam + wrought-iron strap hinges
        const seam = new THREE.Mesh(new THREE.BoxGeometry(0.06, opH - 0.08, 0.12), mats.interiorDarkMat);
        seam.position.set(op.center, midY, doorZ + 0.03);
        parent.add(seam);
        for (const side of [-1, 1]) {
          const brace = new THREE.Mesh(new THREE.BoxGeometry(op.width * 0.44, 0.11, 0.12), mats.sashMat);
          brace.position.set(op.center + side * op.width * 0.23, midY, doorZ + 0.04);
          brace.rotation.z = side * 0.65;
          parent.add(brace);
        }
      } else {
        // Entry porch canopy + steel brackets + stone entrance steps
        const canopy = new THREE.Mesh(new THREE.BoxGeometry(op.width + 0.56, 0.1, 0.96), mats.metalMat);
        canopy.position.set(op.center, op.headY + 0.26, outZ + 0.44);
        canopy.rotation.x = 0.22;
        canopy.castShadow = mats.microShadows;
        canopy.receiveShadow = true;
        parent.add(canopy);

        for (const sx of [-1, 1]) {
          const brace = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.78), mats.metalMat);
          brace.position.set(op.center + sx * (op.width * 0.5 + 0.14), op.headY - 0.02, outZ + 0.34);
          brace.rotation.x = -0.62;
          parent.add(brace);
        }

        const stepUpper = new THREE.Mesh(new THREE.BoxGeometry(op.width + 0.36, 0.14, 0.52), mats.stoneMat);
        stepUpper.position.set(op.center, 0.07, outZ + 0.26);
        stepUpper.receiveShadow = true;
        parent.add(stepUpper);

        const stepLower = new THREE.Mesh(new THREE.BoxGeometry(op.width + 0.72, 0.08, 0.92), mats.stoneMat);
        stepLower.position.set(op.center, 0.04, outZ + 0.46);
        stepLower.receiveShadow = true;
        parent.add(stepLower);
      }
    } else {
      // Sloped protruding stone sill
      const sill = new THREE.Mesh(new THREE.BoxGeometry(op.width + 0.26, 0.13, 0.32), mats.stoneMat);
      sill.position.set(op.center, op.sillY - 0.04, outZ + 0.08);
      sill.rotation.x = 0.06;
      sill.castShadow = mats.microShadows;
      sill.receiveShadow = true;
      parent.add(sill);

      // Darkened interior room shadow box behind pane (gives solid interior occlusion from every angle)
      const backDepth = outZ - 0.28;
      const backPlane = new THREE.Mesh(new THREE.PlaneGeometry(op.width - 0.04, opH - 0.04), mats.interiorDarkMat);
      backPlane.position.set(op.center, midY, backDepth - 0.02);
      backPlane.rotation.y = Math.PI; // visible from inside during cutaway/peek
      parent.add(backPlane);

      // Recessed 4-variant interior window pane set 22cm INSIDE the thick wall
      const paneZ = outZ - 0.22;
      const pane = new THREE.Mesh(
        makeAtlasPaneGeo(op.width - 0.08, opH - 0.08, op.variant),
        mats.windowAtlasMat
      );
      pane.position.set(op.center, midY, paneZ);
      pane.receiveShadow = true;
      parent.add(pane);

      // Physical 3D wooden sash bars proud of glass (casts real crisp micro-shadows inside recess!)
      const vMullion = new THREE.Mesh(new THREE.BoxGeometry(0.065, opH - 0.08, 0.07), mats.sashMat);
      vMullion.position.set(op.center, midY, paneZ + 0.035);
      vMullion.castShadow = mats.microShadows;
      parent.add(vMullion);

      const hMullion = new THREE.Mesh(new THREE.BoxGeometry(op.width - 0.08, 0.065, 0.07), mats.sashMat);
      hMullion.position.set(op.center, op.sillY + opH * 0.58, paneZ + 0.035);
      hMullion.castShadow = mats.microShadows;
      parent.add(hMullion);

      // Exterior angled wooden shutters on rural/residential windows
      if (mats.shutterMat && !op.fortified && op.kind === 'window') {
        const shW = Math.min(0.46, op.width * 0.42);
        for (const side of [-1, 1]) {
          const shutter = new THREE.Mesh(new THREE.BoxGeometry(shW, opH - 0.04, 0.05), mats.shutterMat);
          shutter.position.set(op.center + side * (op.width * 0.5 + shW * 0.52), midY, outZ + 0.06);
          shutter.rotation.y = -side * 0.26;
          shutter.castShadow = mats.microShadows;
          shutter.receiveShadow = true;
          parent.add(shutter);
        }
      }

      // Fortified sandbag firing loophole tucked cleanly into the recessed sill
      if (op.fortified) {
        const lowerBag = new THREE.Mesh(new THREE.BoxGeometry(op.width + 0.16, 0.34, 0.42), mats.sandbagMat);
        lowerBag.position.set(op.center, op.sillY + 0.18, outZ + 0.12);
        lowerBag.castShadow = mats.microShadows;
        lowerBag.receiveShadow = true;
        parent.add(lowerBag);

        const upperBag = new THREE.Mesh(new THREE.BoxGeometry(op.width * 0.72, 0.26, 0.36), mats.sandbagMat);
        upperBag.position.set(op.center + 0.06, op.sillY + 0.46, outZ + 0.1);
        upperBag.rotation.z = 0.04;
        upperBag.castShadow = mats.microShadows;
        upperBag.receiveShadow = true;
        parent.add(upperBag);
      }
    }

    cursor = ox1;
  }

  // Final solid masonry pier to the right wall edge
  addWallSeg(cursor, halfSpan, 0, height);
}

/** Builds a 3D European pitched roof with exposed rafter tails, fascia, ceramic ridge caps, gutters, chimney, AND 3D dormer firing ports aligned directly over top-floor window slots! */
function buildPitchedDormerRoof(
  b: WorldBuildingState,
  roofY: number,
  roofMat: THREE.MeshStandardMaterial,
  wallMat: THREE.MeshStandardMaterial,
  trimMat: THREE.MeshStandardMaterial,
  chimneyMat: THREE.MeshStandardMaterial,
  capMat: THREE.MeshStandardMaterial,
  gutterMat: THREE.MeshStandardMaterial,
  sashMat: THREE.MeshStandardMaterial,
  windowAtlasMat: THREE.MeshStandardMaterial,
  sandbagMat: THREE.MeshStandardMaterial,
  microShadows: boolean
): THREE.Group {
  const rg = new THREE.Group();
  const w = b.width;
  const d = b.depth;
  const alongX = w >= d;
  const overhang = 0.54;
  const span = alongX ? d : w;
  const run = alongX ? w : d;
  const halfSpan = span * 0.5;
  const pitchH = Math.max(2.35, Math.min(3.35, span * 0.34));
  const slopeHyp = Math.hypot(halfSpan + overhang, pitchH);
  const slopeAng = Math.atan2(pitchH, halfSpan + overhang);
  const roofLen = run + overhang * 2;

  // Beveled stone eaves cornice molding + timber soffit & exposed rafter tails along both eaves
  const corniceMold = new THREE.Mesh(makeWallBoxGeo(w + 0.56, 0.22, d + 0.56, 4.0), trimMat);
  corniceMold.position.y = roofY - 0.08;
  corniceMold.castShadow = true;
  corniceMold.receiveShadow = true;
  rg.add(corniceMold);

  const eaves = new THREE.Mesh(new THREE.BoxGeometry(w + overhang * 1.92, 0.16, d + overhang * 1.92), trimMat);
  eaves.position.y = roofY + 0.07;
  eaves.castShadow = true;
  eaves.receiveShadow = true;
  rg.add(eaves);

  const rafterCount = Math.max(5, Math.floor(run / 1.15));
  for (let i = 0; i < rafterCount; i++) {
    const t = rafterCount === 1 ? 0 : (i / (rafterCount - 1) - 0.5) * (run - 0.4);
    for (const side of [-1, 1]) {
      const rafter = new THREE.Mesh(
        alongX ? new THREE.BoxGeometry(0.11, 0.14, overhang + 0.24) : new THREE.BoxGeometry(overhang + 0.24, 0.14, 0.11),
        sashMat
      );
      if (alongX) {
        rafter.position.set(t, roofY - 0.02, side * (halfSpan + overhang * 0.48));
      } else {
        rafter.position.set(side * (halfSpan + overhang * 0.48), roofY - 0.02, t);
      }
      rafter.castShadow = microShadows;
      rg.add(rafter);
    }
  }

  // Two crisp pitched roof slopes with proper world-scaled UVs
  const planeGeo = alongX
    ? makeWallBoxGeo(roofLen, 0.18, slopeHyp, 2.5)
    : makeWallBoxGeo(slopeHyp, 0.18, roofLen, 2.5);
  const yPivot = roofY + 0.14 + pitchH * 0.5;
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

  // Triangular gable end walls with attic firing windows + bargeboard trim
  const gShape = new THREE.Shape();
  gShape.moveTo(-halfSpan, 0);
  gShape.lineTo(halfSpan, 0);
  gShape.lineTo(0, pitchH);
  gShape.closePath();
  const gGeo = new THREE.ShapeGeometry(gShape);
  const guv = gGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < guv.count; i++) {
    guv.setXY(i, guv.getX(i) / 3.2, guv.getY(i) / 3.2);
  }
  for (const end of [-1, 1]) {
    const gMesh = new THREE.Mesh(gGeo, wallMat);
    if (alongX) {
      gMesh.position.set(end * (run * 0.5 - 0.03), roofY + 0.1, 0);
      gMesh.rotation.y = end > 0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      gMesh.position.set(0, roofY + 0.1, end * (run * 0.5 - 0.03));
      if (end < 0) gMesh.rotation.y = Math.PI;
    }
    gMesh.castShadow = true;
    gMesh.receiveShadow = true;
    rg.add(gMesh);

    // Recessed attic gable window
    const atticWin = new THREE.Group();
    if (alongX) {
      atticWin.position.set(end * (run * 0.5 + 0.02), roofY + 0.18 + pitchH * 0.42, 0);
      atticWin.rotation.y = end > 0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      atticWin.position.set(0, roofY + 0.18 + pitchH * 0.42, end * (run * 0.5 + 0.02));
      if (end < 0) atticWin.rotation.y = Math.PI;
    }
    const aFrame = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.15, 0.14), trimMat);
    atticWin.add(aFrame);
    const aPane = new THREE.Mesh(makeAtlasPaneGeo(0.92, 0.96, (b.id + (end > 0 ? 1 : 2)) % 4), windowAtlasMat);
    aPane.position.z = 0.075;
    atticWin.add(aPane);
    const aSill = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.1, 0.22), trimMat);
    aSill.position.set(0, -0.6, 0.08);
    atticWin.add(aSill);
    rg.add(atticWin);

    // Sloped fascia bargeboards framing each gable triangle
    for (const side of [-1, 1]) {
      const barge = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.22, slopeHyp + 0.12), sashMat);
      if (alongX) {
        barge.position.set(end * (run * 0.5 + overhang - 0.08), yPivot + 0.04, side * (halfSpan + overhang) * 0.5);
        barge.rotation.x = side * slopeAng;
      } else {
        barge.position.set(side * (halfSpan + overhang) * 0.5, yPivot + 0.04, end * (run * 0.5 + overhang - 0.08));
        barge.rotation.y = Math.PI / 2;
        barge.rotation.x = -side * slopeAng;
      }
      rg.add(barge);
    }
  }

  // Rounded half-cylinder ceramic ridge tiles along apex
  const ridgeCap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, roofLen + 0.14, 6), capMat);
  if (alongX) {
    ridgeCap.rotation.z = Math.PI / 2;
  } else {
    ridgeCap.rotation.x = Math.PI / 2;
  }
  ridgeCap.position.y = roofY + 0.16 + pitchH + 0.08;
  ridgeCap.castShadow = microShadows;
  ridgeCap.receiveShadow = true;
  rg.add(ridgeCap);

  // 3D Dormer Firing Ports (Dachgauben) aligned directly over top-floor roof slope window slots!
  const topFloorIdx = b.floors - 1;
  const topSlots = b.windows.filter((slot) => slot.floor === topFloorIdx);
  for (let i = 0; i < topSlots.length; i++) {
    const slot = topSlots[i];
    // Determine whether this slot sits on a sloped roof eave side (vs gable end)
    const onLongSlope = alongX ? Math.abs(slot.localZ) > halfSpan - 1.25 : Math.abs(slot.localX) > halfSpan - 1.25;
    if (!onLongSlope) continue;

    const side = alongX ? (slot.localZ >= 0 ? 1 : -1) : slot.localX >= 0 ? 1 : -1;
    const alongCoord = alongX ? slot.localX : slot.localZ;
    // Clamp so dormer clears gable ends cleanly
    if (Math.abs(alongCoord) > run * 0.5 - 1.15) continue;

    const dormer = new THREE.Group();
    const dOut = halfSpan - 0.35;
    if (alongX) {
      dormer.position.set(alongCoord, roofY + 0.25, side * dOut);
      dormer.rotation.y = side > 0 ? 0 : Math.PI;
    } else {
      dormer.position.set(side * dOut, roofY + 0.25, alongCoord);
      dormer.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    }

    // Dormer cheek box protruding cleanly out of pitched slope
    const dBody = new THREE.Mesh(makeWallBoxGeo(1.42, 1.38, 1.65, 2.8), wallMat);
    dBody.position.set(0, 0.72, -0.34);
    dBody.castShadow = true;
    dBody.receiveShadow = true;
    dormer.add(dBody);

    // Mini pitched gable roof capping the dormer
    for (const ds of [-1, 1]) {
      const dRoof = new THREE.Mesh(makeWallBoxGeo(0.98, 0.11, 1.98, 2.2), roofMat);
      dRoof.position.set(ds * 0.42, 1.56, -0.24);
      dRoof.rotation.z = -ds * 0.46;
      dRoof.castShadow = microShadows;
      dRoof.receiveShadow = true;
      dormer.add(dRoof);
    }

    // Recessed dormer firing window + sill + optional sandbags
    const dRecess = new THREE.Mesh(new THREE.BoxGeometry(1.02, 1.06, 0.12), capMat);
    dRecess.position.set(0, 0.78, 0.46);
    dormer.add(dRecess);

    const dPane = new THREE.Mesh(makeAtlasPaneGeo(0.88, 0.94, (b.id + i) % 4), windowAtlasMat);
    dPane.position.set(0, 0.78, 0.53);
    dormer.add(dPane);

    const dSill = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.11, 0.24), trimMat);
    dSill.position.set(0, 0.22, 0.54);
    dormer.add(dSill);

    if (b.fortified) {
      const dBag = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.28, 0.34), sandbagMat);
      dBag.position.set(0, 0.42, 0.58);
      dormer.add(dBag);
    }

    rg.add(dormer);
  }

  // Weathered zinc eaves gutters + corner downspouts
  const gutterLen = run + overhang * 1.9;
  for (const side of [-1, 1]) {
    const gutter = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, gutterLen, 6), gutterMat);
    if (alongX) {
      gutter.rotation.z = Math.PI / 2;
      gutter.position.set(0, roofY + 0.02, side * (halfSpan + overhang * 0.95));
    } else {
      gutter.rotation.x = Math.PI / 2;
      gutter.position.set(side * (halfSpan + overhang * 0.95), roofY + 0.02, 0);
    }
    gutter.receiveShadow = true;
    rg.add(gutter);
  }
  const pipeH = Math.max(0.5, roofY - 0.1);
  for (const end of [-1, 1]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, pipeH, 6), gutterMat);
    pipe.position.set(end * (w * 0.5 + 0.06), 0.1 + pipeH * 0.5, end * (d * 0.5 + 0.06));
    pipe.receiveShadow = true;
    rg.add(pipe);
  }

  // Brick chimney with zinc flashing collar & twin terracotta pots
  const chX = (b.id % 2 === 0 ? 1 : -1) * (w * 0.24);
  const chZ = (b.id % 3 === 0 ? -1 : 1) * (d * 0.18);
  const chH = pitchH + 1.15;
  const chimney = new THREE.Mesh(makeWallBoxGeo(0.76, chH, 0.76, 1.8), chimneyMat);
  chimney.position.set(chX, roofY + chH * 0.5 + 0.1, chZ);
  chimney.castShadow = true;
  chimney.receiveShadow = true;
  rg.add(chimney);

  const flashing = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.14, 0.94), gutterMat);
  flashing.position.set(chX, roofY + pitchH * 0.54, chZ);
  rg.add(flashing);

  const chCap = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.16, 0.96), capMat);
  chCap.position.set(chX, roofY + chH + 0.18, chZ);
  rg.add(chCap);

  for (const ox of [-0.19, 0.19]) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.36, 7), chimneyMat);
    pot.position.set(chX + ox, roofY + chH + 0.42, chZ);
    pot.castShadow = microShadows;
    rg.add(pot);
  }

  return rg;
}

/** Builds a walkable reinforced flat parapet roof for `flat_parapet` landmarks (Rathaus, Watchtower, Granary). */
function buildFlatParapetRoof(
  b: WorldBuildingState,
  roofY: number,
  wallMat: THREE.MeshStandardMaterial,
  stoneMat: THREE.MeshStandardMaterial,
  concreteDeckMat: THREE.MeshStandardMaterial,
  metalMat: THREE.MeshStandardMaterial,
  sandbagMat: THREE.MeshStandardMaterial,
  microShadows: boolean
): THREE.Group {
  const rg = new THREE.Group();
  const w = b.width;
  const d = b.depth;
  const paraH = BUILDING_PARAPET_HEIGHT; // 0.95m waist-high cover matching sim!
  const paraT = 0.34;

  // Reinforced concrete/tar walkable rooftop deck
  const deck = new THREE.Mesh(makeWallBoxGeo(w - 0.08, 0.24, d - 0.08, 3.2), concreteDeckMat);
  deck.position.y = roofY - 0.12;
  deck.receiveShadow = true;
  deck.castShadow = true;
  rg.add(deck);

  // Overhanging stone cornice molding beneath parapet
  const cornice = new THREE.Mesh(makeWallBoxGeo(w + 0.44, 0.22, d + 0.44, 3.0), stoneMat);
  cornice.position.y = roofY - 0.06;
  cornice.castShadow = true;
  cornice.receiveShadow = true;
  rg.add(cornice);

  // Perimeter parapet walls with crenelated embrasures on watchtower/fortified roofs
  for (const sz of [-1, 1]) {
    const pWall = new THREE.Mesh(makeWallBoxGeo(w + 0.06, paraH, paraT, 2.4), wallMat);
    pWall.position.set(0, roofY + paraH * 0.5, sz * (d * 0.5 - paraT * 0.5));
    pWall.castShadow = true;
    pWall.receiveShadow = true;
    rg.add(pWall);

    const coping = new THREE.Mesh(new THREE.BoxGeometry(w + 0.22, 0.12, paraT + 0.12), stoneMat);
    coping.position.set(0, roofY + paraH + 0.06, sz * (d * 0.5 - paraT * 0.5));
    coping.castShadow = microShadows;
    coping.receiveShadow = true;
    rg.add(coping);
  }
  for (const sx of [-1, 1]) {
    const pWall = new THREE.Mesh(makeWallBoxGeo(paraT, paraH, d - paraT * 2 + 0.06, 2.4), wallMat);
    pWall.position.set(sx * (w * 0.5 - paraT * 0.5), roofY + paraH * 0.5, 0);
    pWall.castShadow = true;
    pWall.receiveShadow = true;
    rg.add(pWall);

    const coping = new THREE.Mesh(new THREE.BoxGeometry(paraT + 0.12, 0.12, d - paraT * 2 + 0.14), stoneMat);
    coping.position.set(sx * (w * 0.5 - paraT * 0.5), roofY + paraH + 0.06, 0);
    coping.castShadow = microShadows;
    coping.receiveShadow = true;
    rg.add(coping);
  }

  // Corner merlon piers
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pier = new THREE.Mesh(makeWallBoxGeo(0.58, paraH + 0.28, 0.58, 2.0), stoneMat);
      pier.position.set(sx * (w * 0.5 - 0.22), roofY + (paraH + 0.28) * 0.5, sz * (d * 0.5 - 0.22));
      pier.castShadow = true;
      pier.receiveShadow = true;
      rg.add(pier);
    }
  }

  // Roof access hatch + steel bulkhead hood (offset cleanly away from perimeter firing slots)
  const hatch = new THREE.Mesh(makeWallBoxGeo(1.7, 0.92, 1.4, 2.4), metalMat);
  hatch.position.set(-w * 0.14, roofY + 0.46, -d * 0.12);
  hatch.castShadow = true;
  hatch.receiveShadow = true;
  rg.add(hatch);

  // Fortified rooftop sandbag emplacements at all 4 corners
  if (b.fortified) {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const bag = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.42, 0.48), sandbagMat);
        bag.position.set(sx * (w * 0.3), roofY + paraH + 0.2, sz * (d * 0.5 - 0.24));
        bag.castShadow = microShadows;
        bag.receiveShadow = true;
        rg.add(bag);
      }
    }
  }

  return rg;
}

export class BuildingMeshManager {
  public readonly group = new THREE.Group();
  private readonly entries = new Map<number, BuildingEntry>();
  private cutaway = false;
  private qualityPreset: QualityPreset = 'AAA';

  private readonly wallTex = createBuildingWallTextures();
  private readonly roofTex = createRoofTexture();
  private readonly cobbleTex = createCobblestoneTextures();
  private readonly concreteTex = createConcretePadTextures();
  private readonly woodSandTex = createWoodSandbagTextures();
  private readonly winAtlasTex = createWindowAtlasTexture();
  private readonly contactShadowTex = createContactShadowTexture();

  private readonly windowAtlasMat: THREE.MeshStandardMaterial;
  private readonly stoneMat: THREE.MeshStandardMaterial;
  private readonly doorMat: THREE.MeshStandardMaterial;
  private readonly sashMat: THREE.MeshStandardMaterial;
  private readonly slabMat: THREE.MeshStandardMaterial;
  private readonly concreteDeckMat: THREE.MeshStandardMaterial;
  private readonly floorInnerMat: THREE.MeshStandardMaterial;
  private readonly interiorWallMat: THREE.MeshStandardMaterial;
  private readonly interiorDarkMat: THREE.MeshStandardMaterial;
  private readonly furnitureMat: THREE.MeshStandardMaterial;
  private readonly sandbagMat: THREE.MeshStandardMaterial;
  private readonly rubbleMat: THREE.MeshStandardMaterial;
  private readonly brickRubbleMat: THREE.MeshStandardMaterial;
  private readonly chimneyMat: THREE.MeshStandardMaterial;
  private readonly capMat: THREE.MeshStandardMaterial;
  private readonly gutterMat: THREE.MeshStandardMaterial;
  private readonly copperSpireMat: THREE.MeshStandardMaterial;
  private readonly awningRedMat: THREE.MeshStandardMaterial;
  private readonly awningCreamMat: THREE.MeshStandardMaterial;
  private readonly clockFaceMat: THREE.MeshStandardMaterial;
  private readonly goldTrimMat: THREE.MeshStandardMaterial;
  private readonly cobbleMat: THREE.MeshStandardMaterial;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;

  private readonly sharedMats: Set<THREE.Material>;
  private readonly sharedAssets = new Set<unknown>();

  constructor() {
    this.group.name = 'world-buildings-root';

    this.windowAtlasMat = new THREE.MeshStandardMaterial({
      map: this.winAtlasTex.map,
      roughnessMap: this.winAtlasTex.roughnessMap,
      emissiveMap: this.winAtlasTex.emissiveMap,
      emissive: new THREE.Color(0xffb45c),
      emissiveIntensity: 0.55,
      roughness: 1.0,
      metalness: 0.16,
    });
    this.stoneMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      normalMap: this.wallTex.plasterNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      aoMap: this.wallTex.plasterAoMap,
      aoMapIntensity: 0.85,
      roughnessMap: this.wallTex.plasterRoughnessMap,
      metalnessMap: this.wallTex.plasterMetalnessMap,
      color: 0x9b958a,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.doorMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.timberMap,
      normalMap: this.wallTex.timberNormalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      aoMap: this.wallTex.timberAoMap,
      aoMapIntensity: 0.9,
      roughnessMap: this.wallTex.timberRoughnessMap,
      metalnessMap: this.wallTex.timberMetalnessMap,
      color: 0x9a7d60,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.sashMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x4b3d2f,
      roughness: 0.88,
    });
    this.slabMat = new THREE.MeshStandardMaterial({
      map: this.concreteTex.map,
      normalMap: this.concreteTex.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      aoMap: this.concreteTex.aoMap,
      aoMapIntensity: 0.85,
      roughnessMap: this.concreteTex.roughnessMap,
      metalnessMap: this.concreteTex.metalnessMap,
      color: 0x928d84,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.concreteDeckMat = new THREE.MeshStandardMaterial({
      map: this.concreteTex.map,
      normalMap: this.concreteTex.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      aoMap: this.concreteTex.aoMap,
      aoMapIntensity: 0.85,
      roughnessMap: this.concreteTex.roughnessMap,
      metalnessMap: this.concreteTex.metalnessMap,
      color: 0x86827a,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.floorInnerMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x7d6e58,
      roughness: 0.9,
    });
    this.interiorWallMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      normalMap: this.wallTex.plasterNormalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      aoMap: this.wallTex.plasterAoMap,
      aoMapIntensity: 0.75,
      roughnessMap: this.wallTex.plasterRoughnessMap,
      color: 0xbcb4a2,
      roughness: 1.0,
      metalness: 0.0,
    });
    this.interiorDarkMat = new THREE.MeshStandardMaterial({
      color: 0x16181a,
      roughness: 0.96,
    });
    this.furnitureMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.woodMap,
      color: 0x6f553c,
      roughness: 0.86,
    });
    this.sandbagMat = new THREE.MeshStandardMaterial({
      map: this.woodSandTex.sandbagMap,
      bumpMap: this.woodSandTex.sandbagMap,
      bumpScale: 0.18,
      color: 0xc8baa0,
      roughness: 0.96,
    });
    this.rubbleMat = new THREE.MeshStandardMaterial({
      map: this.concreteTex.map,
      normalMap: this.concreteTex.normalMap,
      normalScale: new THREE.Vector2(1.25, 1.25),
      aoMap: this.concreteTex.aoMap,
      aoMapIntensity: 0.9,
      roughnessMap: this.concreteTex.roughnessMap,
      color: 0x787166,
      roughness: 1.0,
      metalness: 0.02,
    });
    this.brickRubbleMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.brickMap,
      normalMap: this.wallTex.brickNormalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      aoMap: this.wallTex.brickAoMap,
      aoMapIntensity: 0.9,
      roughnessMap: this.wallTex.brickRoughnessMap,
      metalnessMap: this.wallTex.brickMetalnessMap,
      color: 0xb89080,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.chimneyMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.brickMap,
      normalMap: this.wallTex.brickNormalMap,
      normalScale: new THREE.Vector2(1.3, 1.3),
      aoMap: this.wallTex.brickAoMap,
      aoMapIntensity: 0.85,
      roughnessMap: this.wallTex.brickRoughnessMap,
      metalnessMap: this.wallTex.brickMetalnessMap,
      color: 0xc29382,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.capMat = new THREE.MeshStandardMaterial({
      color: 0x35312e,
      roughness: 0.84,
      metalness: 0.08,
    });
    this.gutterMat = new THREE.MeshStandardMaterial({
      color: 0x4b5259,
      roughness: 0.48,
      metalness: 0.56,
    });
    this.copperSpireMat = new THREE.MeshStandardMaterial({
      color: 0x46635b,
      roughness: 0.44,
      metalness: 0.52,
    });
    this.awningRedMat = new THREE.MeshStandardMaterial({
      color: 0x7e342d,
      roughness: 0.9,
    });
    this.awningCreamMat = new THREE.MeshStandardMaterial({
      color: 0xd0c6b0,
      roughness: 0.9,
    });
    this.clockFaceMat = new THREE.MeshStandardMaterial({
      color: 0x1d2228,
      roughness: 0.4,
      metalness: 0.3,
    });
    this.goldTrimMat = new THREE.MeshStandardMaterial({
      color: 0xc9a84c,
      roughness: 0.36,
      metalness: 0.72,
    });
    this.cobbleMat = new THREE.MeshStandardMaterial({
      map: this.cobbleTex.map,
      normalMap: this.cobbleTex.normalMap,
      normalScale: new THREE.Vector2(1.35, 1.35),
      aoMap: this.cobbleTex.aoMap,
      aoMapIntensity: 0.9,
      roughnessMap: this.cobbleTex.roughnessMap,
      metalnessMap: this.cobbleTex.metalnessMap,
      color: 0xc2bcb0,
      roughness: 1.0,
      metalness: 1.0,
    });
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.sharedMats = new Set([
      this.windowAtlasMat,
      this.stoneMat,
      this.doorMat,
      this.sashMat,
      this.slabMat,
      this.concreteDeckMat,
      this.floorInnerMat,
      this.interiorWallMat,
      this.interiorDarkMat,
      this.furnitureMat,
      this.sandbagMat,
      this.rubbleMat,
      this.brickRubbleMat,
      this.chimneyMat,
      this.capMat,
      this.gutterMat,
      this.copperSpireMat,
      this.awningRedMat,
      this.awningCreamMat,
      this.clockFaceMat,
      this.goldTrimMat,
      this.cobbleMat,
      this.contactShadowMat,
    ]);
    for (const m of this.sharedMats) {
      this.sharedAssets.add(m);
    }
  }

  public setEnvMap(tex: THREE.Texture | null): void {
    for (const m of [this.windowAtlasMat, this.gutterMat, this.copperSpireMat, this.goldTrimMat]) {
      m.envMap = tex;
      m.envMapIntensity = 0.9;
      m.needsUpdate = true;
    }
  }

  public setQualityPreset(preset: QualityPreset): void {
    if (this.qualityPreset === preset) return;
    this.qualityPreset = preset;
    // Mark signatures dirty so micro shadow casting adjusts cleanly on next update
    for (const entry of this.entries.values()) {
      entry.signature = '';
    }
  }

  public setMaxAnisotropy(n: number): void {
    setTextureMaxAnisotropy(n);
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

  private makeWallMaterial(kind: 'plaster' | 'brick' | 'timber', tintHex: number): THREE.MeshStandardMaterial {
    if (kind === 'brick') {
      return new THREE.MeshStandardMaterial({
        map: this.wallTex.brickMap,
        normalMap: this.wallTex.brickNormalMap,
        normalScale: new THREE.Vector2(1.35, 1.35),
        aoMap: this.wallTex.brickAoMap,
        aoMapIntensity: 0.9,
        roughnessMap: this.wallTex.brickRoughnessMap,
        metalnessMap: this.wallTex.brickMetalnessMap,
        color: tintHex,
        roughness: 1.0,
        metalness: 1.0,
      });
    }
    if (kind === 'timber') {
      return new THREE.MeshStandardMaterial({
        map: this.wallTex.timberMap,
        normalMap: this.wallTex.timberNormalMap,
        normalScale: new THREE.Vector2(1.2, 1.2),
        aoMap: this.wallTex.timberAoMap,
        aoMapIntensity: 0.9,
        roughnessMap: this.wallTex.timberRoughnessMap,
        metalnessMap: this.wallTex.timberMetalnessMap,
        color: tintHex,
        roughness: 1.0,
        metalness: 1.0,
      });
    }
    return new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      normalMap: this.wallTex.plasterNormalMap,
      normalScale: new THREE.Vector2(1.05, 1.05),
      aoMap: this.wallTex.plasterAoMap,
      aoMapIntensity: 0.85,
      roughnessMap: this.wallTex.plasterRoughnessMap,
      metalnessMap: this.wallTex.plasterMetalnessMap,
      color: tintHex,
      roughness: 1.0,
      metalness: 1.0,
    });
  }

  private buildLandmarkFeatures(
    b: WorldBuildingState,
    exteriorGroup: THREE.Group,
    roofY: number,
    wallMat: THREE.MeshStandardMaterial,
    trimMat: THREE.MeshStandardMaterial,
    roofMat: THREE.MeshStandardMaterial,
    microShadows: boolean
  ): void {
    const w = b.width;
    const d = b.depth;
    const kind = b.landmarkKind ?? 'FARMHOUSE';

    if (kind === 'CHURCH') {
      // Stone buttresses along nave sides
      for (const sx of [-1, 1]) {
        for (const bz of [-d * 0.34, 0, d * 0.34]) {
          const buttress = new THREE.Mesh(makeWallBoxGeo(0.55, roofY * 0.86, 0.65, 2.2), this.stoneMat);
          buttress.position.set(sx * (w * 0.5 + 0.24), roofY * 0.43, bz);
          buttress.castShadow = true;
          buttress.receiveShadow = true;
          exteriorGroup.add(buttress);
        }
      }
      // Iconic square stone bell tower (Kirchturm) rising at -Z sanctuary end + slate spire + cross
      const tW = 3.9;
      const tH = roofY + 5.2;
      const tZ = -(d * 0.5 - tW * 0.46);
      const tower = new THREE.Mesh(makeWallBoxGeo(tW, tH, tW, 2.8), wallMat);
      tower.position.set(0, tH * 0.5, tZ);
      tower.castShadow = true;
      tower.receiveShadow = true;
      exteriorGroup.add(tower);

      const belfryBelt = new THREE.Mesh(new THREE.BoxGeometry(tW + 0.36, 0.24, tW + 0.36), this.stoneMat);
      belfryBelt.position.set(0, roofY + 1.8, tZ);
      exteriorGroup.add(belfryBelt);

      // Louvered belfry arches & tower clock faces on all 4 sides
      for (let sideIdx = 0; sideIdx < 4; sideIdx++) {
        const ang = (sideIdx * Math.PI) / 2;
        const faceGroup = new THREE.Group();
        faceGroup.position.set(0, 0, tZ);
        faceGroup.rotation.y = ang;

        const louver = new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.8, 0.14), this.interiorDarkMat);
        louver.position.set(0, tH - 1.35, tW * 0.5 + 0.02);
        faceGroup.add(louver);

        const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.66, 0.08, 16), this.clockFaceMat);
        clock.rotation.x = Math.PI / 2;
        clock.position.set(0, tH - 3.05, tW * 0.5 + 0.04);
        faceGroup.add(clock);

        const clockRim = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.05, 6, 16), this.goldTrimMat);
        clockRim.position.set(0, tH - 3.05, tW * 0.5 + 0.08);
        faceGroup.add(clockRim);

        const handH = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.38, 0.04), this.goldTrimMat);
        handH.position.set(0.06, tH - 2.94, tW * 0.5 + 0.1);
        handH.rotation.z = -0.35;
        faceGroup.add(handH);

        exteriorGroup.add(faceGroup);
      }

      // Copper-verdigris tall octagonal steeple spire + golden cross finial
      const spireH = 5.4;
      const spire = new THREE.Mesh(new THREE.ConeGeometry(tW * 0.66, spireH, 4), this.copperSpireMat);
      spire.rotation.y = Math.PI / 4;
      spire.position.set(0, tH + spireH * 0.5, tZ);
      spire.castShadow = true;
      spire.receiveShadow = true;
      exteriorGroup.add(spire);

      const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.15, 0.09), this.goldTrimMat);
      crossV.position.set(0, tH + spireH + 0.52, tZ);
      exteriorGroup.add(crossV);
      const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.09, 0.09), this.goldTrimMat);
      crossH.position.set(0, tH + spireH + 0.72, tZ);
      exteriorGroup.add(crossH);
    } else if (kind === 'TOWNHALL') {
      // Civic stepped pediment + clock + second-floor ceremonial balcony + central bell cupola
      const ped = new THREE.Mesh(makeWallBoxGeo(4.8, 1.65, 0.42, 2.4), this.stoneMat);
      ped.position.set(0, roofY + BUILDING_PARAPET_HEIGHT + 0.75, d * 0.5 - 0.16);
      ped.castShadow = true;
      exteriorGroup.add(ped);

      const pedCap = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.55, 0.48), this.stoneMat);
      pedCap.position.set(0, roofY + BUILDING_PARAPET_HEIGHT + 1.82, d * 0.5 - 0.16);
      exteriorGroup.add(pedCap);

      const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.58, 0.08, 16), this.clockFaceMat);
      clock.rotation.x = Math.PI / 2;
      clock.position.set(0, roofY + BUILDING_PARAPET_HEIGHT + 0.88, d * 0.5 + 0.08);
      exteriorGroup.add(clock);

      const clockRim = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.045, 6, 16), this.goldTrimMat);
      clockRim.position.set(0, roofY + BUILDING_PARAPET_HEIGHT + 0.88, d * 0.5 + 0.12);
      exteriorGroup.add(clockRim);

      // Ceremonial stone balcony on floor 1 front facade
      const bal = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.18, 1.15), this.stoneMat);
      bal.position.set(0, FLOOR_HEIGHT + 0.08, d * 0.5 + 0.56);
      bal.castShadow = microShadows;
      bal.receiveShadow = true;
      exteriorGroup.add(bal);
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.07, 0.07), this.gutterMat);
      railTop.position.set(0, FLOOR_HEIGHT + 1.0, d * 0.5 + 1.08);
      exteriorGroup.add(railTop);
      for (let k = -6; k <= 6; k++) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.84, 0.04), this.gutterMat);
        post.position.set(k * 0.28, FLOOR_HEIGHT + 0.56, d * 0.5 + 1.08);
        exteriorGroup.add(post);
      }

      // Central copper-domed roof bell cupola (set center so rooftop perimeter slots stay unobstructed)
      const cupBase = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.18, 1.7, 8), this.stoneMat);
      cupBase.position.set(0, roofY + 0.85, 0);
      cupBase.castShadow = true;
      exteriorGroup.add(cupBase);
      const cupDome = new THREE.Mesh(new THREE.SphereGeometry(1.06, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), this.copperSpireMat);
      cupDome.position.set(0, roofY + 1.65, 0);
      cupDome.castShadow = true;
      exteriorGroup.add(cupDome);
      const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 2.4, 6), this.gutterMat);
      flagPole.position.set(0, roofY + 3.4, 0);
      exteriorGroup.add(flagPole);
    } else if (kind === 'INN') {
      // Half-timbered Fachwerk beam grid across front/side walls + timber veranda + hanging wrought-iron sign
      for (const sz of [-1, 1]) {
        const hBeam = new THREE.Mesh(new THREE.BoxGeometry(w + 0.14, 0.18, 0.12), this.sashMat);
        hBeam.position.set(0, FLOOR_HEIGHT - 0.08, sz * (d * 0.5 + 0.03));
        exteriorGroup.add(hBeam);
        for (const vx of [-w * 0.48, -w * 0.18, w * 0.18, w * 0.48]) {
          const vBeam = new THREE.Mesh(new THREE.BoxGeometry(0.16, FLOOR_HEIGHT, 0.11), this.sashMat);
          vBeam.position.set(vx, FLOOR_HEIGHT * 0.5, sz * (d * 0.5 + 0.03));
          exteriorGroup.add(vBeam);
        }
        // Diagonal Fachwerk struts at corners
        for (const side of [-1, 1]) {
          const diag = new THREE.Mesh(new THREE.BoxGeometry(0.13, 1.85, 0.1), this.sashMat);
          diag.position.set(side * (w * 0.34), FLOOR_HEIGHT * 0.56, sz * (d * 0.5 + 0.03));
          diag.rotation.z = side * 0.52;
          exteriorGroup.add(diag);
        }
      }
      // Covered timber tavern veranda along +Z facade
      const verandaRoof = new THREE.Mesh(makeWallBoxGeo(w * 0.68, 0.12, 1.85, 2.2), roofMat);
      verandaRoof.position.set(0, 2.68, d * 0.5 + 0.92);
      verandaRoof.rotation.x = 0.24;
      verandaRoof.castShadow = true;
      exteriorGroup.add(verandaRoof);
      for (const px of [-w * 0.32, -w * 0.11, w * 0.11, w * 0.32]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.55, 0.16), this.sashMat);
        post.position.set(px, 1.28, d * 0.5 + 1.65);
        post.castShadow = microShadows;
        exteriorGroup.add(post);
      }
      // Hanging iron tavern sign bracket
      const signArm = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1.1), this.gutterMat);
      signArm.position.set(w * 0.36, 2.85, d * 0.5 + 0.56);
      exteriorGroup.add(signArm);
      const signBoard = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.56, 0.72), this.goldTrimMat);
      signBoard.position.set(w * 0.36, 2.48, d * 0.5 + 0.85);
      exteriorGroup.add(signBoard);
    } else if (kind === 'BAKERY') {
      // Striped European shopfront awning over ground-floor display window
      const stripes = 7;
      const awW = 4.2;
      const stripeW = awW / stripes;
      for (let s = 0; s < stripes; s++) {
        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(stripeW, 0.08, 1.45),
          s % 2 === 0 ? this.awningRedMat : this.awningCreamMat
        );
        strip.position.set(-awW * 0.5 + (s + 0.5) * stripeW, 2.56, d * 0.5 + 0.68);
        strip.rotation.x = 0.34;
        strip.castShadow = microShadows;
        exteriorGroup.add(strip);
      }
      // Side brick bake-oven flue stack
      const oven = new THREE.Mesh(makeWallBoxGeo(1.4, 2.1, 1.6, 1.8), this.chimneyMat);
      oven.position.set(-(w * 0.5 + 0.65), 1.05, -d * 0.15);
      oven.castShadow = true;
      oven.receiveShadow = true;
      exteriorGroup.add(oven);
    } else if (kind === 'BARN') {
      // Protruding hayloft hoist beam + rope pulley on gable + lean-to timber shed roof
      const hoist = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 2.1), this.sashMat);
      hoist.position.set(0, roofY + 2.15, d * 0.5 + 0.75);
      hoist.castShadow = microShadows;
      exteriorGroup.add(hoist);

      const leanRoof = new THREE.Mesh(makeWallBoxGeo(1.8, 0.12, d * 0.65, 2.2), roofMat);
      leanRoof.position.set(w * 0.5 + 0.85, 2.35, 0);
      leanRoof.rotation.z = -0.32;
      leanRoof.castShadow = true;
      exteriorGroup.add(leanRoof);
      for (const lz of [-d * 0.28, 0, d * 0.28]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.15, 2.15, 0.15), this.sashMat);
        post.position.set(w * 0.5 + 1.58, 1.08, lz);
        exteriorGroup.add(post);
      }
    } else if (kind === 'WATCHTOWER') {
      // Heavy battered stone lower plinth + corner machicolation brackets + tall steel comms mast
      const batter = new THREE.Mesh(makeWallBoxGeo(w + 0.85, 1.45, d + 0.85, 2.4), this.stoneMat);
      batter.position.y = 0.72;
      batter.castShadow = true;
      batter.receiveShadow = true;
      exteriorGroup.add(batter);

      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 4.4, 6), this.gutterMat);
      mast.position.set(w * 0.22, roofY + 2.2, -d * 0.22);
      mast.castShadow = microShadows;
      exteriorGroup.add(mast);
    } else if (kind === 'MILL') {
      // Iconic spoked wooden waterwheel + timber mill race box on -X flank
      const wheelGroup = new THREE.Group();
      wheelGroup.position.set(-(w * 0.5 + 0.42), 1.85, 0);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(1.65, 0.14, 6, 16), this.sashMat);
      rim.rotation.y = Math.PI / 2;
      rim.castShadow = true;
      wheelGroup.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.78, 8), this.gutterMat);
      hub.rotation.z = Math.PI / 2;
      wheelGroup.add(hub);
      for (let sp = 0; sp < 8; sp++) {
        const ang = (sp / 8) * Math.PI * 2;
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.12, 3.2, 0.12), this.sashMat);
        spoke.rotation.x = ang;
        wheelGroup.add(spoke);
        const paddle = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.1, 0.34), this.doorMat);
        paddle.position.set(0, Math.cos(ang) * 1.68, Math.sin(ang) * 1.68);
        paddle.rotation.x = ang;
        wheelGroup.add(paddle);
      }
      exteriorGroup.add(wheelGroup);
    } else if (kind === 'GRANARY') {
      // Brick pilasters, iron tie-rod anchor plates, upper steel sack-hoist beam + roof vent cowls
      for (const sx of [-1, 1]) {
        for (const pz of [-d * 0.35, 0, d * 0.35]) {
          const pil = new THREE.Mesh(makeWallBoxGeo(0.26, roofY, 0.48, 2.0), trimMat);
          pil.position.set(sx * (w * 0.5 + 0.08), roofY * 0.5, pz);
          pil.receiveShadow = true;
          exteriorGroup.add(pil);
        }
      }
      const hoist = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.24, 2.0), this.gutterMat);
      hoist.position.set(0, roofY + 0.55, d * 0.5 + 0.65);
      exteriorGroup.add(hoist);
      for (const ox of [-w * 0.24, w * 0.24]) {
        const cowl = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 0.85, 8), this.gutterMat);
        cowl.position.set(ox, roofY + 0.42, -d * 0.15);
        cowl.castShadow = microShadows;
        exteriorGroup.add(cowl);
      }
    } else {
      // FARMHOUSE & FORESTER: stacked firewood logs under side eave
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 5 - row; col++) {
          const log = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.78, 6), this.doorMat);
          log.rotation.z = Math.PI / 2;
          log.position.set(w * 0.5 + 0.42, 0.18 + row * 0.18, -0.7 + (col + row * 0.5) * 0.24);
          exteriorGroup.add(log);
        }
      }
    }
  }

  private buildFloorInterior(
    cutawayStubsGroup: THREE.Group,
    w: number,
    d: number,
    floorY: number,
    floorIdx: number,
    fortified: boolean
  ): void {
    const stubWalls = new THREE.Group();
    stubWalls.position.y = floorY;
    const stubH = 0.82;
    const stubT = 0.28;

    // Waist-high perimeter masonry cutaway walls
    for (const sz of [-1, 1]) {
      const st = new THREE.Mesh(makeWallBoxGeo(w, stubH, stubT, 3.0), this.interiorWallMat);
      st.position.set(0, stubH * 0.5 + 0.12, sz * (d * 0.5 - stubT * 0.5));
      st.receiveShadow = true;
      stubWalls.add(st);
    }
    for (const sx of [-1, 1]) {
      const st = new THREE.Mesh(makeWallBoxGeo(stubT, stubH, d - stubT * 2, 3.0), this.interiorWallMat);
      st.position.set(sx * (w * 0.5 - stubT * 0.5), stubH * 0.5 + 0.12, 0);
      st.receiveShadow = true;
      stubWalls.add(st);
    }

    // Interior room partition walls with open central doorway
    const partW = w * 0.34;
    for (const sx of [-1, 1]) {
      const pSeg = new THREE.Mesh(makeWallBoxGeo(partW, 0.72, 0.18, 2.4), this.interiorWallMat);
      pSeg.position.set(sx * (w * 0.5 - stubT - partW * 0.5), 0.48, 0.25);
      pSeg.receiveShadow = true;
      stubWalls.add(pSeg);
    }
    const crossPart = new THREE.Mesh(makeWallBoxGeo(0.18, 0.72, d * 0.36, 2.4), this.interiorWallMat);
    crossPart.position.set(0.15, 0.48, -d * 0.24);
    stubWalls.add(crossPart);

    // Timber stairwell flight connecting floors
    const stairX = -w * 0.26;
    const stairZ = -d * 0.22;
    const stepCount = 6;
    for (let s = 0; s < stepCount; s++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.16, 0.32), this.furnitureMat);
      step.position.set(stairX, 0.22 + s * 0.16, stairZ + s * 0.28);
      stubWalls.add(step);
    }

    // Simple tactical interior furniture (wooden table, benches, supply crates)
    const tableTop = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.08, 0.92), this.furnitureMat);
    tableTop.position.set(w * 0.22, 0.74, d * 0.18);
    stubWalls.add(tableTop);
    for (const lx of [-0.68, 0.68]) {
      for (const lz of [-0.34, 0.34]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.68, 0.08), this.furnitureMat);
        leg.position.set(w * 0.22 + lx, 0.38, d * 0.18 + lz);
        stubWalls.add(leg);
      }
    }

    // Corner storage crate / cabinet
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.62, 0.62), this.furnitureMat);
    crate.position.set(-w * 0.32, 0.42, d * 0.28);
    crate.rotation.y = 0.22 + floorIdx * 0.3;
    stubWalls.add(crate);

    if (fortified) {
      for (const sz of [-1, 1]) {
        const bag = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.4, 0.45), this.sandbagMat);
        bag.position.set(0, 0.32, sz * (d * 0.5 - 0.52));
        stubWalls.add(bag);
      }
    }

    cutawayStubsGroup.add(stubWalls);
  }

  private createEntry(b: WorldBuildingState): BuildingEntry {
    const group = new THREE.Group();
    const kind: BuildingLandmarkKind = b.landmarkKind ?? 'FARMHOUSE';
    const roofType = b.roofType ?? 'pitched_dormer';
    const pal = getLandmarkPalette(kind);
    const microShadows = this.qualityPreset === 'AAA';

    const groundWallMat = this.makeWallMaterial(pal.wallKind, pal.wallHex);
    const upperWallMat = pal.upperKind ? this.makeWallMaterial(pal.upperKind, pal.wallHex) : groundWallMat;
    const trimMat = new THREE.MeshStandardMaterial({
      map: this.wallTex.plasterMap,
      normalMap: this.wallTex.plasterNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      aoMap: this.wallTex.plasterAoMap,
      aoMapIntensity: 0.85,
      roughnessMap: this.wallTex.plasterRoughnessMap,
      color: pal.trimHex,
      roughness: 1.0,
      metalness: 0.0,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      map: this.roofTex.map,
      normalMap: this.roofTex.normalMap,
      normalScale: new THREE.Vector2(1.45, 1.45),
      aoMap: this.roofTex.aoMap,
      aoMapIntensity: 0.9,
      roughnessMap: this.roofTex.roughnessMap,
      metalnessMap: this.roofTex.metalnessMap,
      color: pal.roofHex,
      roughness: 1.0,
      metalness: 1.0,
      side: THREE.DoubleSide,
    });
    const shutterMat = pal.shutterHex
      ? new THREE.MeshStandardMaterial({
          map: this.woodSandTex.woodMap,
          color: pal.shutterHex,
          roughness: 0.86,
        })
      : null;

    // Muted matte tactical pennant colors (replaces neon MeshBasicMaterial Tron bands!)
    const facColor = b.fortifyFaction === 'WEST' ? 0x355f8c : b.fortifyFaction === 'EAST' ? 0x8d3b32 : 0x0;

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

    // Soft feathered ground contact AO skirt (tagged noAO = true so GTAO never creates dark squares)
    const aoGeo = new THREE.PlaneGeometry(w + 4.4, d + 4.4);
    aoGeo.rotateX(-Math.PI / 2);
    const aoMesh = new THREE.Mesh(aoGeo, this.contactShadowMat);
    aoMesh.position.y = 0.025;
    aoMesh.castShadow = false;
    aoMesh.receiveShadow = false;
    aoMesh.userData.noAO = true;
    group.add(aoMesh);

    // Cobblestone sidewalk apron + granite curb framing every village building footprint (2.4m real scale)
    const walkW = w + 3.0;
    const walkD = d + 3.0;
    const sidewalk = new THREE.Mesh(makeWallBoxGeo(walkW, 0.14, walkD, 2.4), this.cobbleMat);
    sidewalk.position.y = 0.01;
    sidewalk.receiveShadow = true;
    sidewalk.castShadow = false;
    group.add(sidewalk);

    // Chamfered granite curb strips edging the sidewalk
    for (const sz of [-1, 1]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(walkW + 0.18, 0.18, 0.18), this.stoneMat);
      curb.position.set(0, 0.03, sz * (walkD * 0.5 + 0.05));
      curb.receiveShadow = true;
      group.add(curb);
    }
    for (const sx of [-1, 1]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, walkD + 0.18), this.stoneMat);
      curb.position.set(sx * (walkW * 0.5 + 0.05), 0.03, 0);
      curb.receiveShadow = true;
      group.add(curb);
    }

    // Ground stone foundation plinth + projecting chamfered water-table cap
    const plinth = new THREE.Mesh(makeWallBoxGeo(w + 0.44, 0.36, d + 0.44, 3.2), this.stoneMat);
    plinth.position.y = 0.18;
    plinth.receiveShadow = true;
    plinth.castShadow = true;
    group.add(plinth);

    const plinthCap = new THREE.Mesh(makeWallBoxGeo(w + 0.54, 0.1, d + 0.54, 3.2), this.stoneMat);
    plinthCap.position.y = 0.39;
    plinthCap.receiveShadow = true;
    plinthCap.castShadow = microShadows;
    group.add(plinthCap);

    if (!b.collapsed) {
      // Enclosed full stories = 0 .. (b.floors - 2). Top floor (b.floors - 1) is attic dormer or flat parapet!
      const maxEnclosedFloors = Math.max(1, b.floors - 1);
      const enclosedCount = Math.min(intact, maxEnclosedFloors);

      // Group sim windows by floor & facade side so rendered openings align 1:1 with garrison slots!
      const slotsByFloorFace = (floorIdx: number, axis: 'Z' | 'X', sign: 1 | -1): BuildingWindowSlot[] =>
        b.windows.filter((slot) => {
          if (slot.floor !== floorIdx) return false;
          if (axis === 'Z') {
            return Math.abs(slot.localZ) >= d * 0.5 - 1.1 && (sign > 0 ? slot.localZ > 0 : slot.localZ < 0);
          }
          return Math.abs(slot.localX) >= w * 0.5 - 1.1 && (sign > 0 ? slot.localX > 0 : slot.localX < 0);
        });

      for (let f = 0; f < enclosedCount; f++) {
        const floorY = f * FLOOR_HEIGHT;
        const floorWallMat = f === 0 ? groundWallMat : upperWallMat;
        const tileM = f > 0 && pal.upperKind === 'timber' ? 2.1 : pal.tileM;

        // Interior timber floorboard slab + ceiling joists (visible in both normal & FloorView cutaway)
        const slab = new THREE.Mesh(makeWallBoxGeo(w - 0.14, 0.18, d - 0.14, 2.6), this.floorInnerMat);
        slab.position.y = floorY + 0.09;
        slab.receiveShadow = true;
        slabsGroup.add(slab);

        const fullWalls = new THREE.Group();
        fullWalls.position.y = floorY;

        const facadeMats: FacadeMaterials = {
          wallMat: floorWallMat,
          trimMat,
          stoneMat: this.stoneMat,
          sashMat: this.sashMat,
          windowAtlasMat: this.windowAtlasMat,
          doorMat: this.doorMat,
          metalMat: this.gutterMat,
          interiorDarkMat: this.interiorDarkMat,
          sandbagMat: this.sandbagMat,
          shutterMat,
          tileM,
          microShadows,
        };

        // Front (+Z) & Back (-Z) perforated masonry facades
        for (const sz of [-1, 1] as const) {
          const slots = slotsByFloorFace(f, 'Z', sz);
          const openings: WallOpening[] = slots.map((slot, idx) => {
            const localPos = sz > 0 ? slot.localX : -slot.localX;
            const winKind =
              kind === 'CHURCH'
                ? 'arch_window'
                : kind === 'BAKERY' && f === 0 && sz === 1 && idx === 0
                  ? 'shop_window'
                  : 'window';
            const winW = winKind === 'shop_window' ? 2.15 : kind === 'WATCHTOWER' ? 0.88 : 1.24;
            const sillY = winKind === 'shop_window' ? 0.65 : kind === 'CHURCH' ? 0.85 : 0.94;
            const headY = kind === 'CHURCH' ? 2.52 : 2.38;
            return {
              center: localPos,
              width: winW,
              sillY,
              headY,
              kind: winKind,
              variant: (b.id * 7 + f * 3 + idx * 5 + (sz > 0 ? 1 : 2)) % 4,
              fortified: b.fortified,
            };
          });

          // Ground-floor recessed entrance door (or big double barn doors) on front +Z facade
          if (f === 0 && sz === 1) {
            const doorW = kind === 'BARN' ? 2.6 : 1.32;
            const doorH = kind === 'BARN' ? 2.52 : 2.24;
            // Replace central window if overlapping, otherwise insert cleanly between slots
            const filtered = openings.filter((op) => Math.abs(op.center) > doorW * 0.5 + op.width * 0.5 + 0.2);
            filtered.push({
              center: 0,
              width: doorW,
              sillY: 0.0,
              headY: doorH,
              kind: kind === 'BARN' ? 'barn_door' : 'door',
              variant: 0,
              fortified: false,
            });
            openings.length = 0;
            openings.push(...filtered);
          }

          const faceGroup = new THREE.Group();
          faceGroup.position.set(0, 0, sz * (d * 0.5 - WALL_THICKNESS * 0.5));
          if (sz < 0) faceGroup.rotation.y = Math.PI;
          buildPerforatedFacade(faceGroup, w, FLOOR_HEIGHT, WALL_THICKNESS, openings, facadeMats);
          fullWalls.add(faceGroup);
        }

        // Left (-X) & Right (+X) perforated masonry facades
        for (const sx of [-1, 1] as const) {
          const slots = slotsByFloorFace(f, 'X', sx);
          const openings: WallOpening[] = slots.map((slot, idx) => {
            const localPos = sx > 0 ? -slot.localZ : slot.localZ;
            const winKind = kind === 'CHURCH' ? 'arch_window' : 'window';
            return {
              center: localPos,
              width: kind === 'WATCHTOWER' ? 0.88 : 1.2,
              sillY: kind === 'CHURCH' ? 0.85 : 0.94,
              headY: kind === 'CHURCH' ? 2.52 : 2.38,
              kind: winKind,
              variant: (b.id * 11 + f * 5 + idx * 3 + (sx > 0 ? 0 : 3)) % 4,
              fortified: b.fortified,
            };
          });

          const faceGroup = new THREE.Group();
          faceGroup.position.set(sx * (w * 0.5 - WALL_THICKNESS * 0.5), 0, 0);
          faceGroup.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
          buildPerforatedFacade(faceGroup, d - WALL_THICKNESS * 2, FLOOR_HEIGHT, WALL_THICKNESS, openings, facadeMats);
          fullWalls.add(faceGroup);
        }

        // Architectural stone corner quoins & inter-floor stringcourse cornice
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const col = new THREE.Mesh(makeWallBoxGeo(0.46, FLOOR_HEIGHT + 0.02, 0.46, 2.2), this.stoneMat);
            col.position.set(sx * (w * 0.5 - 0.1), FLOOR_HEIGHT * 0.5, sz * (d * 0.5 - 0.1));
            col.castShadow = true;
            col.receiveShadow = true;
            fullWalls.add(col);
          }
        }
        if (f > 0) {
          const belt = new THREE.Mesh(new THREE.BoxGeometry(w + 0.24, 0.18, d + 0.24), this.stoneMat);
          belt.position.y = 0.02;
          belt.castShadow = microShadows;
          belt.receiveShadow = true;
          fullWalls.add(belt);
        }

        // Subtle weathered matte tactical pennant beside front corner (NO unlit neon bands!)
        if (b.fortified && b.fortifyFaction && f === 0) {
          const pennantBracket = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.56), this.gutterMat);
          pennantBracket.position.set(w * 0.5 - 0.52, FLOOR_HEIGHT - 0.42, d * 0.5 + 0.28);
          fullWalls.add(pennantBracket);
          const pennantMat = new THREE.MeshStandardMaterial({
            color: facColor,
            roughness: 0.9,
            metalness: 0.04,
            side: THREE.DoubleSide,
          });
          const pennant = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.88, 0.44), pennantMat);
          pennant.position.set(w * 0.5 - 0.52, FLOOR_HEIGHT - 0.88, d * 0.5 + 0.48);
          pennant.rotation.z = 0.04;
          pennant.castShadow = microShadows;
          pennant.receiveShadow = true;
          fullWalls.add(pennant);
        }

        exteriorGroup.add(fullWalls);
        this.buildFloorInterior(cutawayStubsGroup, w, d, floorY, f, b.fortified);
      }

      // Top floor slab (either walkable flat parapet deck or attic dormer floor!)
      const roofY = enclosedCount * FLOOR_HEIGHT;
      if (intact >= b.floors && intact > 0) {
        // Interior attic/top-floor slab for garrisoned soldiers
        const topSlab = new THREE.Mesh(makeWallBoxGeo(w - 0.16, 0.18, d - 0.16, 2.6), this.floorInnerMat);
        topSlab.position.y = roofY + 0.09;
        topSlab.receiveShadow = true;
        slabsGroup.add(topSlab);

        if (roofType === 'flat_parapet') {
          const flatRoof = buildFlatParapetRoof(
            b,
            roofY,
            upperWallMat,
            this.stoneMat,
            this.concreteDeckMat,
            this.gutterMat,
            this.sandbagMat,
            microShadows
          );
          // Flat parapet stays visible even in cutaway or lets top floor be inspected cleanly
          exteriorGroup.add(flatRoof);
        } else {
          const pitched = buildPitchedDormerRoof(
            b,
            roofY,
            roofMat,
            upperWallMat,
            this.stoneMat,
            this.chimneyMat,
            this.capMat,
            this.gutterMat,
            this.sashMat,
            this.windowAtlasMat,
            this.sandbagMat,
            microShadows
          );
          exteriorGroup.add(pitched);
        }

        // Signature architectural landmark features (bell tower, clock cupola, Fachwerk, awning, mill wheel, etc.)
        this.buildLandmarkFeatures(b, exteriorGroup, roofY, upperWallMat, trimMat, roofMat, microShadows);
      } else if (intact > 0) {
        // Blast-damaged floor-by-floor collapse state: jagged broken brick/plaster parapet stubs + charred beams
        const brokenSlab = new THREE.Mesh(makeWallBoxGeo(w + 0.1, 0.28, d + 0.1, 3.0), this.slabMat);
        brokenSlab.position.y = roofY + 0.14;
        brokenSlab.receiveShadow = true;
        exteriorGroup.add(brokenSlab);

        const stubs = 10;
        for (let i = 0; i < stubs; i++) {
          const edge = i % 4;
          const along = ((i * 37) % 100) / 100 - 0.5;
          const sw = 0.85 + (i % 3) * 0.55;
          const sh = 0.4 + ((i * 19) % 7) * 0.13;
          const stub = new THREE.Mesh(
            new THREE.BoxGeometry(edge < 2 ? sw : 0.42, sh, edge < 2 ? 0.42 : sw),
            i % 3 === 0 ? this.rubbleMat : this.brickRubbleMat
          );
          const px = edge < 2 ? along * (w - 1.4) : (edge === 2 ? -1 : 1) * (w * 0.5 - 0.22);
          const pz = edge < 2 ? (edge === 0 ? -1 : 1) * (d * 0.5 - 0.22) : along * (d - 1.4);
          stub.position.set(px, roofY + 0.26 + sh * 0.5, pz);
          stub.rotation.set(((i % 3) - 1) * 0.08, ((i % 5) - 2) * 0.07, ((i % 2) - 0.5) * 0.12);
          stub.castShadow = true;
          stub.receiveShadow = true;
          exteriorGroup.add(stub);
        }
        for (let k = 0; k < 4; k++) {
          const beam = new THREE.Mesh(new THREE.BoxGeometry(2.5 + k * 0.35, 0.16, 0.18), this.capMat);
          beam.position.set((k - 1.5) * (w * 0.18), roofY + 0.38, (k % 2 === 0 ? 1 : -1) * (d * 0.32));
          beam.rotation.set(0.14 * (k - 1), 0.35 + k * 0.55, -0.2);
          beam.castShadow = microShadows;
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
      // Gritty collapsed brick, timber & concrete rubble mound
      exteriorGroup.visible = false;
      cutawayStubsGroup.visible = false;
      slabsGroup.visible = false;
      const baseMound = new THREE.Mesh(
        new THREE.CylinderGeometry(Math.max(w, d) * 0.42, Math.max(w, d) * 0.66, 1.55, 12),
        this.rubbleMat
      );
      baseMound.position.y = 0.72;
      baseMound.scale.set(1, 1, d / Math.max(1, w));
      baseMound.receiveShadow = true;
      baseMound.castShadow = true;
      rubbleGroup.add(baseMound);

      for (let i = 0; i < 18; i++) {
        const ang = (i / 18) * Math.PI * 2 + b.id * 0.4;
        const dist = (0.14 + (i % 3) * 0.16) * Math.min(w, d);
        const chunk = new THREE.Mesh(
          makeWallBoxGeo(1.0 + (i % 3) * 0.58, 0.42 + (i % 2) * 0.42, 0.8 + ((i + 1) % 3) * 0.48, 2.4),
          i % 3 === 0 ? this.brickRubbleMat : i % 5 === 0 ? this.doorMat : this.rubbleMat
        );
        chunk.position.set(Math.cos(ang) * dist, 0.76 + (i % 3) * 0.34, Math.sin(ang) * dist);
        chunk.rotation.set((i % 5) * 0.24, ang, ((i + 2) % 4) * 0.22);
        chunk.castShadow = true;
        chunk.receiveShadow = true;
        rubbleGroup.add(chunk);
      }
      // Tilted roof tile slabs & splintered charred rafters resting atop rubble mound
      for (let t = 0; t < 4; t++) {
        const ang = (t / 4) * Math.PI * 2 + b.id * 0.7 + 0.3;
        const slab = new THREE.Mesh(makeWallBoxGeo(2.4 + (t % 2) * 0.8, 0.14, 1.8 + (t % 2) * 0.5, 2.5), roofMat);
        slab.position.set(Math.cos(ang) * w * 0.22, 1.15 + (t % 2) * 0.28, Math.sin(ang) * d * 0.22);
        slab.rotation.set(0.32 * (t % 2 === 0 ? 1 : -1), ang, 0.28);
        slab.castShadow = microShadows;
        slab.receiveShadow = true;
        rubbleGroup.add(slab);
      }
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + b.id * 0.5;
        const rafter = new THREE.Mesh(new THREE.BoxGeometry(2.8 + (k % 3) * 0.6, 0.14, 0.14), this.sashMat);
        rafter.position.set(Math.cos(ang) * w * 0.18, 1.25 + (k % 3) * 0.22, Math.sin(ang) * d * 0.18);
        rafter.rotation.set(0.24 * ((k % 2) * 2 - 1), ang + 0.4, -0.3 + (k % 3) * 0.18);
        rafter.castShadow = microShadows;
        rafter.receiveShadow = true;
        rubbleGroup.add(rafter);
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
    return `${b.intactFloors}|${b.collapsed ? 1 : 0}|${b.fortified ? 1 : 0}|${b.fortifyFaction ?? ''}|${b.landmarkKind ?? ''}|${b.roofType ?? ''}|${this.qualityPreset}`;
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
    disposeObject3D(g, this.sharedAssets);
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
