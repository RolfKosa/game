import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(PROJECT_DIR, 'src', 'assets');
const RAW_TEX_DIR = path.join(PROJECT_DIR, 'scripts', '_raw', 'textures');
const RAW_PORT_DIR = path.join(PROJECT_DIR, 'scripts', '_raw', 'portraits');
const RAW_MOD_DIR = path.join(PROJECT_DIR, 'scripts', '_raw', 'models');
const OUT_MOD_DIR = path.join(ROOT, 'models');

for (const d of [RAW_TEX_DIR, RAW_PORT_DIR, RAW_MOD_DIR, OUT_MOD_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

const FAL_RAW = process.env.FAL_API_KEY_RAW || '';
const FAL_PROXY = process.env.FAL_KEY || '';

if (!FAL_RAW && !FAL_PROXY) {
  console.error('No fal.ai API key found in environment.');
  process.exit(1);
}

function getAuthHeader(useBearer) {
  if (useBearer) return `Bearer ${FAL_PROXY}`;
  return `Key ${FAL_RAW || FAL_PROXY}`;
}

let preferBearer = !FAL_RAW;

async function falFetch(url, options = {}) {
  const send = async (bearer) => {
    const headers = new Headers(options.headers || {});
    headers.set('Authorization', getAuthHeader(bearer));
    return fetch(url, { ...options, headers });
  };
  let res = await send(preferBearer);
  if ((res.status === 401 || res.status === 403) && FAL_RAW && FAL_PROXY) {
    preferBearer = !preferBearer;
    res = await send(preferBearer);
  }
  return res;
}

const TEXTURES = [
  ['ground_grass_mud', 'Top-down seamless game terrain texture of muddy Eastern European autumn grass, damp brown soil, dry straw tufts, subtle clover, flat even overcast lighting, no shadows, photorealistic PBR albedo'],
  ['ground_field', 'Top-down seamless game terrain texture of plowed dark brown Eastern European farmland soil with muted dry autumn stubble rows, flat even overcast lighting, no directional shadows, photorealistic PBR albedo'],
  ['road_asphalt', 'Top-down seamless game texture of weathered cracked dark grey rural Eastern European asphalt road surface with fine gravel grit and slight tire wear, flat overcast lighting, no shadows, PBR albedo'],
  ['wall_eastern', 'Front-view flat seamless game texture of weathered Eastern European rural plaster and exposed old muted red brick facade with light rain grime, flat even overcast lighting, no shadows, PBR albedo'],
  ['roof_tiles', 'Top-down flat seamless game texture of weathered dark terracotta and mossy slate roof tiles in neat horizontal courses, flat even overcast lighting, no shadows, PBR albedo'],
];

const PORTRAITS = [
  ['rifle', 'Modern NATO infantry rifleman tactical head-and-shoulders portrait icon, olive helmet and goggles, gritty muted dark olive background, crisp silhouette, realistic digital painting'],
  ['mg', 'Modern military heavy machine gunner tactical portrait icon, helmet, ammo belt across shoulder, dark slate-olive backdrop, crisp silhouette, realistic military art'],
  ['at', 'Modern anti-tank infantry soldier portrait icon with shoulder-fired rocket launcher tube, tactical helmet, dark olive backdrop, crisp lighting, realistic military art'],
  ['recon', 'Modern reconnaissance drone operator soldier portrait icon holding FPV goggles, muted forest-olive backdrop, tactical realism'],
  ['engineer', 'Modern combat engineer sapper portrait icon wearing heavy tactical vest and radio headset, entrenching gear, muted dark olive backdrop'],
  ['medic', 'Modern combat field medic soldier portrait icon with white red-cross medical pouch and olive helmet, muted dark olive backdrop, realistic military art'],
  ['bradley', 'Modern NATO M2A3 Bradley tracked infantry fighting vehicle three-quarter icon view, olive-tan camouflage, dark muted slate-olive studio background, realistic military art'],
  ['leopard', 'Modern German Leopard 2A7V main battle tank three-quarter icon view, olive-drab NATO camouflage, dark muted slate-olive studio background, realistic military art'],
];

const MODELS = [
  ['leopard', 'Isolated single modern German Leopard 2A7V main battle tank in olive-drab matte paint, clean 3/4 isometric studio product render centered on a pure plain solid white background, sharp geometry, full vehicle visible, no ground shadow, no text'],
  ['bradley', 'Isolated single modern NATO M2A3 Bradley tracked infantry fighting vehicle with autocannon turret in muted olive-tan paint, clean 3/4 isometric studio render centered on a pure plain solid white background, full vehicle visible, no ground shadow, no text'],
  ['t90', 'Isolated single modern T-90M main battle tank with reactive armor and round turret in dark forest-green paint, clean 3/4 isometric studio render centered on a pure plain solid white background, full vehicle visible, no ground shadow, no text'],
  ['bmp3', 'Isolated single modern BMP-3 low-profile tracked infantry fighting vehicle in dark slate-green paint, clean 3/4 isometric studio render centered on a pure plain solid white background, full vehicle visible, no ground shadow, no text'],
  ['lorry', 'Isolated single modern military 6x6 cargo supply truck with olive canvas tarp bed, clean 3/4 isometric studio render centered on a pure plain solid white background, full vehicle visible, no ground shadow, no text'],
  ['digger', 'Isolated single heavy military yellow-olive tracked battlefield excavator digger with articulated boom arm, clean 3/4 isometric studio render centered on a pure plain solid white background, full vehicle visible, no ground shadow, no text'],
];

function validFile(fp, minBytes = 2000) {
  try {
    return fs.existsSync(fp) && fs.statSync(fp).size >= minBytes;
  } catch {
    return false;
  }
}

async function generateFluxImage(prompt, outPath, size = 'square') {
  if (validFile(outPath)) {
    console.log(`[SKIP] ${path.basename(outPath)}`);
    return outPath;
  }
  const res = await falFetch('https://fal.run/fal-ai/flux/schnell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      image_size: size,
      num_inference_steps: 4,
      output_format: 'jpeg',
      num_images: 1,
      enable_safety_checker: false,
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    console.error(`[FAIL] Flux ${path.basename(outPath)}: HTTP ${res.status} ${txt.slice(0, 200)}`);
    return null;
  }
  const json = await res.json();
  const imgUrl = json.images?.[0]?.url;
  if (!imgUrl) {
    console.error(`[FAIL] Flux ${path.basename(outPath)}: missing image URL`);
    return null;
  }
  const imgRes = await fetch(imgUrl);
  if (!imgRes.ok) {
    console.error(`[FAIL] Download ${path.basename(outPath)}: HTTP ${imgRes.status}`);
    return null;
  }
  const buf = Buffer.from(await imgRes.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  console.log(`[OK]   Image ${path.basename(outPath)}: ${buf.length} B (url cached)`);
  return imgUrl;
}

async function generateGlbModel([name, prompt]) {
  const glbPath = path.join(RAW_MOD_DIR, `${name}.glb`);
  if (validFile(glbPath, 15000)) {
    console.log(`[SKIP] Model ${name}.glb (${fs.statSync(glbPath).size} B)`);
    return true;
  }

  // Step 1: Generate clean isolated reference image on fal.media
  const refPath = path.join(RAW_MOD_DIR, `${name}_ref.jpg`);
  const refUrlRes = await falFetch('https://fal.run/fal-ai/flux/schnell', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      image_size: 'square_hd',
      num_inference_steps: 4,
      output_format: 'jpeg',
      num_images: 1,
      enable_safety_checker: false,
    }),
  });
  if (!refUrlRes.ok) {
    const txt = await refUrlRes.text().catch(() => '');
    console.error(`[FAIL] Model ref ${name}: HTTP ${refUrlRes.status} ${txt.slice(0, 200)}`);
    return false;
  }
  const refJson = await refUrlRes.json();
  const imageUrl = refJson.images?.[0]?.url;
  if (!imageUrl) {
    console.error(`[FAIL] Model ref ${name}: missing url`);
    return false;
  }
  try {
    const r = await fetch(imageUrl);
    if (r.ok) fs.writeFileSync(refPath, Buffer.from(await r.arrayBuffer()));
  } catch {
    // non-fatal
  }

  // Step 2: Submit to fal-ai/trellis queue
  const submitRes = await falFetch('https://queue.fal.run/fal-ai/trellis', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_url: imageUrl,
      texture_size: 512,
      mesh_simplify: 0.92,
      ss_guidance_strength: 7.5,
      ss_sampling_steps: 12,
      slat_guidance_strength: 3,
      slat_sampling_steps: 12,
    }),
  });
  if (!submitRes.ok) {
    const txt = await submitRes.text().catch(() => '');
    console.error(`[FAIL] Trellis submit ${name}: HTTP ${submitRes.status} ${txt.slice(0, 220)}`);
    return false;
  }
  const q = await submitRes.json();
  const statusUrl = q.status_url || `https://queue.fal.run/fal-ai/trellis/requests/${q.request_id}/status`;
  const responseUrl = q.response_url || `https://queue.fal.run/fal-ai/trellis/requests/${q.request_id}`;

  console.log(`[QUEUE] Trellis ${name} request=${q.request_id}`);
  const start = Date.now();
  while (Date.now() - start < 240000) {
    await new Promise((r) => setTimeout(r, 4000));
    const stRes = await falFetch(statusUrl);
    if (!stRes.ok) {
      console.warn(`[POLL] ${name} HTTP ${stRes.status}`);
      continue;
    }
    const st = await stRes.json();
    if (st.status === 'COMPLETED') {
      const doneRes = await falFetch(responseUrl);
      if (!doneRes.ok) {
        console.error(`[FAIL] Trellis response ${name}: HTTP ${doneRes.status}`);
        return false;
      }
      const result = await doneRes.json();
      const glbUrl = result.model_mesh?.url || result.mesh?.url || result.glb?.url;
      if (!glbUrl) {
        console.error(`[FAIL] Trellis ${name}: no GLB url in response keys=${Object.keys(result).join(',')}`);
        return false;
      }
      const dl = await fetch(glbUrl);
      if (!dl.ok) {
        console.error(`[FAIL] GLB download ${name}: HTTP ${dl.status}`);
        return false;
      }
      const buf = Buffer.from(await dl.arrayBuffer());
      fs.writeFileSync(glbPath, buf);
      console.log(`[OK]   GLB ${name}.glb: ${buf.length} B`);
      return true;
    }
    if (st.status === 'FAILED' || st.status === 'CANCELLED') {
      console.error(`[FAIL] Trellis ${name}: status=${st.status}`);
      return false;
    }
  }
  console.error(`[FAIL] Trellis ${name}: timed out`);
  return false;
}

