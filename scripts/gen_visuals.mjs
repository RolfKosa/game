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
  ['ground_grass_mud', 'Full-frame flat vertical photograph looking straight down at a mowed dry autumn lawn pasture, short muted olive-green and tan grass mixed with sparse damp brown soil, uniform fine blade texture filling the entire frame edge to edge, soft cloudy overcast daylight, even exposure'],
  ['ground_field', 'Full-frame flat vertical photograph looking straight down at damp dark brown soil and crushed dry autumn dirt in a flat harvested farm field, fine crumbly earth and tiny bits of straw filling the entire frame edge to edge, soft cloudy overcast daylight, flat even exposure'],
  ['road_asphalt', 'Full-frame flat vertical photograph looking straight down at a continuous smooth dark grey asphalt highway tarmac surface, tiny uniform fine crushed black basalt gravel aggregate filling the entire frame edge to edge, matte weathered road bitumen, soft cloudy overcast daylight, even exposure'],
  ['wall_eastern', 'Full-frame flat vertical photograph of weathered warm off-white painted concrete stucco wall surface, fine sandy plaster grit and subtle age patina filling the entire frame edge to edge, soft cloudy overcast daylight, flat even exposure'],
  ['roof_tiles', 'Full-frame flat vertical photograph of weathered dark charcoal-slate and muted russet European clay roof shingles in straight regular horizontal courses filling the entire frame edge to edge, faint moss patina, soft cloudy overcast daylight, flat even exposure'],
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

const PROPS = [
  ['wrecked_car', 'Isolated single abandoned weathered Eastern European sedan car with faded dusty blue-grey paint and dented hood, clean 3/4 isometric studio product render centered on a pure plain solid white background, full car visible, no ground shadow, no text'],
  ['field_generator', 'Isolated single olive-drab military diesel field power generator on heavy steel skid frame with exhaust pipe and control box, clean 3/4 isometric studio product render centered on a pure plain solid white background, full generator visible, no ground shadow, no text'],
  ['farm_tractor', 'Isolated single weathered old Eastern European agricultural farm tractor in muted faded blue-rust paint with large rear wheels, clean 3/4 isometric studio product render centered on a pure plain solid white background, full tractor visible, no ground shadow, no text'],
];

function validFile(fp, minBytes = 2000) {
  try {
    return fs.existsSync(fp) && fs.statSync(fp).size >= minBytes;
  } catch {
    return false;
  }
}

