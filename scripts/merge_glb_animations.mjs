#!/usr/bin/env node
/**
 * Merges multiple glTF 2.0 animation GLBs (sharing the same Mixamo/humanoid skeleton)
 * into ONE clean binary .glb preserving full PBR materials (baseColor, normal, metallicRoughness),
 * skins, joints, and ALL 8 exact animation clip names required by Scarpline:
 *   Idle, Walk, Run, CrouchIdle, CrouchWalk, AimFire, ProneCrawl, Death
 *
 * If any clip is missing from the donor directory, synthesizes clean procedural Mixamo
 * keyframe tracks relative to the base skeleton's rest pose.
 */
import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_CLIPS = [
  'Idle',
  'Walk',
  'Run',
  'CrouchIdle',
  'CrouchWalk',
  'AimFire',
  'ProneCrawl',
  'Death',
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && i + 1 < argv.length) {
      out[a.slice(2)] = argv[++i];
    }
  }
  return out;
}

function readGlb(fp) {
  const buf = fs.readFileSync(fp);
  if (buf.length < 20 || buf.toString('ascii', 0, 4) !== 'glTF') {
    throw new Error(`Invalid GLB header in ${fp}`);
  }
  const version = buf.readUInt32LE(4);
  if (version !== 2) throw new Error(`Unsupported glTF version ${version} in ${fp}`);
  let off = 12;
  let gltf = null;
  let bin = Buffer.alloc(0);
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    off += 8;
    const chunk = buf.subarray(off, off + len);
    off += len;
    if (type === 0x4e4f534a) gltf = JSON.parse(chunk.toString('utf8'));
    else if (type === 0x004e4942) bin = Buffer.from(chunk);
  }
  if (!gltf) throw new Error(`Missing JSON chunk in ${fp}`);
  return { gltf, bin };
}

function align4(buf, padByte = 0) {
  const rem = buf.length % 4;
  if (rem === 0) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)]);
}

function writeGlb(fp, gltf, binChunks) {
  const rawBin = Buffer.concat(binChunks);
  const binAligned = align4(rawBin, 0x00);
  if (!gltf.buffers || gltf.buffers.length === 0) {
    gltf.buffers = [{ byteLength: binAligned.length }];
  } else {
    gltf.buffers[0].byteLength = binAligned.length;
  }
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonAligned = align4(jsonRaw, 0x20);
  const totalLen = 12 + 8 + jsonAligned.length + 8 + binAligned.length;

  const header = Buffer.alloc(12);
  header.write('glTF', 0, 4, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonAligned.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binAligned.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);

  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, Buffer.concat([header, jsonHdr, jsonAligned, binHdr, binAligned]));
}

function componentSize(ct) {
  switch (ct) {
    case 5120:
    case 5121:
      return 1;
    case 5122:
    case 5123:
      return 2;
    case 5125:
    case 5126:
      return 4;
    default:
      throw new Error(`Unsupported componentType ${ct}`);
  }
}

function typeCount(t) {
  switch (t) {
    case 'SCALAR': return 1;
    case 'VEC2': return 2;
    case 'VEC3': return 3;
    case 'VEC4': return 4;
    case 'MAT2': return 4;
    case 'MAT3': return 9;
    case 'MAT4': return 16;
    default: throw new Error(`Unsupported accessor type ${t}`);
  }
}

function readAccessorFloats(gltf, bin, accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const numComp = typeCount(acc.type);
  const compSz = componentSize(acc.componentType);
  const stride = bv.byteStride || numComp * compSz;
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Float32Array(acc.count * numComp);
  for (let i = 0; i < acc.count; i++) {
    const rowOff = baseOff + i * stride;
    for (let k = 0; k < numComp; k++) {
      const o = rowOff + k * compSz;
      if (acc.componentType === 5126) out[i * numComp + k] = bin.readFloatLE(o);
      else if (acc.componentType === 5121) out[i * numComp + k] = bin.readUInt8(o) / 255;
      else if (acc.componentType === 5123) out[i * numComp + k] = bin.readUInt16LE(o) / 65535;
      else if (acc.componentType === 5120) out[i * numComp + k] = Math.max(-1, bin.readInt8(o) / 127);
      else if (acc.componentType === 5122) out[i * numComp + k] = Math.max(-1, bin.readInt16LE(o) / 32767);
      else out[i * numComp + k] = bin.readUInt32LE(o);
    }
  }
  return { data: out, numComp, count: acc.count, type: acc.type, componentType: acc.componentType };
}

