import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  abs,
  clamp,
  float,
  fract,
  max,
  mix,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  uv,
  vec2,
} from 'three/tsl';
import { BUILDING_SPECS, FORTIFICATION_SPECS } from '../sim/constants';
import type { CoverLensData, RenderSnapshot, TrenchShape, TrenchType, Vec2 } from '../sim/types';
import type { OrderPingKind, PlacementGhost, TutorialBeacon } from './api';
import { disposeObject3D } from './dispose';

const MAX_ORDER_LINE_SEGS = 2048;
const MAX_ORDER_RINGS = 64;
const MAX_PINGS = 24;
const MAX_STRIKE_ZONES = 16;
const PING_DURATION_SEC = 0.85;

const COLOR_MOVE = 0x48e078;
const COLOR_ATTACK = 0xff4a38;
const COLOR_GARRISON = 0x4eb8ff;
const COLOR_DIG = 0xf2c94c;
const COLOR_RETREAT = 0xe8c454;
const COLOR_SUPPLY = 0x4ec8b8;
const COLOR_BEACON = 0xf5c842;
const COLOR_ARTILLERY = 0xff8c28;

interface OrderPing {
  x: number;
  y: number;
  z: number;
  color: number;
  kind: OrderPingKind;
  age: number;
}

function createBeaconBeamTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0.0, 'rgba(245, 200, 66, 0.0)');
    grad.addColorStop(0.45, 'rgba(245, 200, 66, 0.14)');
    grad.addColorStop(0.84, 'rgba(245, 200, 66, 0.34)');
    grad.addColorStop(1.0, 'rgba(255, 224, 112, 0.62)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 16, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function orderPingColor(kind: OrderPingKind): number {
  switch (kind) {
    case 'MOVE':
      return COLOR_MOVE;
    case 'ATTACK':
      return COLOR_ATTACK;
    case 'GARRISON':
      return COLOR_GARRISON;
    case 'TRENCH':
      return COLOR_DIG;
    case 'ARTILLERY':
      return COLOR_ARTILLERY;
  }
}

export class CoverOverlay {
  public readonly group = new THREE.Group();

  private lensMesh: THREE.Mesh | null = null;
  private lensBorder: THREE.LineLoop | null = null;
  private lensTex: THREE.DataTexture | null = null;
  private lensDataBuf: Uint8Array | null = null;
  private lastLensRes = 0;

  private readonly trenchPreviewGroup = new THREE.Group();
  private readonly trenchLineMat = new THREE.LineBasicMaterial({ color: 0xf4c542 });
  private readonly trenchRibbonMat: MeshBasicNodeMaterial;
  private readonly trenchColorUniform = uniform(new THREE.Color(0xf0be3a));

  private readonly ghostGroup = new THREE.Group();
  private readonly ghostColorUniform = uniform(new THREE.Color(0x39e58c));
  private readonly ghostTimeUniform = uniform(0);
  private readonly ghostHeightUniform = uniform(3.2);
  private readonly ghostBodyMat: MeshBasicNodeMaterial;
  private readonly ghostEdgeMat: THREE.LineBasicMaterial;
  private readonly ghostRingMat: MeshBasicNodeMaterial;
  private readonly ghostPadMat: MeshBasicNodeMaterial;
  private ghostKey = '';

  // Live animated 3D order lines & waypoint rings
  private readonly orderLinePos = new Float32Array(MAX_ORDER_LINE_SEGS * 6);
  private readonly orderLineCol = new Float32Array(MAX_ORDER_LINE_SEGS * 6);
  private readonly orderLineGeo: THREE.BufferGeometry;
  private readonly orderLines: THREE.LineSegments;
  private readonly orderRingInst: THREE.InstancedMesh;

  // Click-confirmation ripple rings + red target crosshair bars for ATTACK pings
  private readonly pings: OrderPing[] = [];
  private readonly pingOuterInst: THREE.InstancedMesh;
  private readonly pingInnerInst: THREE.InstancedMesh;
  private readonly pingCrossInst: THREE.InstancedMesh;

  // Artillery strike warning zones
  private readonly strikeOuterInst: THREE.InstancedMesh;
  private readonly strikeFillInst: THREE.InstancedMesh;
  private readonly strikeCountdownInst: THREE.InstancedMesh;
  private readonly strikeCrossInst: THREE.InstancedMesh;
  private readonly strikeMaxEta = new Map<number, number>();

  // Tutorial beacon
  private readonly beaconGroup = new THREE.Group();
  private readonly beaconBeamTex: THREE.CanvasTexture;
  private readonly beaconRingOuter: THREE.Mesh;
  private readonly beaconRingInner: THREE.Mesh;
  private readonly beaconBeam: THREE.Mesh;
  private readonly beaconChevron: THREE.Mesh;
  private activeBeacon: TutorialBeacon | null = null;

  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly sharedAssets = new Set<unknown>();
  private animTime = 0;