async function generateFluxImage(prompt, outPath, size = 'square', opts = {}) {
  const { force = false, preferDev = false } = opts;
  if (!force && validFile(outPath)) {
    console.log(`[SKIP] ${path.basename(outPath)}`);
    return outPath;
  }
  const endpoints = preferDev
    ? [
        {
          url: 'https://fal.run/fal-ai/flux/dev',
          body: { prompt, image_size: size, num_inference_steps: 28, guidance_scale: 3.5, output_format: 'jpeg', num_images: 1, enable_safety_checker: false },
        },
        {
          url: 'https://fal.run/fal-ai/flux/schnell',
          body: { prompt, image_size: size, num_inference_steps: 4, output_format: 'jpeg', num_images: 1, enable_safety_checker: false },
        },
      ]
    : [
        {
          url: 'https://fal.run/fal-ai/flux/schnell',
          body: { prompt, image_size: size, num_inference_steps: 4, output_format: 'jpeg', num_images: 1, enable_safety_checker: false },
        },
      ];

  let imgUrl = null;
  let usedEndpoint = '';
  for (const ep of endpoints) {
    const res = await falFetch(ep.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ep.body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.warn(`[WARN] ${ep.url} ${path.basename(outPath)}: HTTP ${res.status} ${txt.slice(0, 200)}`);
      continue;
    }
    const json = await res.json();
    if (json.images?.[0]?.url) {
      imgUrl = json.images[0].url;
      usedEndpoint = ep.url.split('/').pop();
      break;
    }
    console.warn(`[WARN] ${ep.url} ${path.basename(outPath)}: missing image URL`);
  }
  if (!imgUrl) {
    console.error(`[FAIL] Flux ${path.basename(outPath)}: all endpoints failed`);
    return null;
  }
  const imgRes = await fetch(imgUrl);
  if (!imgRes.ok) {
    console.error(`[FAIL] Download ${path.basename(outPath)}: HTTP ${imgRes.status}`);
    return null;
  }
  const buf = Buffer.from(await imgRes.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  console.log(`[OK]   Image ${path.basename(outPath)} (${usedEndpoint}): ${buf.length} B`);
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

async function generatePropGlb([name, prompt]) {
  const glbPath = path.join(RAW_MOD_DIR, `${name}.glb`);
  if (validFile(glbPath, 10000)) {
    console.log(`[SKIP] Prop ${name}.glb (${fs.statSync(glbPath).size} B)`);
    return true;
  }

  // Step 1: Generate clean isolated reference image via Flux dev (fallback schnell)
  const refPath = path.join(RAW_MOD_DIR, `${name}_ref.jpg`);
  const imageUrl = await generateFluxImage(prompt, refPath, 'square_hd', { force: true, preferDev: true });
  if (!imageUrl) {
    console.error(`[FAIL] Prop ref ${name}: image generation failed`);
    return false;
  }

  // Step 2: Convert image -> low-poly PBR GLB via fal.ai fallback chain
  const providers = [
    {
      name: 'tripo3d/p2',
      url: 'https://queue.fal.run/tripo3d/p2/image-to-3d',
      body: { image_url: imageUrl, face_limit: 2200, texture: true, pbr: true, texture_quality: 'standard' },
    },
    {
      name: 'tripo3d/v2.5',
      url: 'https://queue.fal.run/tripo3d/tripo/v2.5/image-to-3d',
      body: { image_url: imageUrl, face_limit: 2200, pbr: true },
    },
    {
      name: 'fal-ai/trellis',
      url: 'https://queue.fal.run/fal-ai/trellis',
      body: { image_url: imageUrl, texture_size: 512, mesh_simplify: 0.96, ss_sampling_steps: 12, slat_sampling_steps: 12 },
    },
  ];

  for (const prov of providers) {
    console.log(`[TRY]  ${prov.name} -> ${name}.glb`);
    const submitRes = await falFetch(prov.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prov.body),
    });
    if (!submitRes.ok) {
      const txt = await submitRes.text().catch(() => '');
      console.warn(`[WARN] ${prov.name} submit ${name}: HTTP ${submitRes.status} ${txt.slice(0, 220)}`);
      continue;
    }
    const q = await submitRes.json();
    const statusUrl = q.status_url || `${prov.url}/requests/${q.request_id}/status`;
    const responseUrl = q.response_url || `${prov.url}/requests/${q.request_id}`;
    console.log(`[QUEUE] ${prov.name} ${name} request=${q.request_id}`);

    const start = Date.now();
    let failed = false;
    while (Date.now() - start < 240000) {
      await new Promise((r) => setTimeout(r, 4000));
      const stRes = await falFetch(statusUrl);
      if (!stRes.ok) {
        console.warn(`[POLL] ${prov.name} ${name} HTTP ${stRes.status}`);
        continue;
      }
      const st = await stRes.json();
      if (st.status === 'COMPLETED') {
        const doneRes = await falFetch(responseUrl);
        if (!doneRes.ok) {
          console.warn(`[WARN] ${prov.name} response ${name}: HTTP ${doneRes.status}`);
          failed = true;
          break;
        }
        const result = await doneRes.json();
        const glbUrl =
          result.pbr_model?.url ||
          result.model_mesh?.url ||
          result.model_glb?.url ||
          result.mesh?.url ||
          result.glb?.url ||
          result.model_urls?.glb?.url;
        if (!glbUrl) {
          console.warn(`[WARN] ${prov.name} ${name}: no GLB url in keys=${Object.keys(result).join(',')}`);
          failed = true;
          break;
        }
        const dl = await fetch(glbUrl);
        if (!dl.ok) {
          console.warn(`[WARN] GLB download ${name}: HTTP ${dl.status}`);
          failed = true;
          break;
        }
        const buf = Buffer.from(await dl.arrayBuffer());
        fs.writeFileSync(glbPath, buf);
        console.log(`[OK]   Prop GLB ${name}.glb via ${prov.name}: ${buf.length} B`);
        return true;
      }
      if (st.status === 'FAILED' || st.status === 'CANCELLED') {
        console.warn(`[WARN] ${prov.name} ${name}: status=${st.status}`);
        failed = true;
        break;
      }
    }
    if (!failed) {
      console.warn(`[WARN] ${prov.name} ${name}: timed out`);
    }
  }
  console.error(`[FAIL] All 3D providers failed for prop ${name}`);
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
  const args = process.argv.slice(2);
  const mode = args.find((a) => !a.startsWith('--')) || 'all';
  const forceTextures = args.includes('--force-textures');

  if (mode === 'all' || mode === 'images' || mode === 'textures') {
    console.log('--- Generating 5 photoreal textures ---');
    const tRes = await runPool(
      TEXTURES,
      ([name, prompt]) =>
        generateFluxImage(prompt, path.join(RAW_TEX_DIR, `${name}.jpg`), 'square_hd', {
          force: forceTextures,
          preferDev: true,
        }),
      3
    );
    console.log(`Textures ok: ${tRes.filter(Boolean).length}/${TEXTURES.length}`);
  }

  if (mode === 'all' || mode === 'images') {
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

  if (mode === 'all' || mode === 'props') {
    console.log('--- Generating 3 low-poly PBR battlefield prop GLBs (Flux -> Tripo/Trellis) ---');
    const prRes = await runPool(PROPS, generatePropGlb, 3);
    console.log(`Props ok: ${prRes.filter(Boolean).length}/${PROPS.length}`);
  }
}

main().catch((err) => {
  console.error('Visual generation crashed:', err.message);
  process.exit(1);
});