async function runPool(items, worker, concurrency = 3) {
  let idx = 0;
  const out = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (idx < items.length) {
        const i = idx++;
        out[i] = await worker(items[i]);
      }
    })
  );
  return out;
}

async function main() {
  const mode = process.argv[2] || 'all';

  if (mode === 'all' || mode === 'images') {
    console.log('--- Generating 5 photoreal textures ---');
    const tRes = await runPool(
      TEXTURES,
      ([name, prompt]) => generateFluxImage(prompt, path.join(RAW_TEX_DIR, `${name}.jpg`), 'square_hd'),
      3
    );
    console.log(`Textures ok: ${tRes.filter(Boolean).length}/${TEXTURES.length}`);

    console.log('--- Generating 8 unit portraits ---');
    const pRes = await runPool(
      PORTRAITS,
      ([name, prompt]) => generateFluxImage(prompt, path.join(RAW_PORT_DIR, `${name}.jpg`), 'square'),
      3
    );
    console.log(`Portraits ok: ${pRes.filter(Boolean).length}/${PORTRAITS.length}`);
  }

  if (mode === 'all' || mode === 'models') {
    console.log('--- Generating 6 hero 3D GLB models (Flux -> Trellis) ---');
    const mRes = await runPool(MODELS, generateGlbModel, 3);
    console.log(`Models ok: ${mRes.filter(Boolean).length}/${MODELS.length}`);
  }
}

main().catch((err) => {
  console.error('Visual generation crashed:', err.message);
  process.exit(1);
});