  constructor(private readonly getHeightAt: (x: number, z: number) => number) {
    this.group.name = 'cover-overlay-root';
    this.group.userData.noAO = true;
    this.trenchPreviewGroup.userData.noAO = true;
    this.ghostGroup.userData.noAO = true;
    this.beaconGroup.userData.noAO = true;
    this.group.add(this.trenchPreviewGroup, this.ghostGroup);

    // Tactical TSL trench preview ribbon (subtle animated chevron pulse, WebGPU-safe)
    this.trenchRibbonMat = new MeshBasicNodeMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const trenchEdgeFade = smoothstep(0.0, 0.16, uv().x).mul(smoothstep(1.0, 0.84, uv().x));
    const trenchBand = smoothstep(0.18, 0.3, abs(fract(positionWorld.x.add(positionWorld.z).mul(0.32).sub(this.ghostTimeUniform.mul(0.75))).sub(0.5)));
    this.trenchRibbonMat.colorNode = this.trenchColorUniform.mul(mix(float(0.88), float(1.18), trenchBand));
    this.trenchRibbonMat.opacityNode = trenchEdgeFade.mul(mix(float(0.28), float(0.46), trenchBand));
    this.trenchRibbonMat.fog = false;

    // Sleek translucent tactical placement ghost materials (WebGPU TSL, replaces harsh solid green boxes!)
    this.ghostBodyMat = new MeshBasicNodeMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const hNorm = clamp(positionLocal.y.div(max(0.5, this.ghostHeightUniform)), 0.0, 1.0);
    const vFade = float(1.0).sub(smoothstep(0.05, 1.0, hNorm));
    const gx = abs(fract(positionWorld.x.mul(1.0)).sub(0.5));
    const gz = abs(fract(positionWorld.z.mul(1.0)).sub(0.5));
    const gy = abs(fract(positionWorld.y.mul(1.25).sub(this.ghostTimeUniform.mul(0.45))).sub(0.5));
    const gridLine = max(
      smoothstep(0.44, 0.49, max(gx, gz)),
      smoothstep(0.44, 0.49, gy).mul(0.65)
    );
    const rimGlow = smoothstep(0.88, 0.99, hNorm).mul(0.16).add(smoothstep(0.12, 0.0, hNorm).mul(0.42));
    this.ghostBodyMat.colorNode = this.ghostColorUniform.mul(mix(float(0.95), float(1.32), gridLine));
    this.ghostBodyMat.opacityNode = clamp(
      vFade.mul(0.18).add(gridLine.mul(0.24)).add(rimGlow),
      0.0,
      0.46
    );
    this.ghostBodyMat.fog = false;

    this.ghostEdgeMat = new THREE.LineBasicMaterial({
      color: 0x39e58c,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });

    // Ground tactical footprint grid pad
    this.ghostPadMat = new MeshBasicNodeMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const padDist = uv().sub(vec2(0.5, 0.5)).length().mul(2.0);
    const padGrid = max(
      smoothstep(0.42, 0.49, abs(fract(positionWorld.x.mul(0.9)).sub(0.5))),
      smoothstep(0.42, 0.49, abs(fract(positionWorld.z.mul(0.9)).sub(0.5)))
    );
    const padMask = smoothstep(1.0, 0.88, padDist);
    this.ghostPadMat.colorNode = this.ghostColorUniform.mul(mix(float(0.9), float(1.2), padGrid));
    this.ghostPadMat.opacityNode = padMask.mul(mix(float(0.08), float(0.26), padGrid));
    this.ghostPadMat.fog = false;

    // Animated segmented tactical perimeter ring
    this.ghostRingMat = new MeshBasicNodeMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const ringAngle = uv().x.mul(Math.PI * 16.0).add(this.ghostTimeUniform.mul(2.4));
    const ringDash = smoothstep(-0.25, 0.1, sin(ringAngle));
    const ringEdge = smoothstep(0.0, 0.18, uv().y).mul(smoothstep(1.0, 0.82, uv().y));
    this.ghostRingMat.colorNode = this.ghostColorUniform.mul(1.18);
    this.ghostRingMat.opacityNode = mix(float(0.28), float(0.88), ringDash).mul(mix(float(0.55), float(1.0), ringEdge));
    this.ghostRingMat.fog = false;

    this.sharedAssets.add(this.trenchLineMat);
    this.sharedAssets.add(this.trenchRibbonMat);
    this.sharedAssets.add(this.ghostBodyMat);
    this.sharedAssets.add(this.ghostEdgeMat);
    this.sharedAssets.add(this.ghostPadMat);
    this.sharedAssets.add(this.ghostRingMat);

    // Order lines (vertex-colored dashed animated segments)
    this.orderLineGeo = new THREE.BufferGeometry();
    this.orderLineGeo.setAttribute('position', new THREE.BufferAttribute(this.orderLinePos, 3));
    this.orderLineGeo.setAttribute('color', new THREE.BufferAttribute(this.orderLineCol, 3));
    const orderLineNormals = new Float32Array(MAX_ORDER_LINE_SEGS * 6);
    for (let i = 1; i < orderLineNormals.length; i += 3) orderLineNormals[i] = 1;
    this.orderLineGeo.setAttribute('normal', new THREE.BufferAttribute(orderLineNormals, 3));
    this.orderLineGeo.setDrawRange(0, 0);
    this.orderLines = new THREE.LineSegments(
      this.orderLineGeo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      })
    );
    this.orderLines.userData.noAO = true;
    this.orderLines.renderOrder = 6;
    this.orderLines.frustumCulled = false;
    this.group.add(this.orderLines);

    // Order waypoint rings
    const wpGeo = new THREE.RingGeometry(0.68, 1.0, 24);
    wpGeo.rotateX(-Math.PI / 2);
    this.orderRingInst = new THREE.InstancedMesh(
      wpGeo,
      new MeshBasicNodeMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_ORDER_RINGS
    );
    this.orderRingInst.count = 0;
    this.orderRingInst.userData.noAO = true;
    this.orderRingInst.renderOrder = 6;
    this.orderRingInst.frustumCulled = false;
    this.group.add(this.orderRingInst);

    // Expanding order ping rings
    const pOuterGeo = new THREE.RingGeometry(0.76, 1.0, 28);
    pOuterGeo.rotateX(-Math.PI / 2);
    this.pingOuterInst = new THREE.InstancedMesh(
      pOuterGeo,
      new MeshBasicNodeMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_PINGS
    );
    this.pingOuterInst.count = 0;
    this.pingOuterInst.userData.noAO = true;
    this.pingOuterInst.renderOrder = 7;
    this.pingOuterInst.frustumCulled = false;

    const pInnerGeo = new THREE.RingGeometry(0.28, 0.52, 24);
    pInnerGeo.rotateX(-Math.PI / 2);
    this.pingInnerInst = new THREE.InstancedMesh(
      pInnerGeo,
      new MeshBasicNodeMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_PINGS
    );
    this.pingInnerInst.count = 0;
    this.pingInnerInst.userData.noAO = true;
    this.pingInnerInst.renderOrder = 7;
    this.pingInnerInst.frustumCulled = false;

    // Sharp crosshair arms (4 ticks per ATTACK/ARTILLERY ping)
    const crossBarGeo = new THREE.PlaneGeometry(0.14, 0.88);
    crossBarGeo.rotateX(-Math.PI / 2);
    this.pingCrossInst = new THREE.InstancedMesh(
      crossBarGeo,
      new MeshBasicNodeMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_PINGS * 4
    );
    this.pingCrossInst.count = 0;
    this.pingCrossInst.userData.noAO = true;
    this.pingCrossInst.renderOrder = 8;
    this.pingCrossInst.frustumCulled = false;
    this.group.add(this.pingOuterInst, this.pingInnerInst, this.pingCrossInst);

    // Artillery strike warning zones
    const sOuterGeo = new THREE.RingGeometry(0.92, 1.0, 48);
    sOuterGeo.rotateX(-Math.PI / 2);
    this.strikeOuterInst = new THREE.InstancedMesh(
      sOuterGeo,
      new MeshBasicNodeMaterial({
        color: COLOR_ARTILLERY,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_STRIKE_ZONES
    );
    this.strikeOuterInst.count = 0;
    this.strikeOuterInst.userData.noAO = true;
    this.strikeOuterInst.renderOrder = 6;
    this.strikeOuterInst.frustumCulled = false;

    const sFillGeo = new THREE.CircleGeometry(0.98, 40);
    sFillGeo.rotateX(-Math.PI / 2);
    this.strikeFillInst = new THREE.InstancedMesh(
      sFillGeo,
      new MeshBasicNodeMaterial({
        color: 0xff5e1a,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_STRIKE_ZONES
    );
    this.strikeFillInst.count = 0;
    this.strikeFillInst.userData.noAO = true;
    this.strikeFillInst.renderOrder = 5;
    this.strikeFillInst.frustumCulled = false;

    const sCountGeo = new THREE.RingGeometry(0.84, 0.96, 40);
    sCountGeo.rotateX(-Math.PI / 2);
    this.strikeCountdownInst = new THREE.InstancedMesh(
      sCountGeo,
      new MeshBasicNodeMaterial({
        color: 0xffd25a,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_STRIKE_ZONES
    );
    this.strikeCountdownInst.count = 0;
    this.strikeCountdownInst.userData.noAO = true;
    this.strikeCountdownInst.renderOrder = 7;
    this.strikeCountdownInst.frustumCulled = false;

    const sCrossGeo = new THREE.PlaneGeometry(0.45, 5.2);
    sCrossGeo.rotateX(-Math.PI / 2);
    this.strikeCrossInst = new THREE.InstancedMesh(
      sCrossGeo,
      new MeshBasicNodeMaterial({
        color: 0xffb347,
        transparent: true,
        opacity: 0.86,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      MAX_STRIKE_ZONES * 2
    );
    this.strikeCrossInst.count = 0;
    this.strikeCrossInst.userData.noAO = true;
    this.strikeCrossInst.renderOrder = 7;
    this.strikeCrossInst.frustumCulled = false;
    this.group.add(this.strikeFillInst, this.strikeOuterInst, this.strikeCountdownInst, this.strikeCrossInst);

    // Tutorial golden beacon
    this.beaconBeamTex = createBeaconBeamTexture();
    const outerGeo = new THREE.RingGeometry(0.84, 1.0, 40);
    outerGeo.rotateX(-Math.PI / 2);
    this.beaconRingOuter = new THREE.Mesh(
      outerGeo,
      new MeshBasicNodeMaterial({
        color: COLOR_BEACON,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.beaconRingOuter.userData.noAO = true;
    this.beaconRingOuter.renderOrder = 8;

    const innerGeo = new THREE.RingGeometry(0.56, 0.65, 32);
    innerGeo.rotateX(-Math.PI / 2);
    this.beaconRingInner = new THREE.Mesh(
      innerGeo,
      new MeshBasicNodeMaterial({
        color: 0xffe48a,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.beaconRingInner.position.y = 0.06;
    this.beaconRingInner.userData.noAO = true;
    this.beaconRingInner.renderOrder = 8;

    const beamGeo = new THREE.CylinderGeometry(0.68, 0.86, 16, 28, 1, true);
    beamGeo.translate(0, 8, 0);
    this.beaconBeam = new THREE.Mesh(
      beamGeo,
      new MeshBasicNodeMaterial({
        map: this.beaconBeamTex,
        color: COLOR_BEACON,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.beaconBeam.userData.noAO = true;
    this.beaconBeam.renderOrder = 8;

    const chevGeo = new THREE.ConeGeometry(0.85, 1.9, 4);
    chevGeo.rotateX(Math.PI);
    this.beaconChevron = new THREE.Mesh(
      chevGeo,
      new MeshBasicNodeMaterial({
        color: 0xffe37d,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      })
    );
    this.beaconChevron.position.y = 11.5;
    this.beaconChevron.userData.noAO = true;
    this.beaconChevron.renderOrder = 9;

    this.beaconGroup.add(this.beaconRingOuter, this.beaconRingInner, this.beaconBeam, this.beaconChevron);
    this.beaconGroup.visible = false;
    this.group.add(this.beaconGroup);
  }

  public addOrderPing(x: number, z: number, kind: OrderPingKind): void {
    const y = this.getHeightAt(x, z);
    if (this.pings.length >= MAX_PINGS) {
      this.pings.shift();
    }
    this.pings.push({
      x,
      y,
      z,
      color: orderPingColor(kind),
      kind,
      age: 0,
    });
  }

  public setTutorialBeacon(beacon: TutorialBeacon | null): void {
    this.activeBeacon = beacon;
    this.beaconGroup.visible = beacon !== null;
  }

  public update(snapshot: RenderSnapshot, dtSec: number): void {
    this.animTime += dtSec;
    this.ghostTimeUniform.value = this.animTime;

    this.updateOrderLines(snapshot);
    this.updatePings(dtSec);
    this.updateArtilleryZones(snapshot.artilleryStrikes);
    this.updateBeacon();
  }

  private pushDashedLine(
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    colorHex: number,
    segCount: number
  ): number {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 1.2 || segCount >= MAX_ORDER_LINE_SEGS) return segCount;

    this.tempColor.setHex(colorHex);
    const r = this.tempColor.r;
    const g = this.tempColor.g;
    const b = this.tempColor.b;

    const dashPeriod = 3.2;
    const dashLen = 1.65;
    const phase = (this.animTime * 4.8) % dashPeriod;

    let d = -dashPeriod + phase;
    while (d < len && segCount < MAX_ORDER_LINE_SEGS) {
      const a = Math.max(0, d);
      const e = Math.min(len, d + dashLen);
      if (e - a > 0.25) {
        const ta = a / len;
        const tb = e / len;
        const ax = x1 + dx * ta;
        const az = z1 + dz * ta;
        const bx = x1 + dx * tb;
        const bz = z1 + dz * tb;
        const ay = this.getHeightAt(ax, az) + 0.36;
        const by = this.getHeightAt(bx, bz) + 0.36;

        const o = segCount * 6;
        this.orderLinePos[o] = ax;
        this.orderLinePos[o + 1] = ay;
        this.orderLinePos[o + 2] = az;
        this.orderLinePos[o + 3] = bx;
        this.orderLinePos[o + 4] = by;
        this.orderLinePos[o + 5] = bz;

        this.orderLineCol[o] = r;
        this.orderLineCol[o + 1] = g;
        this.orderLineCol[o + 2] = b;
        this.orderLineCol[o + 3] = r;
        this.orderLineCol[o + 4] = g;
        this.orderLineCol[o + 5] = b;
        segCount++;
      }
      d += dashPeriod;
    }
    return segCount;
  }

  private updateOrderLines(snapshot: RenderSnapshot): void {
    let segCount = 0;
    let ringCount = 0;
    const pulse = 0.88 + Math.sin(this.animTime * 5.2) * 0.16;

    const wbMap = new Map<number, { x: number; z: number }>();
    for (const wb of snapshot.worldBuildings) {
      wbMap.set(wb.id, wb);
    }

    for (const sq of snapshot.squads) {
      if (!sq.selected || sq.faction !== snapshot.playerFaction) continue;
      if (sq.aliveCount <= 0 && sq.downedCount <= 0) continue;

      let tx: number | null = null;
      let tz: number | null = null;
      let col = COLOR_MOVE;
      let ringScale = 1.65;

      if (sq.order === 'MOVE' && sq.orderTarget) {
        tx = sq.orderTarget.x;
        tz = sq.orderTarget.z;
        col = COLOR_MOVE;
      } else if (sq.order === 'ATTACK_MOVE' && sq.orderTarget) {
        tx = sq.orderTarget.x;
        tz = sq.orderTarget.z;
        col = COLOR_ATTACK;
        ringScale = 1.95;
      } else if (sq.order === 'GARRISON') {
        if (sq.garrisonBuildingId !== null) {
          const wb = wbMap.get(sq.garrisonBuildingId);
          if (wb) {
            tx = wb.x;
            tz = wb.z;
            ringScale = 3.2;
          }
        } else if (sq.orderTarget) {
          tx = sq.orderTarget.x;
          tz = sq.orderTarget.z;
        }
        col = COLOR_GARRISON;
      } else if (sq.order === 'DIG' && sq.orderTarget) {
        tx = sq.orderTarget.x;
        tz = sq.orderTarget.z;
        col = COLOR_DIG;
        ringScale = 1.85;
      } else if (sq.order === 'RETREAT' && sq.orderTarget) {
        tx = sq.orderTarget.x;
        tz = sq.orderTarget.z;
        col = COLOR_RETREAT;
      }

      if (tx === null || tz === null) continue;
      const dist = Math.hypot(tx - sq.center.x, tz - sq.center.z);
      if (dist < 1.8) continue;

      segCount = this.pushDashedLine(sq.center.x, sq.center.z, tx, tz, col, segCount);

      if (ringCount < MAX_ORDER_RINGS) {
        const wy = this.getHeightAt(tx, tz) + 0.32;
        this.dummy.position.set(tx, wy, tz);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(ringScale * pulse, 1, ringScale * pulse);
        this.dummy.updateMatrix();
        this.orderRingInst.setMatrixAt(ringCount, this.dummy.matrix);
        this.tempColor.setHex(col);
        this.orderRingInst.setColorAt(ringCount, this.tempColor);
        ringCount++;
      }
    }

    for (const v of snapshot.vehicles) {
      if (!v.selected || v.faction !== snapshot.playerFaction || !v.alive || !v.targetPos) continue;
      let col = COLOR_MOVE;
      if (v.order === 'ATTACK_MOVE') col = COLOR_ATTACK;
      else if (v.order === 'DIG') col = COLOR_DIG;
      else if (v.order === 'SUPPLY_ROUTE' || v.order === 'REARM_UNIT') col = COLOR_SUPPLY;
      else if (v.order === 'IDLE') continue;

      const dist = Math.hypot(v.targetPos.x - v.x, v.targetPos.z - v.z);
      if (dist < 2.2) continue;

      segCount = this.pushDashedLine(v.x, v.z, v.targetPos.x, v.targetPos.z, col, segCount);

      if (ringCount < MAX_ORDER_RINGS) {
        const wy = this.getHeightAt(v.targetPos.x, v.targetPos.z) + 0.32;
        this.dummy.position.set(v.targetPos.x, wy, v.targetPos.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(2.3 * pulse, 1, 2.3 * pulse);
        this.dummy.updateMatrix();
        this.orderRingInst.setMatrixAt(ringCount, this.dummy.matrix);
        this.tempColor.setHex(col);
        this.orderRingInst.setColorAt(ringCount, this.tempColor);
        ringCount++;
      }
    }

    this.orderLineGeo.setDrawRange(0, segCount * 2);
    if (segCount > 0) {
      (this.orderLineGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.orderLineGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }

    this.orderRingInst.count = ringCount;
    if (ringCount > 0) {
      this.orderRingInst.instanceMatrix.needsUpdate = true;
      if (this.orderRingInst.instanceColor) this.orderRingInst.instanceColor.needsUpdate = true;
    }
  }

  private updatePings(dtSec: number): void {
    let n = 0;
    let crossN = 0;
    for (let i = this.pings.length - 1; i >= 0; i--) {
      const p = this.pings[i];
      p.age += dtSec;
      if (p.age >= PING_DURATION_SEC) {
        this.pings.splice(i, 1);
        continue;
      }
      if (n >= MAX_PINGS) continue;
      const t = p.age / PING_DURATION_SEC;
      const easeOut = 1 - (1 - t) * (1 - t);
      const isCrosshair = p.kind === 'ATTACK' || p.kind === 'ARTILLERY';
      const outerScale = isCrosshair ? 1.55 + easeOut * 2.8 : 0.9 + easeOut * 4.2;
      const innerScale = isCrosshair ? 0.85 + (1 - easeOut) * 1.15 : 0.4 + easeOut * 2.2;
      const fade = 1 - t;

      this.tempColor.setHex(p.color).multiplyScalar(Math.max(0.08, fade));

      this.dummy.position.set(p.x, p.y + 0.34, p.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(outerScale, 1, outerScale);
      this.dummy.updateMatrix();
      this.pingOuterInst.setMatrixAt(n, this.dummy.matrix);
      this.pingOuterInst.setColorAt(n, this.tempColor);

      this.dummy.position.set(p.x, p.y + 0.38, p.z);
      this.dummy.scale.set(innerScale, 1, innerScale);
      this.dummy.updateMatrix();
      this.pingInnerInst.setMatrixAt(n, this.dummy.matrix);
      this.pingInnerInst.setColorAt(n, this.tempColor);

      if (isCrosshair && crossN <= MAX_PINGS * 4 - 4) {
        const armOffset = (p.kind === 'ARTILLERY' ? 2.1 : 1.35) + (1 - easeOut) * 1.05;
        const armScale = p.kind === 'ARTILLERY' ? 1.45 : 1.05;
        for (let a = 0; a < 4; a++) {
          const ang = (a * Math.PI) / 2;
          this.dummy.position.set(
            p.x + Math.sin(ang) * armOffset,
            p.y + 0.42,
            p.z + Math.cos(ang) * armOffset
          );
          this.dummy.rotation.set(0, ang, 0);
          this.dummy.scale.set(armScale * (p.kind === 'ATTACK' ? 1.15 : 1.0), 1, armScale);
          this.dummy.updateMatrix();
          this.pingCrossInst.setMatrixAt(crossN, this.dummy.matrix);
          this.pingCrossInst.setColorAt(crossN, this.tempColor);
          crossN++;
        }
      }
      n++;
    }

    this.pingOuterInst.count = n;
    this.pingInnerInst.count = n;
    this.pingCrossInst.count = crossN;
    if (n > 0) {
      this.pingOuterInst.instanceMatrix.needsUpdate = true;
      this.pingInnerInst.instanceMatrix.needsUpdate = true;
      if (this.pingOuterInst.instanceColor) this.pingOuterInst.instanceColor.needsUpdate = true;
      if (this.pingInnerInst.instanceColor) this.pingInnerInst.instanceColor.needsUpdate = true;
    }
    if (crossN > 0) {
      this.pingCrossInst.instanceMatrix.needsUpdate = true;
      if (this.pingCrossInst.instanceColor) this.pingCrossInst.instanceColor.needsUpdate = true;
    }
  }

  private updateArtilleryZones(strikes: RenderSnapshot['artilleryStrikes']): void {
    const aliveIds = new Set<number>();
    let n = 0;
    let crossN = 0;
    const pulse = 0.96 + Math.sin(this.animTime * 9.5) * 0.055;

    for (let i = 0; i < strikes.length && n < MAX_STRIKE_ZONES; i++) {
      const st = strikes[i];
      aliveIds.add(st.id);
      const prevMax = this.strikeMaxEta.get(st.id) ?? Math.max(3.0, st.etaSec);
      const maxEta = Math.max(prevMax, st.etaSec, 0.5);
      this.strikeMaxEta.set(st.id, maxEta);

      const y = this.getHeightAt(st.x, st.z) + 0.36;
      const r = Math.max(4, st.radius);

      this.dummy.position.set(st.x, y - 0.04, st.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(
        r * (0.98 + Math.sin(this.animTime * 6.0 + st.id) * 0.02),
        1,
        r * (0.98 + Math.sin(this.animTime * 6.0 + st.id) * 0.02)
      );
      this.dummy.updateMatrix();
      this.strikeFillInst.setMatrixAt(n, this.dummy.matrix);

      this.dummy.position.set(st.x, y + 0.02, st.z);
      this.dummy.scale.set(r * pulse, 1, r * pulse);
      this.dummy.updateMatrix();
      this.strikeOuterInst.setMatrixAt(n, this.dummy.matrix);

      const frac =
        st.etaSec > 0.05
          ? Math.max(0.08, Math.min(1.0, st.etaSec / maxEta))
          : 0.14 + Math.abs(Math.sin(this.animTime * 16.0 + st.id)) * 0.86;
      this.dummy.position.set(st.x, y + 0.06, st.z);
      this.dummy.scale.set(r * frac, 1, r * frac);
      this.dummy.updateMatrix();
      this.strikeCountdownInst.setMatrixAt(n, this.dummy.matrix);

      for (let a = 0; a < 2 && crossN < MAX_STRIKE_ZONES * 2; a++) {
        this.dummy.position.set(st.x, y + 0.08, st.z);
        this.dummy.rotation.set(0, a * (Math.PI / 2) + this.animTime * 0.35, 0);
        this.dummy.scale.set(1, 1, Math.max(0.8, r / 12));
        this.dummy.updateMatrix();
        this.strikeCrossInst.setMatrixAt(crossN++, this.dummy.matrix);
      }
      n++;
    }

    for (const id of this.strikeMaxEta.keys()) {
      if (!aliveIds.has(id)) this.strikeMaxEta.delete(id);
    }

    this.strikeFillInst.count = n;
    this.strikeOuterInst.count = n;
    this.strikeCountdownInst.count = n;
    this.strikeCrossInst.count = crossN;
    if (n > 0) {
      this.strikeFillInst.instanceMatrix.needsUpdate = true;
      this.strikeOuterInst.instanceMatrix.needsUpdate = true;
      this.strikeCountdownInst.instanceMatrix.needsUpdate = true;
      this.strikeCrossInst.instanceMatrix.needsUpdate = true;
    }
  }

  private updateBeacon(): void {
    const b = this.activeBeacon;
    if (!b) {
      this.beaconGroup.visible = false;
      return;
    }

    const r = Math.max(2.2, b.radius);
    const by = this.getHeightAt(b.x, b.z) + 0.34;
    const pulse = 0.92 + Math.sin(this.animTime * 4.2) * 0.14;
    const innerPulse = 0.8 + Math.sin(this.animTime * 4.2 + 1.2) * 0.2;

    this.beaconGroup.visible = true;
    this.beaconGroup.position.set(b.x, by, b.z);

    this.beaconRingOuter.scale.set(r * pulse, 1, r * pulse);
    (this.beaconRingOuter.material as MeshBasicNodeMaterial).opacity = 0.65 + Math.sin(this.animTime * 4.2) * 0.25;

    this.beaconRingInner.scale.set(r * innerPulse, 1, r * innerPulse);
    this.beaconBeam.scale.set(r * 0.72, 1, r * 0.72);
    (this.beaconBeam.material as MeshBasicNodeMaterial).opacity = 0.55 + Math.sin(this.animTime * 3.0) * 0.2;

    this.beaconChevron.position.y = 9.5 + Math.sin(this.animTime * 3.6) * 1.4;
    this.beaconChevron.rotation.y = this.animTime * 1.6;
  }

  public setCoverLens(lens: CoverLensData | null): void {
    if (!lens || lens.resolution <= 1) {
      if (this.lensMesh) this.lensMesh.visible = false;
      if (this.lensBorder) this.lensBorder.visible = false;
      return;
    }

    const res = lens.resolution;
    if (!this.lensMesh || this.lastLensRes !== res) {
      this.disposeLens();
      this.lastLensRes = res;
      this.lensDataBuf = new Uint8Array(res * res * 4);
      this.lensTex = new THREE.DataTexture(this.lensDataBuf, res, res, THREE.RGBAFormat);
      this.lensTex.magFilter = THREE.LinearFilter;
      this.lensTex.minFilter = THREE.LinearFilter;
      this.lensTex.generateMipmaps = false;
      this.lensTex.flipY = true;

      const geo = new THREE.PlaneGeometry(1, 1, Math.min(48, res - 1), Math.min(48, res - 1));
      geo.rotateX(-Math.PI / 2);
      const mat = new MeshBasicNodeMaterial({
        map: this.lensTex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
      });
      this.lensMesh = new THREE.Mesh(geo, mat);
      this.lensMesh.userData.noAO = true;
      this.lensMesh.renderOrder = 3;
      this.lensMesh.frustumCulled = false;
      this.group.add(this.lensMesh);

      const borderGeo = new THREE.BufferGeometry();
      borderGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(4 * 3), 3));
      borderGeo.setAttribute(
        'normal',
        new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3)
      );
      this.lensBorder = new THREE.LineLoop(
        borderGeo,
        new THREE.LineBasicMaterial({ color: 0x5ab2ff, transparent: true, opacity: 0.72 })
      );
      this.lensBorder.userData.noAO = true;
      this.lensBorder.renderOrder = 4;
      this.group.add(this.lensBorder);
    }

    const buf = this.lensDataBuf!;
    const cells = lens.cells;
    const len = Math.min(res * res, cells.length);
    for (let i = 0; i < len; i++) {
      const c = cells[i];
      const o = i * 4;
      if (c === 1) {
        buf[o] = 44;
        buf[o + 1] = 152;
        buf[o + 2] = 255;
        buf[o + 3] = 128;
      } else if (c === 2) {
        buf[o] = 255;
        buf[o + 1] = 154;
        buf[o + 2] = 42;
        buf[o + 3] = 136;
      } else if (c === 3) {
        buf[o] = 238;
        buf[o + 1] = 52;
        buf[o + 2] = 52;
        buf[o + 3] = 158;
      } else {
        buf[o] = 0;
        buf[o + 1] = 0;
        buf[o + 2] = 0;
        buf[o + 3] = 0;
      }
    }
    this.lensTex!.needsUpdate = true;

    const segs = Math.min(48, res - 1);
    const pos = this.lensMesh!.geometry.attributes.position as THREE.BufferAttribute;
    const half = lens.size * 0.5;
    for (let iz = 0; iz <= segs; iz++) {
      const vz = lens.originZ - half + (iz / segs) * lens.size;
      for (let ix = 0; ix <= segs; ix++) {
        const vx = lens.originX - half + (ix / segs) * lens.size;
        const vi = iz * (segs + 1) + ix;
        pos.setXYZ(vi, vx, this.getHeightAt(vx, vz) + 0.34, vz);
      }
    }
    pos.needsUpdate = true;
    this.lensMesh!.visible = true;

    if (this.lensBorder) {
      const bp = this.lensBorder.geometry.attributes.position as THREE.BufferAttribute;
      const corners: [number, number][] = [
        [lens.originX - half, lens.originZ - half],
        [lens.originX + half, lens.originZ - half],
        [lens.originX + half, lens.originZ + half],
        [lens.originX - half, lens.originZ + half],
      ];
      for (let i = 0; i < 4; i++) {
        const [cx, cz] = corners[i];
        bp.setXYZ(i, cx, this.getHeightAt(cx, cz) + 0.55, cz);
      }
      bp.needsUpdate = true;
      this.lensBorder.visible = true;
    }
  }

  public setTrenchPreview(points: Vec2[], shape: TrenchShape, type: TrenchType, active: boolean): void {
    this.clearGroup(this.trenchPreviewGroup);
    if (!active || points.length < 2) return;

    const width = type === 'FIRE' ? 2.6 : 2.0;
    const isFire = type === 'FIRE';
    this.trenchColorUniform.value.setHex(isFire ? 0xe5b842 : 0x57c4dc);
    this.trenchLineMat.color.setHex(isFire ? 0xffe484 : 0x8de6fa);

    const path: Vec2[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.4) continue;
      const nx = -dz / len;
      const nz = dx / len;
      if (shape === 'ZIGZAG') {
        const steps = Math.max(2, Math.floor(len / 5.5));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const off = s === 0 || s === steps ? 0 : s % 2 === 0 ? 1.8 : -1.8;
          path.push({ x: a.x + dx * t + nx * off, z: a.z + dz * t + nz * off });
        }
      } else if (shape === 'BAYS') {
        const steps = Math.max(2, Math.floor(len / 6.0));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const off = s % 2 === 0 ? 0 : 1.7;
          path.push({ x: a.x + dx * t + nx * off, z: a.z + dz * t + nz * off });
        }
      } else if (shape === 'RING' && i === 0) {
        const radius = Math.max(4, Math.min(24, len));
        const segs = 14;
        for (let s = 0; s <= segs; s++) {
          const ang = (s / segs) * Math.PI * 2;
          path.push({ x: a.x + Math.cos(ang) * radius, z: a.z + Math.sin(ang) * radius });
        }
        break;
      } else {
        if (path.length === 0) path.push(a);
        path.push(b);
      }
    }

    if (path.length < 2) return;

    const rPos: number[] = [];
    const rUv: number[] = [];
    const rIdx: number[] = [];
    const lPos: number[] = [];
    const half = width * 0.5;
    let cumLen = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.1) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const baseV = rPos.length / 3;
      const ya = this.getHeightAt(a.x, a.z) + 0.35;
      const yb = this.getHeightAt(b.x, b.z) + 0.35;
      rPos.push(
        a.x + nx * half, ya, a.z + nz * half,
        a.x - nx * half, ya, a.z - nz * half,
        b.x + nx * half, yb, b.z + nz * half,
        b.x - nx * half, yb, b.z - nz * half
      );
      rUv.push(0, cumLen, 1, cumLen, 0, cumLen + len, 1, cumLen + len);
      rIdx.push(baseV, baseV + 2, baseV + 1, baseV + 1, baseV + 2, baseV + 3);
      lPos.push(a.x, ya + 0.08, a.z, b.x, yb + 0.08, b.z);
      cumLen += len;
    }

    if (rPos.length > 0) {
      const rg = new THREE.BufferGeometry();
      rg.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
      rg.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
      rg.setIndex(rIdx);
      rg.computeVertexNormals();
      const rm = new THREE.Mesh(rg, this.trenchRibbonMat);
      rm.userData.noAO = true;
      rm.renderOrder = 5;
      this.trenchPreviewGroup.add(rm);
    }
    if (lPos.length > 0) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(lPos, 3));
      const ln = new Float32Array(lPos.length);
      for (let i = 1; i < ln.length; i += 3) ln[i] = 1;
      lg.setAttribute('normal', new THREE.BufferAttribute(ln, 3));
      const lm = new THREE.LineSegments(lg, this.trenchLineMat);
      lm.userData.noAO = true;
      lm.renderOrder = 6;
      this.trenchPreviewGroup.add(lm);
    }
  }

  public setPlacementGhost(ghost: PlacementGhost | null): void {
    if (!ghost) {
      this.ghostGroup.visible = false;
      this.ghostKey = '';
      return;
    }

    const col = ghost.valid ? 0x39e58c : 0xff4b4b;
    this.ghostColorUniform.value.setHex(col);
    this.ghostEdgeMat.color.setHex(col);

    const key = `${ghost.kind}:${ghost.buildingKind ?? ''}:${ghost.fortificationKind ?? ''}`;
    if (key !== this.ghostKey) {
      this.ghostKey = key;
      this.clearGroup(this.ghostGroup);
      let radius = 4;
      let boxW = 5;
      let boxH = 3.2;
      let boxD = 5;

      if (ghost.kind === 'BUILDING' && ghost.buildingKind) {
        const spec = BUILDING_SPECS[ghost.buildingKind];
        radius = spec.radius;
        boxW = radius * 1.1;
        boxD = radius * 0.9;
        boxH = ghost.buildingKind === 'FACTORY' ? 4.2 : ghost.buildingKind === 'HQ' ? 4.8 : 3.0;
      } else if (ghost.kind === 'FORTIFICATION' && ghost.fortificationKind) {
        const spec = FORTIFICATION_SPECS[ghost.fortificationKind];
        radius = spec.radius;
        boxW = radius * 1.3;
        boxD = ghost.fortificationKind === 'BARBED_WIRE' ? 1.5 : radius * 1.3;
        boxH = ghost.fortificationKind === 'ANTI_FPV_NET' ? 3.5 : ghost.fortificationKind === 'BUNKER' ? 2.4 : 1.1;
      }

      this.ghostHeightUniform.value = boxH;

      // Grounded tactical footprint grid pad
      const padGeo = new THREE.CircleGeometry(radius - 0.15, 36);
      padGeo.rotateX(-Math.PI / 2);
      const pad = new THREE.Mesh(padGeo, this.ghostPadMat);
      pad.position.y = 0.18;
      pad.userData.noAO = true;
      pad.renderOrder = 5;
      this.ghostGroup.add(pad);

      // Translucent holographic grid volume shell (open wireframe edges + fading walls)
      const bodyGeo = new THREE.BoxGeometry(boxW, boxH, boxD);
      bodyGeo.translate(0, boxH * 0.5, 0);
      const body = new THREE.Mesh(bodyGeo, this.ghostBodyMat);
      body.position.y = 0.12;
      body.userData.noAO = true;
      body.renderOrder = 6;
      this.ghostGroup.add(body);

      const edgesGeo = new THREE.EdgesGeometry(bodyGeo);
      const en = new Float32Array(edgesGeo.attributes.position.count * 3);
      for (let i = 1; i < en.length; i += 3) en[i] = 1;
      edgesGeo.setAttribute('normal', new THREE.BufferAttribute(en, 3));
      const edges = new THREE.LineSegments(edgesGeo, this.ghostEdgeMat);
      edges.position.y = 0.12;
      edges.userData.noAO = true;
      edges.renderOrder = 7;
      this.ghostGroup.add(edges);

      // Animated dashed tactical perimeter ring with clean radial UVs
      const ringGeo = this.buildUvRingGeo(radius - 0.34, radius, 48);
      const ring = new THREE.Mesh(ringGeo, this.ghostRingMat);
      ring.position.y = 0.24;
      ring.userData.noAO = true;
      ring.renderOrder = 6;
      this.ghostGroup.add(ring);
    }

    this.ghostGroup.position.set(ghost.x, this.getHeightAt(ghost.x, ghost.z), ghost.z);
    this.ghostGroup.rotation.y = ghost.rotation;
    this.ghostGroup.visible = true;
  }

  private buildUvRingGeo(innerR: number, outerR: number, segs: number): THREE.BufferGeometry {
    const pos = new Float32Array((segs + 1) * 2 * 3);
    const uvs = new Float32Array((segs + 1) * 2 * 2);
    const idx: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const ang = u * Math.PI * 2;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const p0 = i * 6;
      pos[p0] = c * innerR;
      pos[p0 + 1] = 0;
      pos[p0 + 2] = s * innerR;
      pos[p0 + 3] = c * outerR;
      pos[p0 + 4] = 0;
      pos[p0 + 5] = s * outerR;

      const u0 = i * 4;
      uvs[u0] = u;
      uvs[u0 + 1] = 0;
      uvs[u0 + 2] = u;
      uvs[u0 + 3] = 1;

      if (i < segs) {
        const a = i * 2;
        const b = a + 1;
        const d = a + 2;
        const e = a + 3;
        idx.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  private clearGroup(g: THREE.Group): void {
    while (g.children.length > 0) {
      const child = g.children[0];
      g.remove(child);
      disposeObject3D(child, this.sharedAssets);
    }
  }

  private disposeLens(): void {
    if (this.lensMesh) {
      this.group.remove(this.lensMesh);
      disposeObject3D(this.lensMesh, this.sharedAssets);
      this.lensMesh = null;
    }
    if (this.lensBorder) {
      this.group.remove(this.lensBorder);
      disposeObject3D(this.lensBorder, this.sharedAssets);
      this.lensBorder = null;
    }
    this.lensTex?.dispose();
    this.lensTex = null;
    this.lensDataBuf = null;
  }

  public dispose(): void {
    this.disposeLens();
    this.clearGroup(this.trenchPreviewGroup);
    this.clearGroup(this.ghostGroup);
    this.trenchLineMat.dispose();
    this.trenchRibbonMat.dispose();
    this.ghostBodyMat.dispose();
    this.ghostEdgeMat.dispose();
    this.ghostPadMat.dispose();
    this.ghostRingMat.dispose();
    disposeObject3D(this.orderLines);
    disposeObject3D(this.orderRingInst);
    disposeObject3D(this.pingOuterInst);
    disposeObject3D(this.pingInnerInst);
    disposeObject3D(this.pingCrossInst);
    disposeObject3D(this.strikeOuterInst);
    disposeObject3D(this.strikeFillInst);
    disposeObject3D(this.strikeCountdownInst);
    disposeObject3D(this.strikeCrossInst);
    disposeObject3D(this.beaconGroup);
    this.beaconBeamTex.dispose();
  }
}