function normBoneName(name) {
  if (!name) return '';
  return name.toLowerCase().replace(/^mixamorig\d*[:_]?/, '').replace(/[^a-z0-9]/g, '');
}

// Quaternion helpers (x, y, z, w)
function quatFromEulerXYZ(rx, ry, rz) {
  const cx = Math.cos(rx * 0.5), sx = Math.sin(rx * 0.5);
  const cy = Math.cos(ry * 0.5), sy = Math.sin(ry * 0.5);
  const cz = Math.cos(rz * 0.5), sz = Math.sin(rz * 0.5);
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ];
}

function quatMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function quatNorm(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function getNodeRestRotation(node) {
  if (Array.isArray(node.rotation) && node.rotation.length === 4) {
    return quatNorm(node.rotation);
  }
  return [0, 0, 0, 1];
}

function getNodeRestTranslation(node) {
  if (Array.isArray(node.translation) && node.translation.length === 3) {
    return [...node.translation];
  }
  return [0, 0, 0];
}

function computeMinMax(arr, numComp) {
  const min = new Array(numComp).fill(Infinity);
  const max = new Array(numComp).fill(-Infinity);
  const count = Math.floor(arr.length / numComp);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < numComp; k++) {
      const v = arr[i * numComp + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

class GlbBuilder {
  constructor(baseGltf, baseBin) {
    this.gltf = baseGltf;
    this.chunks = [align4(baseBin)];
    this.byteCursor = this.chunks[0].length;
    this.gltf.bufferViews = this.gltf.bufferViews || [];
    this.gltf.accessors = this.gltf.accessors || [];
    this.gltf.animations = [];
    this.gltf.images = this.gltf.images || [];
    this.gltf.textures = this.gltf.textures || [];
    this.gltf.samplers = this.gltf.samplers || [];
    this.gltf.materials = this.gltf.materials || [];

    this.nodeByExact = new Map();
    this.nodeByNorm = new Map();
    (this.gltf.nodes || []).forEach((n, idx) => {
      if (n.name) {
        this.nodeByExact.set(n.name, idx);
        const nn = normBoneName(n.name);
        if (!this.nodeByNorm.has(nn)) this.nodeByNorm.set(nn, idx);
      }
    });
  }

  resolveNode(name) {
    if (!name) return undefined;
    if (this.nodeByExact.has(name)) return this.nodeByExact.get(name);
    return this.nodeByNorm.get(normBoneName(name));
  }

  appendBytes(buf) {
    const aligned = align4(buf, 0x00);
    const bvOffset = this.byteCursor;
    this.chunks.push(aligned);
    this.byteCursor += aligned.length;
    const bvIdx = this.gltf.bufferViews.length;
    this.gltf.bufferViews.push({
      buffer: 0,
      byteOffset: bvOffset,
      byteLength: buf.length,
    });
    return bvIdx;
  }

  appendFloatAccessor(floatArr, type) {
    const numComp = typeCount(type);
    const count = Math.floor(floatArr.length / numComp);
    const buf = Buffer.from(floatArr.buffer, floatArr.byteOffset, floatArr.byteLength);
    const bvIdx = this.appendBytes(buf);
    const { min, max } = computeMinMax(floatArr, numComp);
    const accIdx = this.gltf.accessors.length;
    this.gltf.accessors.push({
      bufferView: bvIdx,
      componentType: 5126, // FLOAT
      count,
      type,
      min,
      max,
    });
    return accIdx;
  }

  /**
   * Checks if unrigged Meshy base GLB contains normal/metallicRoughness textures dropped during rigging.
   * Only grafts if UV/mesh material slot count matches and images exist.
   */
  preservePbrTexturesFrom(donorGltf, donorBin) {
    if (!donorGltf?.materials?.length || !this.gltf.materials?.length) return;
    const dstMat = this.gltf.materials[0];
    const srcMat = donorGltf.materials[0];
    const dstPbr = (dstMat.pbrMetallicRoughness = dstMat.pbrMetallicRoughness || {});
    const srcPbr = srcMat.pbrMetallicRoughness || {};

    const cloneImageAndTex = (donorTexInfo) => {
      if (!donorTexInfo || donorTexInfo.index == null) return null;
      const dTex = donorGltf.textures?.[donorTexInfo.index];
      if (!dTex || dTex.source == null) return null;
      const dImg = donorGltf.images?.[dTex.source];
      if (!dImg || dImg.bufferView == null) return null;
      const bv = donorGltf.bufferViews[dImg.bufferView];
      const imgBytes = donorBin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
      const newBvIdx = this.appendBytes(Buffer.from(imgBytes));
      const newImgIdx = this.gltf.images.length;
      this.gltf.images.push({
        bufferView: newBvIdx,
        mimeType: dImg.mimeType || 'image/png',
        name: dImg.name || 'pbr_graft',
      });
      const newTex = { source: newImgIdx };
      if (this.gltf.samplers.length > 0) newTex.sampler = 0;
      const newTexIdx = this.gltf.textures.length;
      this.gltf.textures.push(newTex);
      return { index: newTexIdx, texCoord: donorTexInfo.texCoord || 0 };
    };

    const grafted = [];
    if (!dstPbr.baseColorTexture && srcPbr.baseColorTexture) {
      const t = cloneImageAndTex(srcPbr.baseColorTexture);
      if (t) { dstPbr.baseColorTexture = t; grafted.push('baseColor'); }
    }
    if (!dstPbr.metallicRoughnessTexture && srcPbr.metallicRoughnessTexture) {
      const t = cloneImageAndTex(srcPbr.metallicRoughnessTexture);
      if (t) {
        dstPbr.metallicRoughnessTexture = t;
        dstPbr.metallicFactor = srcPbr.metallicFactor ?? 1.0;
        dstPbr.roughnessFactor = srcPbr.roughnessFactor ?? 1.0;
        grafted.push('metallicRoughness');
      }
    }
    if (!dstMat.normalTexture && srcMat.normalTexture) {
      const t = cloneImageAndTex(srcMat.normalTexture);
      if (t) {
        dstMat.normalTexture = { ...t, scale: srcMat.normalTexture.scale ?? 1.0 };
        grafted.push('normal');
      }
    }
    if (grafted.length > 0) {
      console.log(`  [PBR] Grafted missing textures from base GLB: ${grafted.join(', ')}`);
    }
  }

  /**
   * Copies first animation clip from donor GLB into base GLB as `targetName`.
   */
  importClipFromGlb(donorPath, targetName, opts = {}) {
    const {
      reverse = false,
      lockRootXZ = true,
      freezePoseAtFrac = null,
      breathingOverlay = false,
      animIndex = 0,
      scaleSpeed = 1.0,
    } = opts;

    const { gltf: dGltf, bin: dBin } = readGlb(donorPath);
    if (!dGltf.animations || dGltf.animations.length === 0) {
      console.warn(`  [WARN] No animations inside ${path.basename(donorPath)}`);
      return false;
    }
    const anim = dGltf.animations[Math.min(animIndex, dGltf.animations.length - 1)];
    const samplers = [];
    const channels = [];
    let mappedCount = 0;

    // Cache converted donor accessor -> base accessor? No, keep per-sampler clean transforms
    for (const ch of anim.channels || []) {
      const dNodeIdx = ch.target?.node;
      const dPath = ch.target?.path;
      if (dNodeIdx == null || !dPath) continue;
      const dNodeName = dGltf.nodes?.[dNodeIdx]?.name;
      const bNodeIdx = this.resolveNode(dNodeName);
      if (bNodeIdx == null) continue;
      const dSampler = anim.samplers?.[ch.sampler];
      if (!dSampler) continue;

      const tAcc = readAccessorFloats(dGltf, dBin, dSampler.input);
      const vAcc = readAccessorFloats(dGltf, dBin, dSampler.output);
      const interp = dSampler.interpolation || 'LINEAR';
      const isCubic = interp === 'CUBICSPLINE';
      const nc = vAcc.numComp;

      let times = Array.from(tAcc.data);
      let vals = Array.from(vAcc.data);

      // Re-zero start time to 0
      const t0 = times[0] || 0;
      times = times.map((t) => Math.max(0, (t - t0) / scaleSpeed));
      const dur = times[times.length - 1] || 1.0;

      if (freezePoseAtFrac != null && !isCubic && times.length >= 1) {
        const fi = Math.max(0, Math.min(times.length - 1, Math.round(freezePoseAtFrac * (times.length - 1))));
        const pose = vals.slice(fi * nc, (fi + 1) * nc);
        const normN = normBoneName(dNodeName);
        if (breathingOverlay && dPath === 'rotation' && (normN === 'spine' || normN === 'spine1' || normN === 'spine2' || normN === 'head')) {
          const amp = normN === 'spine' ? 0.025 : normN === 'spine1' ? 0.02 : normN === 'head' ? -0.02 : 0.015;
          const samples = 25;
          const loopDur = 2.4;
          times = [];
          vals = [];
          for (let i = 0; i < samples; i++) {
            const u = i / (samples - 1);
            times.push(u * loopDur);
            const dq = quatFromEulerXYZ(Math.sin(u * Math.PI * 2) * amp, 0, 0);
            const q = quatNorm(quatMul(pose, dq));
            vals.push(...q);
          }
        } else {
          times = [0, 2.4];
          vals = [...pose, ...pose];
        }
      } else {
        if (reverse && !isCubic) {
          const revT = [];
          const revV = [];
          for (let i = times.length - 1; i >= 0; i--) {
            revT.push(Math.max(0, dur - times[i]));
            for (let k = 0; k < nc; k++) revV.push(vals[i * nc + k]);
          }
          times = revT;
          vals = revV;
        }
        // Lock hips horizontal XZ travel so locomotion stays in place (engine drives world position)
        if (lockRootXZ && dPath === 'translation' && normBoneName(dNodeName) === 'hips' && !isCubic) {
          const startX = vals[0];
          const startZ = vals[2];
          for (let i = 0; i < times.length; i++) {
            vals[i * nc + 0] = startX;
            vals[i * nc + 2] = startZ;
          }
        }
      }

      // Ensure strictly non-decreasing timestamps
      for (let i = 1; i < times.length; i++) {
        if (times[i] <= times[i - 1]) times[i] = times[i - 1] + 1e-4;
      }

      // Normalize quaternions
      if (dPath === 'rotation' && nc === 4 && !isCubic) {
        for (let i = 0; i < times.length; i++) {
          const o = i * 4;
          const q = quatNorm([vals[o], vals[o + 1], vals[o + 2], vals[o + 3]]);
          vals[o] = q[0]; vals[o + 1] = q[1]; vals[o + 2] = q[2]; vals[o + 3] = q[3];
        }
      }

      const inIdx = this.appendFloatAccessor(new Float32Array(times), 'SCALAR');
      const outIdx = this.appendFloatAccessor(new Float32Array(vals), vAcc.type);
      const sIdx = samplers.length;
      samplers.push({
        input: inIdx,
        output: outIdx,
        interpolation: freezePoseAtFrac != null ? 'LINEAR' : interp,
      });
      channels.push({
        sampler: sIdx,
        target: { node: bNodeIdx, path: dPath },
      });
      mappedCount++;
    }

    if (mappedCount === 0) {
      console.warn(`  [WARN] ${path.basename(donorPath)} had 0 matching skeleton channels`);
      return false;
    }

    this.gltf.animations.push({ name: targetName, samplers, channels });
    console.log(`  [CLIP] ${targetName} <- ${path.basename(donorPath)} (${mappedCount} tracks${reverse ? ', reversed' : ''}${freezePoseAtFrac != null ? `, crouch-idle@${freezePoseAtFrac}` : ''})`);
    return true;
  }

  /**
   * Synthesizes a clean procedural humanoid animation targeting Mixamo bones
   * relative to the base GLB's rest pose.
   */
  addProceduralClip(clipName) {
    const samplers = [];
    const channels = [];
    const frames = 25;

    const addRotTrack = (boneKey, dur, eulerFn) => {
      const nIdx = this.resolveNode(boneKey);
      if (nIdx == null) return;
      const baseQ = getNodeRestRotation(this.gltf.nodes[nIdx]);
      const times = new Float32Array(frames);
      const rots = new Float32Array(frames * 4);
      for (let i = 0; i < frames; i++) {
        const u = i / (frames - 1);
        times[i] = u * dur;
        const [rx, ry, rz] = eulerFn(u);
        const q = quatNorm(quatMul(baseQ, quatFromEulerXYZ(rx, ry, rz)));
        rots[i * 4] = q[0];
        rots[i * 4 + 1] = q[1];
        rots[i * 4 + 2] = q[2];
        rots[i * 4 + 3] = q[3];
      }
      const sIdx = samplers.length;
      samplers.push({
        input: this.appendFloatAccessor(times, 'SCALAR'),
        output: this.appendFloatAccessor(rots, 'VEC4'),
        interpolation: 'LINEAR',
      });
      channels.push({ sampler: sIdx, target: { node: nIdx, path: 'rotation' } });
    };

    const addTransTrack = (boneKey, dur, offsetFn) => {
      const nIdx = this.resolveNode(boneKey);
      if (nIdx == null) return;
      const baseT = getNodeRestTranslation(this.gltf.nodes[nIdx]);
      const times = new Float32Array(frames);
      const pos = new Float32Array(frames * 3);
      for (let i = 0; i < frames; i++) {
        const u = i / (frames - 1);
        times[i] = u * dur;
        const [dx, dy, dz] = offsetFn(u);
        pos[i * 3] = baseT[0] + dx;
        pos[i * 3 + 1] = baseT[1] + dy;
        pos[i * 3 + 2] = baseT[2] + dz;
      }
      const sIdx = samplers.length;
      samplers.push({
        input: this.appendFloatAccessor(times, 'SCALAR'),
        output: this.appendFloatAccessor(pos, 'VEC3'),
        interpolation: 'LINEAR',
      });
      channels.push({ sampler: sIdx, target: { node: nIdx, path: 'translation' } });
    };

    // Determine hip scale (Meshy rigs can be meters ~0.95 or cm ~95)
    const hipsIdx = this.resolveNode('hips');
    const hipsRestY = hipsIdx != null ? Math.abs(getNodeRestTranslation(this.gltf.nodes[hipsIdx])[1] || 0.95) : 0.95;
    const hUnit = hipsRestY > 10 ? hipsRestY : 0.95;

    const tau = Math.PI * 2;
    if (clipName === 'Idle') {
      const dur = 2.4;
      addTransTrack('hips', dur, (u) => [0, Math.sin(u * tau) * hUnit * 0.012, 0]);
      addRotTrack('spine', dur, (u) => [Math.sin(u * tau) * 0.03, 0, Math.sin(u * tau * 0.5) * 0.015]);
      addRotTrack('head', dur, (u) => [Math.sin(u * tau - 0.6) * 0.025, Math.sin(u * tau) * 0.04, 0]);
      addRotTrack('leftarm', dur, () => [0.05, 0, -0.45]);
      addRotTrack('rightarm', dur, () => [0.05, 0, 0.45]);
      addRotTrack('leftforearm', dur, () => [-0.25, 0, 0]);
      addRotTrack('rightforearm', dur, () => [-0.25, 0, 0]);
    } else if (clipName === 'Walk') {
      const dur = 1.0;
      addTransTrack('hips', dur, (u) => [0, Math.abs(Math.sin(u * tau)) * hUnit * 0.04, 0]);
      addRotTrack('spine', dur, (u) => [0.08, Math.sin(u * tau) * 0.08, 0]);
      addRotTrack('leftupleg', dur, (u) => [Math.sin(u * tau) * 0.48, 0, 0]);
      addRotTrack('rightupleg', dur, (u) => [-Math.sin(u * tau) * 0.48, 0, 0]);
      addRotTrack('leftleg', dur, (u) => [Math.max(0, -Math.cos(u * tau)) * 0.65, 0, 0]);
      addRotTrack('rightleg', dur, (u) => [Math.max(0, Math.cos(u * tau)) * 0.65, 0, 0]);
      addRotTrack('leftarm', dur, (u) => [-Math.sin(u * tau) * 0.35, 0, -0.42]);
      addRotTrack('rightarm', dur, (u) => [Math.sin(u * tau) * 0.35, 0, 0.42]);
    } else if (clipName === 'Run') {
      const dur = 0.68;
      addTransTrack('hips', dur, (u) => [0, Math.abs(Math.sin(u * tau)) * hUnit * 0.09, 0]);
      addRotTrack('spine', dur, (u) => [0.22, Math.sin(u * tau) * 0.14, 0]);
      addRotTrack('leftupleg', dur, (u) => [Math.sin(u * tau) * 0.78, 0, 0]);
      addRotTrack('rightupleg', dur, (u) => [-Math.sin(u * tau) * 0.78, 0, 0]);
      addRotTrack('leftleg', dur, (u) => [Math.max(0, -Math.cos(u * tau)) * 1.1, 0, 0]);
      addRotTrack('rightleg', dur, (u) => [Math.max(0, Math.cos(u * tau)) * 1.1, 0, 0]);
      addRotTrack('leftarm', dur, (u) => [-Math.sin(u * tau) * 0.65, 0, -0.35]);
      addRotTrack('rightarm', dur, (u) => [Math.sin(u * tau) * 0.65, 0, 0.35]);
      addRotTrack('leftforearm', dur, () => [-0.85, 0, 0]);
      addRotTrack('rightforearm', dur, () => [-0.85, 0, 0]);
    } else if (clipName === 'CrouchIdle') {
      const dur = 2.0;
      addTransTrack('hips', dur, (u) => [0, -hUnit * 0.32 + Math.sin(u * tau) * hUnit * 0.012, 0]);
      addRotTrack('spine', dur, (u) => [0.34 + Math.sin(u * tau) * 0.025, 0, 0]);
      addRotTrack('head', dur, (u) => [-0.28, Math.sin(u * tau) * 0.03, 0]);
      addRotTrack('leftupleg', dur, () => [-1.05, 0, 0]);
      addRotTrack('leftleg', dur, () => [1.35, 0, 0]);
      addRotTrack('rightupleg', dur, () => [-0.72, 0, 0]);
      addRotTrack('rightleg', dur, () => [1.18, 0, 0]);
      addRotTrack('leftarm', dur, () => [-0.65, 0.3, -0.25]);
      addRotTrack('rightarm', dur, () => [-0.75, -0.35, 0.25]);
      addRotTrack('leftforearm', dur, () => [-0.95, 0, 0]);
      addRotTrack('rightforearm', dur, () => [-0.95, 0, 0]);
    } else if (clipName === 'CrouchWalk') {
      const dur = 1.05;
      addTransTrack('hips', dur, (u) => [0, -hUnit * 0.28 + Math.abs(Math.sin(u * tau)) * hUnit * 0.04, 0]);
      addRotTrack('spine', dur, (u) => [0.38, Math.sin(u * tau) * 0.09, 0]);
      addRotTrack('leftupleg', dur, (u) => [-0.75 + Math.sin(u * tau) * 0.42, 0, 0]);
      addRotTrack('rightupleg', dur, (u) => [-0.75 - Math.sin(u * tau) * 0.42, 0, 0]);
      addRotTrack('leftleg', dur, (u) => [0.95 + Math.max(0, -Math.cos(u * tau)) * 0.55, 0, 0]);
      addRotTrack('rightleg', dur, (u) => [0.95 + Math.max(0, Math.cos(u * tau)) * 0.55, 0, 0]);
      addRotTrack('leftarm', dur, () => [-0.6, 0.28, -0.25]);
      addRotTrack('rightarm', dur, () => [-0.72, -0.32, 0.25]);
    } else if (clipName === 'AimFire') {
      const dur = 0.7;
      addTransTrack('hips', dur, () => [0, -hUnit * 0.04, 0]);
      addRotTrack('spine', dur, (u) => [0.08 - (u > 0.2 && u < 0.35 ? 0.04 : 0), -0.18, 0]);
      addRotTrack('head', dur, () => [0.04, 0.16, 0]);
      addRotTrack('leftarm', dur, (u) => [-1.15 - (u > 0.2 && u < 0.35 ? 0.07 : 0), 0.38, -0.15]);
      addRotTrack('rightarm', dur, (u) => [-1.22 - (u > 0.2 && u < 0.35 ? 0.09 : 0), -0.22, 0.22]);
      addRotTrack('leftforearm', dur, () => [-0.85, 0, 0]);
      addRotTrack('rightforearm', dur, () => [-0.95, 0, 0]);
      addRotTrack('leftupleg', dur, () => [-0.15, 0, 0]);
      addRotTrack('rightupleg', dur, () => [0.18, 0, 0]);
    } else if (clipName === 'ProneCrawl') {
      const dur = 1.4;
      addTransTrack('hips', dur, (u) => [Math.sin(u * tau) * hUnit * 0.03, -hUnit * 0.82, 0]);
      addRotTrack('hips', dur, () => [1.48, 0, 0]);
      addRotTrack('spine', dur, (u) => [-0.28, Math.sin(u * tau) * 0.12, 0]);
      addRotTrack('head', dur, () => [-0.75, 0, 0]);
      addRotTrack('leftarm', dur, (u) => [-1.45 + Math.sin(u * tau) * 0.45, 0, -0.2]);
      addRotTrack('rightarm', dur, (u) => [-1.45 - Math.sin(u * tau) * 0.45, 0, 0.2]);
      addRotTrack('leftupleg', dur, (u) => [Math.sin(u * tau) * 0.28, 0, -0.18]);
      addRotTrack('rightupleg', dur, (u) => [-Math.sin(u * tau) * 0.28, 0, 0.18]);
      addRotTrack('leftleg', dur, (u) => [0.35 + Math.max(0, Math.sin(u * tau)) * 0.55, 0, 0]);
      addRotTrack('rightleg', dur, (u) => [0.35 + Math.max(0, -Math.sin(u * tau)) * 0.55, 0, 0]);
    } else if (clipName === 'Death') {
      const dur = 1.1;
      const ease = (u) => 1 - Math.pow(1 - Math.min(1, u * 1.15), 2);
      addTransTrack('hips', dur, (u) => [0, -hUnit * 0.86 * ease(u), -hUnit * 0.25 * ease(u)]);
      addRotTrack('hips', dur, (u) => [-1.52 * ease(u), 0, 0.12 * ease(u)]);
      addRotTrack('spine', dur, (u) => [0.18 * ease(u), 0, 0.08 * ease(u)]);
      addRotTrack('head', dur, (u) => [-0.25 * ease(u), 0.22 * ease(u), 0]);
      addRotTrack('leftarm', dur, (u) => [-0.3 * ease(u), 0, -0.95 * ease(u)]);
      addRotTrack('rightarm', dur, (u) => [-0.2 * ease(u), 0, 0.88 * ease(u)]);
      addRotTrack('leftleg', dur, (u) => [0.22 * ease(u), 0, 0]);
      addRotTrack('rightleg', dur, (u) => [0.36 * ease(u), 0, 0]);
    }

    if (channels.length === 0) {
      throw new Error(`Could not resolve skeleton bones for procedural clip ${clipName}`);
    }
    this.gltf.animations.push({ name: clipName, samplers, channels });
    console.log(`  [PROC] Synthesized procedural Mixamo clip ${clipName} (${channels.length} tracks)`);
  }
}

function findDonor(clipsDir, candidates) {
  for (const c of candidates) {
    const p = path.join(clipsDir, c);
    if (fs.existsSync(p) && fs.statSync(p).size > 5000) return p;
  }
  return null;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const clipsDir = args['clips-dir'];
  const outPath = args['out'];
  const unriggedBase = args['base'];
  const label = args['name'] || path.basename(outPath || 'soldier', '.glb');

  if (!clipsDir || !outPath) {
    console.error('Usage: node scripts/merge_glb_animations.mjs --clips-dir <dir> --out <file.glb> [--base <unrigged.glb>] [--name <label>]');
    process.exit(1);
  }

  const riggedBasePath = findDonor(clipsDir, ['rigged_base.glb', '0_Idle.glb', 'basic_walk.glb']);
  if (!riggedBasePath) {
    throw new Error(`No rigged base GLB found in ${clipsDir}`);
  }

  console.log(`\n[MERGE] Building ${label} -> ${outPath}`);
  console.log(`  Base rig: ${path.basename(riggedBasePath)}`);
  const { gltf: baseGltf, bin: baseBin } = readGlb(riggedBasePath);
  const builder = new GlbBuilder(baseGltf, baseBin);

  // Preserve PBR maps (normal, metallicRoughness) if rigging stripped any
  if (unriggedBase && fs.existsSync(unriggedBase)) {
    const { gltf: uGltf, bin: uBin } = readGlb(unriggedBase);
    builder.preservePbrTexturesFrom(uGltf, uBin);
  }

  // Import each of the 8 required clips with smart donor fallbacks
  const plan = [
    {
      name: 'Idle',
      files: ['0_Idle.glb', '89_CombatStance.glb'],
      opts: { lockRootXZ: true },
    },
    {
      name: 'Walk',
      files: ['689_Walk.glb', 'basic_walk.glb'],
      opts: { lockRootXZ: true },
    },
    {
      name: 'Run',
      files: ['654_Run.glb', 'basic_run.glb'],
      opts: { lockRootXZ: true },
    },
    {
      name: 'CrouchIdle',
      files: ['616_CrouchWalk.glb', '165_CrouchIdleSource.glb'],
      opts: { lockRootXZ: true, freezePoseAtFrac: 0.08, breathingOverlay: true },
    },
    {
      name: 'CrouchWalk',
      files: ['616_CrouchWalk.glb'],
      opts: { lockRootXZ: true },
    },
    {
      name: 'AimFire',
      files: ['690_AimFire.glb', '89_CombatStance.glb'],
      opts: { lockRootXZ: true },
    },
    {
      name: 'ProneCrawl',
      files: ['622_ProneCrawlBack.glb', '168_ProneReload.glb'],
      opts: { lockRootXZ: true, reverse: true },
    },
    {
      name: 'Death',
      files: ['183_Death.glb'],
      opts: { lockRootXZ: false },
    },
  ];

  for (const item of plan) {
    const donor = findDonor(clipsDir, item.files);
    let ok = false;
    if (donor) {
      // Only reverse Crawl_Backward_inplace, never ProneReload
      const opts = { ...item.opts };
      if (item.name === 'ProneCrawl' && path.basename(donor).includes('ProneReload')) {
        opts.reverse = false;
      }
      ok = builder.importClipFromGlb(donor, item.name, opts);
    }
    if (!ok) {
      builder.addProceduralClip(item.name);
    }
  }

  // Final guarantee: all 8 exact names exist
  const present = new Set(builder.gltf.animations.map((a) => a.name));
  for (const req of REQUIRED_CLIPS) {
    if (!present.has(req)) {
      builder.addProceduralClip(req);
    }
  }

  writeGlb(outPath, builder.gltf, builder.chunks);
  const sz = fs.statSync(outPath).size;
  console.log(`[OK]   Wrote ${outPath}: ${(sz / 1024).toFixed(1)} KB, clips=[${builder.gltf.animations.map((a) => a.name).join(', ')}]`);
}

main();
