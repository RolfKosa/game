import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW_DIR = path.join(PROJECT_DIR, 'scripts', '_raw', 'aaa');
const OUT_MOD_DIR = path.join(PROJECT_DIR, 'src', 'assets', 'models');
const OUT_TEX_DIR = path.join(PROJECT_DIR, 'src', 'assets', 'textures');

for (const d of [RAW_DIR, OUT_MOD_DIR, OUT_TEX_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

const FAL_RAW = process.env.FAL_API_KEY_RAW || '';
const FAL_PROXY = process.env.FAL_KEY || '';

if (!FAL_RAW && !FAL_PROXY) {
  console.error('No fal.ai API key found in environment ($FAL_API_KEY_RAW / $FAL_KEY).');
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

function validFile(fp, minBytes = 2000) {
  try {
    return fs.existsSync(fp) && fs.statSync(fp).size >= minBytes;
  } catch {
    return false;
  }
}

function fileToDataUri(fp, mimeType) {
  const b64 = fs.readFileSync(fp).toString('base64');
  return `data:${mimeType};base64,${b64}`;
}

// ---------------------------------------------------------------------------
// Asset definitions
// ---------------------------------------------------------------------------

const SOLDIERS = [
  {
    name: 'soldier_west',
    prompt:
      'Full-body front-facing orthographic studio character render of a single modern NATO infantry soldier standing straight in a strict symmetrical A-pose, centered head to boots with generous pure white margin above helmet and below boots, arms straight angled outward at 35 degrees away from torso, empty relaxed open hands clear of hips, legs straight and boots flat hip-width apart facing forward, wearing MultiCam camouflage combat uniform, olive-drab OPS-CORE ballistic helmet with tactical headset and dark goggles strapped on helmet, olive plate carrier vest with magazine pouches and radio pouch, knee pads, brown combat boots, realistic matte PBR materials, neutral flat diffused overcast studio lighting with no harsh shadows, pure solid #FFFFFF white background, no weapon, no rifle, no sling, no text, no ground plane, no shadow',
  },
  {
    name: 'soldier_east',
    prompt:
      'Full-body front-facing orthographic studio character render of a single modern Eastern European tactical infantry soldier standing straight in a strict symmetrical A-pose, centered head to boots with generous pure white margin above helmet and below boots, arms straight angled outward at 35 degrees away from torso, empty relaxed open hands clear of hips, legs straight and boots flat hip-width apart facing forward, wearing dark green EMR digital flora camouflage combat uniform, matte dark olive 6B47 ballistic helmet with dark visor goggles, Ratnik 6B45 armor vest with magazine pouches and compact dark green assault pack on back, dark charcoal combat boots, realistic matte PBR materials, neutral flat diffused overcast studio lighting with no harsh shadows, pure solid #FFFFFF white background, no weapon, no rifle, no sling, no text, no ground plane, no shadow',
  },
];

// Meshy biped animation action IDs verified from https://docs.meshy.ai/en/api/animation-library
// Max 10 distinct IDs per request.
const SOLDIER_ACTION_IDS = [
  0,   // Idle
  89,  // Combat_Stance
  689, // Walk_Fight_Forward_inplace
  654, // Rifle_Charge_inplace
  165, // Kneeling_Reload
  616, // Cautious_Crouch_Walk_Forward_inplace
  690, // Walk_Forward_While_Shooting_inplace
  622, // Crawl_Backward_inplace (time-reversed to Crawl Forward in merge_glb_animations.mjs)
  168, // Prone_Reload
  183, // Shot_and_Fall_Backward
];

const SOLDIER_ACTION_MAP = {
  0: 'Idle',
  89: 'CombatStance',
  689: 'Walk',
  654: 'Run',
  165: 'CrouchIdleSource',
  616: 'CrouchWalk',
  690: 'AimFire',
  622: 'ProneCrawlBack',
  168: 'ProneReload',
  183: 'Death',
};

const BUILDINGS = [
  {
    name: 'hq',
    polycount: 4200,
    prompt:
      'Isolated single fortified tactical military command bunker headquarters building, reinforced grey concrete blast walls, stacked tan sandbag parapets along roof perimeter, heavy dark armored steel blast entrance door, short communications antenna masts bolted at rear edge, clean flat reinforced concrete roof deck section designed for a defense turret mount, clean 3/4 isometric architectural game-asset studio render centered with generous white margin on a pure plain solid #FFFFFF white background, matte weathered PBR concrete and sandbag materials, neutral overcast lighting, no ground slab, no ground shadow, no trees, no people, no text',
  },
  {
    name: 'factory',
    polycount: 4600,
    prompt:
      'Isolated single rugged military armored vehicle maintenance hangar motor pool workshop building, weathered corrugated olive-grey steel siding and sloped industrial metal roof, two wide open dark steel vehicle bay doors revealing shallow shaded workshop interior, sturdy yellow-olive gantry crane frame at bay opening, oil drums and spare armor track pallets stacked tightly against side wall, clean 3/4 isometric architectural game-asset studio render centered with generous white margin on a pure plain solid #FFFFFF white background, matte weathered PBR metal materials, neutral overcast lighting, no ground slab, no ground shadow, no vehicles, no trees, no text',
  },
  {
    name: 'barracks',
    polycount: 3800,
    prompt:
      'Isolated single modular military troop billet barracks building, olive-drab prefab steel and dark timber walls with small reinforced armored windows, low stacked sandbag perimeter hugging the lower wall, draped tactical olive camouflage netting awning over front entrance doorway, neatly stacked wooden military equipment crates against side wall, sloped corrugated metal roof, clean 3/4 isometric architectural game-asset studio render centered with generous white margin on a pure plain solid #FFFFFF white background, matte weathered PBR materials, neutral overcast lighting, no ground slab, no ground shadow, no trees, no people, no text',
  },
  {
    name: 'research',
    polycount: 4400,
    prompt:
      'Isolated single tactical electronic warfare and drone command center complex built from two joined weathered olive-grey corrugated ISO shipping containers with external dark steel roof ladder, compact antenna farm of short stub masts on one corner and a clear flat square metal roof mounting plinth for a radar dish, side AC unit box and armored cable conduit, clean 3/4 isometric architectural game-asset studio render centered with generous white margin on a pure plain solid #FFFFFF white background, matte weathered PBR metal materials, neutral overcast lighting, no ground slab, no ground shadow, no trees, no people, no text',
  },
  {
    name: 'medic_tent',
    polycount: 3800,
    prompt:
      'Isolated single military field hospital medical tent complex, rugged olive-drab arched canvas frame tent with tension ribs and reinforced seams, prominent clean crisp white square medical panel displaying a bold red cross emblem on both the arched roof and side canvas wall, open sheltered front ambulance canopy bay with wooden duckboard floor, stacked white-and-olive medical supply cases at entrance, clean 3/4 isometric architectural game-asset studio render centered with generous white margin on a pure plain solid #FFFFFF white background, matte PBR canvas materials, neutral overcast lighting, no ground slab, no ground shadow, no vehicles, no people, no text',
  },
  {
    name: 'fob',
    polycount: 4200,
    prompt:
      'Isolated single fortified forward operating base Hesco-bastion command post, compact square compound enclosed by tan wire-mesh Hesco sand-filled bastion walls, low central reinforced heavy timber log and sandbag fighting bunker with narrow horizontal firing slit and sandbagged corrugated iron roof, small attached wooden pallet deck holding olive ammo crates and fuel jerrycans inside the corner, clean 3/4 isometric architectural game-asset studio render centered with generous white margin on a pure plain solid #FFFFFF white background, matte weathered PBR timber sandbag and steel materials, neutral overcast lighting, no ground slab, no ground shadow, no trees, no people, no text',
  },
];

const TEXTURES = [
  [
    'ground_grass_mud',
    'Full-frame flat vertical top-down orthographic photograph looking straight down at a European autumn meadow pasture, dense short muted olive-green and warm tan grass blades blended evenly with patches of damp dark brown soil, uniform fine micro-detail filling the entire frame edge to edge, soft flat overcast daylight, zero shadows, zero horizon, seamless game albedo texture',
  ],
  [
    'ground_field',
    'Full-frame flat vertical top-down orthographic photograph looking straight down at harvested damp dark brown agricultural farm soil, fine crumbly loam earth, tiny dry straw fragments and subtle furrow grit distributed evenly edge to edge, soft flat overcast daylight, zero harsh shadows, seamless game albedo texture',
  ],
  [
    'road_asphalt',
    'Full-frame flat vertical top-down orthographic photograph looking straight down at weathered dark charcoal-grey asphalt tarmac road surface, fine uniform crushed basalt stone aggregate and subtle matte bitumen wear filling the entire frame edge to edge, no painted lines, soft flat overcast daylight, zero shadows, seamless game albedo texture',
  ],
  [
    'wall_eastern',
    'Full-frame flat vertical orthographic photograph of weathered Eastern European warm off-white painted concrete stucco wall plaster, fine sandy cement grit, subtle damp patina and hairline aging evenly filling the entire frame edge to edge, no windows, no doors, soft flat overcast daylight, seamless game albedo texture',
  ],
  [
    'roof_tiles',
    'Full-frame flat vertical orthographic photograph of weathered European clay roof tiles in straight uniform horizontal overlapping courses, muted dark charcoal-slate and dusty russet terracotta tones with subtle faint moss patina filling the entire frame edge to edge, soft flat overcast daylight, zero harsh shadows, seamless game albedo texture',
  ],
  [
    'ground_forest',
    'Full-frame flat vertical top-down orthographic photograph looking straight down at temperate European forest floor, dark damp humus soil covered evenly with fallen dry brown pine needles, broken oak leaves, small twigs and sparse dark moss filling the entire frame edge to edge, soft flat overcast daylight, zero harsh shadows, seamless game albedo texture',
  ],
  [
    'ground_gravel',
    'Full-frame flat vertical top-down orthographic photograph looking straight down at compacted crushed grey-tan limestone road gravel yard surface, dense uniform angular small stones and pale dusty grit filling the entire frame edge to edge, soft flat overcast daylight, zero harsh shadows, seamless game albedo texture',
  ],
  [
    'wall_brick',
    'Full-frame flat vertical orthographic photograph of weathered Eastern European red-brown clay brick masonry wall in straight regular horizontal running bond courses, muted aged terracotta bricks with recessed dusty grey lime mortar joints filling the entire frame edge to edge, no windows, soft flat overcast daylight, seamless game albedo texture',
  ],
  [
    'wall_timber',
    'Full-frame flat vertical orthographic photograph of weathered dark brown rough-sawn horizontal interlocking timber log and plank wall cladding, visible natural wood grain, faint grey age patina and tight straight horizontal seams filling the entire frame edge to edge, soft flat overcast daylight, zero harsh shadows, seamless game albedo texture',
  ],
  [
    'cobblestone',
    'Full-frame flat vertical top-down orthographic photograph looking straight down at weathered Eastern European square granite cobblestone paving, muted grey and warm taupe hand-cut stone setts arranged in regular tight rows with dark sandy soil mortar joints filling the entire frame edge to edge, soft flat overcast daylight, zero harsh shadows, seamless game albedo texture',
  ],
];

const FOLIAGE_ATLASES = [
  [
    'leaf_oak',
    'Botanical cutout foliage sprite card showing one lush European oak tree branch cluster of dense lobed olive-green and forest-green oak leaves attached to slender dark brown twigs fanning naturally around center, completely isolated with wide empty margins on all four sides, resting on a perfectly flat uniform pure solid #FF00FF bright magenta chroma key background, zero shadow, zero gradient, zero magenta reflection on leaves, crisp sharp leaf silhouettes, flat diffused overcast studio lighting, high-detail game alpha atlas',
  ],
  [
    'leaf_birch',
    'Botanical cutout foliage sprite card showing one delicate European silver birch branch spray with small diamond-shaped serrated lime-olive and muted golden-green leaves on fine dark twigs fanning softly around center, completely isolated with wide empty margins on all four sides, resting on a perfectly flat uniform pure solid #FF00FF bright magenta chroma key background, zero shadow, zero gradient, zero magenta reflection on leaves, crisp sharp leaf silhouettes, flat diffused overcast studio lighting, high-detail game alpha atlas',
  ],
  [
    'leaf_spruce',
    'Botanical cutout foliage sprite card showing one dense Norway spruce evergreen conifer bough branchlet fanning outward with layered dark blue-green and deep pine-green needle tufts along a brown central woody twig, completely isolated with wide empty margins on all four sides, resting on a perfectly flat uniform pure solid #FF00FF bright magenta chroma key background, zero shadow, zero gradient, zero magenta reflection on needles, crisp sharp needle silhouettes, flat diffused overcast studio lighting, high-detail game alpha atlas',
  ],
  [
    'grass_tuft',
    'Botanical cutout foliage sprite card showing one single dense wild European meadow grass tuft clump of tall slender muted olive-green and warm dry tan grass blades radiating upright from a tight narrow base at bottom center, completely isolated with wide empty margins on left right and top, resting on a perfectly flat uniform pure solid #FF00FF bright magenta chroma key background, zero shadow, zero gradient, zero magenta reflection on blades, crisp sharp blade tips, flat diffused overcast lighting, game grass billboard alpha atlas',
  ],
];

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function runPool(items, worker, concurrency = 3) {
  let idx = 0;
  const out = new Array(items.length);
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (idx < items.length) {
        const i = idx++;
        out[i] = await worker(items[i], i);
      }
    })
  );
  return out;
}

async function generateFluxImage(prompt, outPath, { size = 'square_hd', format = 'jpeg', force = false } = {}) {
  const urlCachePath = `${outPath}.url`;
  if (!force && validFile(outPath, 4000)) {
    const cachedUrl = fs.existsSync(urlCachePath) ? fs.readFileSync(urlCachePath, 'utf8').trim() : '';
    console.log(`[SKIP] ${path.basename(outPath)}`);
    return { path: outPath, url: cachedUrl || null };
  }

  const endpoints = [
    {
      name: 'flux/dev',
      url: 'https://fal.run/fal-ai/flux/dev',
      body: {
        prompt,
        image_size: size,
        num_inference_steps: 28,
        guidance_scale: 3.5,
        output_format: format,
        num_images: 1,
        enable_safety_checker: false,
      },
    },
    {
      name: 'flux/schnell',
      url: 'https://fal.run/fal-ai/flux/schnell',
      body: {
        prompt,
        image_size: size,
        num_inference_steps: 4,
        output_format: format,
        num_images: 1,
        enable_safety_checker: false,
      },
    },
  ];

  for (const ep of endpoints) {
    const res = await falFetch(ep.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ep.body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.warn(`[WARN] ${ep.name} ${path.basename(outPath)}: HTTP ${res.status} ${txt.slice(0, 260)}`);
      continue;
    }
    const json = await res.json();
    const imgUrl = json.images?.[0]?.url;
    if (!imgUrl) {
      console.warn(`[WARN] ${ep.name} ${path.basename(outPath)}: missing image URL`);
      continue;
    }
    const dl = await fetch(imgUrl);
    if (!dl.ok) {
      console.warn(`[WARN] Download ${path.basename(outPath)}: HTTP ${dl.status}`);
      continue;
    }
    const buf = Buffer.from(await dl.arrayBuffer());
    fs.writeFileSync(outPath, buf);
    fs.writeFileSync(urlCachePath, imgUrl, 'utf8');
    console.log(`[OK]   ${path.basename(outPath)} (${ep.name}): ${(buf.length / 1024).toFixed(1)} KB`);
    return { path: outPath, url: imgUrl };
  }
  throw new Error(`Flux generation failed for ${path.basename(outPath)}`);
}

async function submitAndPoll(endpointUrl, body, label, timeoutMs = 480000) {
  console.log(`[SUBMIT] ${label} -> ${endpointUrl}`);
  const submitRes = await falFetch(endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!submitRes.ok) {
    const txt = await submitRes.text().catch(() => '');
    const err = new Error(`SUBMIT ${label} HTTP ${submitRes.status}: ${txt.slice(0, 400)}`);
    err.status = submitRes.status;
    throw err;
  }
  const q = await submitRes.json();
  const statusUrl = q.status_url || `${endpointUrl}/requests/${q.request_id}/status`;
  const responseUrl = q.response_url || `${endpointUrl}/requests/${q.request_id}`;
  console.log(`[QUEUE]  ${label} request=${q.request_id}`);

  const start = Date.now();
  let lastLog = 0;
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 5000));
    const stRes = await falFetch(statusUrl);
    if (!stRes.ok) {
      const txt = await stRes.text().catch(() => '');
      console.warn(`[POLL]   ${label} HTTP ${stRes.status}: ${txt.slice(0, 180)}`);
      continue;
    }
    const st = await stRes.json();
    const elapsed = Math.round((Date.now() - start) / 1000);
    if (elapsed - lastLog >= 25 || st.status === 'COMPLETED' || st.status === 'FAILED' || st.status === 'CANCELLED') {
      console.log(`[STATUS] ${label} ${st.status} (${elapsed}s)`);
      lastLog = elapsed;
    }
    if (st.status === 'COMPLETED') {
      const doneRes = await falFetch(responseUrl);
      if (!doneRes.ok) {
        const txt = await doneRes.text().catch(() => '');
        throw new Error(`RESPONSE ${label} HTTP ${doneRes.status}: ${txt.slice(0, 400)}`);
      }
      return await doneRes.json();
    }
    if (st.status === 'FAILED' || st.status === 'CANCELLED') {
      throw new Error(`JOB ${label} ended with status=${st.status}: ${JSON.stringify(st).slice(0, 350)}`);
    }
  }
  throw new Error(`JOB ${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
}

async function downloadFile(url, outPath, minBytes = 10000) {
  if (!url) throw new Error(`Missing download URL for ${path.basename(outPath)}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download ${path.basename(outPath)} HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < minBytes) throw new Error(`Downloaded ${path.basename(outPath)} too small (${buf.length} B)`);
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

function getImageInputUrl(refPath, mimeType = 'image/jpeg') {
  const urlCache = `${refPath}.url`;
  if (fs.existsSync(urlCache)) {
    const u = fs.readFileSync(urlCache, 'utf8').trim();
    if (u.startsWith('https://')) return u;
  }
  return fileToDataUri(refPath, mimeType);
}

// ---------------------------------------------------------------------------
// Pipeline stages
// ---------------------------------------------------------------------------

async function stageImages(force = false) {
  console.log('\n=== STAGE: Generating Flux dev concept renders, textures, and foliage atlases ===');
  const jobs = [];
  for (const s of SOLDIERS) {
    jobs.push(() =>
      generateFluxImage(s.prompt, path.join(RAW_DIR, `${s.name}_ref.jpg`), {
        size: 'square_hd',
        format: 'jpeg',
        force,
      })
    );
  }
  for (const b of BUILDINGS) {
    jobs.push(() =>
      generateFluxImage(b.prompt, path.join(RAW_DIR, `building_${b.name}_ref.jpg`), {
        size: 'square_hd',
        format: 'jpeg',
        force,
      })
    );
  }
  for (const [name, prompt] of TEXTURES) {
    jobs.push(() =>
      generateFluxImage(prompt, path.join(RAW_DIR, `tex_${name}.jpg`), {
        size: 'square_hd',
        format: 'jpeg',
        force,
      })
    );
  }
  for (const [name, prompt] of FOLIAGE_ATLASES) {
    jobs.push(() =>
      generateFluxImage(prompt, path.join(RAW_DIR, `atlas_${name}.png`), {
        size: 'square_hd',
        format: 'png',
        force,
      })
    );
  }
  await runPool(jobs, (fn) => fn(), 4);
  console.log('[DONE] All image generations finished.');
}

async function generate3dAsset({ refPath, outGlbPath, label, polycount, poseMode = '', useTripoFirst = false }) {
  const urlCachePath = `${outGlbPath}.url`;
  if (validFile(outGlbPath, 20000)) {
    console.log(`[SKIP] ${path.basename(outGlbPath)} (${(fs.statSync(outGlbPath).size / 1024).toFixed(1)} KB)`);
    return { path: outGlbPath, url: fs.existsSync(urlCachePath) ? fs.readFileSync(urlCachePath, 'utf8').trim() : null };
  }
  if (!validFile(refPath, 4000)) {
    throw new Error(`Missing reference image ${refPath}; run images stage first.`);
  }
  const imageUrl = getImageInputUrl(refPath, 'image/jpeg');

  const meshyProvider = {
    name: 'fal-ai/meshy/v6/image-to-3d',
    url: 'https://queue.fal.run/fal-ai/meshy/v6/image-to-3d',
    body: {
      image_url: imageUrl,
      model_type: 'standard',
      topology: 'triangle',
      target_polycount: polycount,
      symmetry_mode: poseMode ? 'on' : 'auto',
      should_remesh: true,
      should_texture: true,
      enable_pbr: true,
      pose_mode: poseMode,
      enable_safety_checker: false,
    },
  };
  const tripoP2Provider = {
    name: 'tripo3d/p2/image-to-3d',
    url: 'https://queue.fal.run/tripo3d/p2/image-to-3d',
    body: {
      image_url: imageUrl,
      face_limit: polycount,
      texture: true,
      pbr: true,
      texture_quality: 'standard',
    },
  };
  const tripoV25Provider = {
    name: 'fal-ai/tripo3d/tripo/v2.5/image-to-3d',
    url: 'https://queue.fal.run/fal-ai/tripo3d/tripo/v2.5/image-to-3d',
    body: {
      image_url: imageUrl,
      face_limit: polycount,
      pbr: true,
    },
  };

  const chain = useTripoFirst
    ? [tripoP2Provider, meshyProvider, tripoV25Provider]
    : [meshyProvider, tripoV25Provider, tripoP2Provider];

  let lastErr = null;
  for (const prov of chain) {
    try {
      const result = await submitAndPoll(prov.url, prov.body, `${label}:${prov.name}`, 600000);
      fs.writeFileSync(`${outGlbPath}.meta.json`, JSON.stringify({ provider: prov.name, result }, null, 2));
      const glbUrl =
        result.model_glb?.url ||
        result.pbr_model?.url ||
        result.model_urls?.glb?.url ||
        result.model_mesh?.url ||
        result.glb?.url;
      if (!glbUrl) {
        throw new Error(`No GLB URL in ${prov.name} response keys=${Object.keys(result).join(',')}`);
      }
      const bytes = await downloadFile(glbUrl, outGlbPath, 20000);
      fs.writeFileSync(urlCachePath, glbUrl, 'utf8');
      console.log(`[OK]   ${path.basename(outGlbPath)} via ${prov.name}: ${(bytes / 1024).toFixed(1)} KB`);
      return { path: outGlbPath, url: glbUrl };
    } catch (err) {
      lastErr = err;
      console.warn(`[WARN] ${label} failed on ${prov.name}: ${err.message}`);
    }
  }
  throw lastErr || new Error(`All 3D providers failed for ${label}`);
}

async function stageSoldiers3d() {
  console.log('\n=== STAGE: Generating 2 base A-pose PBR soldier GLBs (Meshy v6) ===');
  await runPool(
    SOLDIERS,
    (s) =>
      generate3dAsset({
        refPath: path.join(RAW_DIR, `${s.name}_ref.jpg`),
        outGlbPath: path.join(RAW_DIR, `${s.name}_base.glb`),
        label: s.name,
        polycount: 2800,
        poseMode: 'a-pose',
        useTripoFirst: false,
      }),
    2
  );
}

async function rigSoldier(s) {
  const baseGlbPath = path.join(RAW_DIR, `${s.name}_base.glb`);
  const baseUrlPath = `${baseGlbPath}.url`;
  const rigMetaPath = path.join(RAW_DIR, `${s.name}_rig.meta.json`);
  const rigDir = path.join(RAW_DIR, `${s.name}_clips`);
  fs.mkdirSync(rigDir, { recursive: true });

  let rigResult = null;
  if (fs.existsSync(rigMetaPath)) {
    rigResult = JSON.parse(fs.readFileSync(rigMetaPath, 'utf8'));
    console.log(`[SKIP] Rig metadata cached for ${s.name}`);
  } else {
    if (!validFile(baseGlbPath, 20000)) {
      throw new Error(`Missing base soldier GLB: ${baseGlbPath}`);
    }
    const modelUrl =
      fs.existsSync(baseUrlPath) && fs.readFileSync(baseUrlPath, 'utf8').trim().startsWith('https://')
        ? fs.readFileSync(baseUrlPath, 'utf8').trim()
        : fileToDataUri(baseGlbPath, 'model/gltf-binary');

    const body = {
      model_url: modelUrl,
      height_meters: 1.8,
      skeleton_template: 'mixamo',
      include_fingers: false,
      animation_action_ids: SOLDIER_ACTION_IDS,
      enable_safety_checker: false,
    };
    rigResult = await submitAndPoll(
      'https://queue.fal.run/fal-ai/meshy/rigging/multi-animation',
      body,
      `${s.name}:meshy-rig-multi`,
      600000
    );
    fs.writeFileSync(rigMetaPath, JSON.stringify(rigResult, null, 2));
  }

  // Download rigged base mesh + basic animations + requested clips
  if (rigResult.rigged_character_glb?.url) {
    const p = path.join(rigDir, 'rigged_base.glb');
    if (!validFile(p, 20000)) {
      const sz = await downloadFile(rigResult.rigged_character_glb.url, p, 20000);
      console.log(`[OK]   ${s.name}/rigged_base.glb: ${(sz / 1024).toFixed(1)} KB`);
    }
  }
  if (rigResult.basic_animations?.walking_glb?.url) {
    const p = path.join(rigDir, 'basic_walk.glb');
    if (!validFile(p, 10000)) {
      const sz = await downloadFile(rigResult.basic_animations.walking_glb.url, p, 10000);
      console.log(`[OK]   ${s.name}/basic_walk.glb: ${(sz / 1024).toFixed(1)} KB`);
    }
  }
  if (rigResult.basic_animations?.running_glb?.url) {
    const p = path.join(rigDir, 'basic_run.glb');
    if (!validFile(p, 10000)) {
      const sz = await downloadFile(rigResult.basic_animations.running_glb.url, p, 10000);
      console.log(`[OK]   ${s.name}/basic_run.glb: ${(sz / 1024).toFixed(1)} KB`);
    }
  }
  const clips = Array.isArray(rigResult.animations) ? rigResult.animations : [];
  for (const clip of clips) {
    const url = clip.animation_glb?.url;
    const aid = clip.action_id;
    const clipLabel = SOLDIER_ACTION_MAP[aid] || `action_${aid}`;
    if (!url) {
      console.warn(`[WARN] ${s.name} action_id=${aid} (${clipLabel}) missing animation_glb URL`);
      continue;
    }
    const p = path.join(rigDir, `${aid}_${clipLabel}.glb`);
    if (!validFile(p, 10000)) {
      const sz = await downloadFile(url, p, 10000);
      console.log(`[OK]   ${s.name}/${aid}_${clipLabel}.glb: ${(sz / 1024).toFixed(1)} KB`);
    }
  }
  console.log(`[DONE] Rigging + clip downloads complete for ${s.name} (${clips.length} action clips).`);
}

async function stageSoldiersRig() {
  console.log('\n=== STAGE: Auto-rigging & multi-animation (Meshy Mixamo skeleton) ===');
  await runPool(SOLDIERS, rigSoldier, 2);
}

async function stageBuildings3d() {
  console.log('\n=== STAGE: Generating 6 Hero Base-Building PBR GLBs ===');
  await runPool(
    BUILDINGS,
    (b) =>
      generate3dAsset({
        refPath: path.join(RAW_DIR, `building_${b.name}_ref.jpg`),
        outGlbPath: path.join(RAW_DIR, `building_${b.name}.glb`),
        label: b.name,
        polycount: b.polycount,
        poseMode: '',
        useTripoFirst: false, // Meshy v6 gives great PBR + clean low-poly triangle remesh at $0.80, fallback to Tripo
      }),
    3
  );
}

function stageTextures() {
  console.log('\n=== STAGE: Processing 1024px seamless PBR textures & foliage alpha atlases ===');
  const pyScript = path.join(RAW_DIR, 'process_textures.py');
  if (!fs.existsSync(pyScript)) {
    throw new Error(`Missing ${pyScript}`);
  }
  execFileSync('python3', [pyScript], { stdio: 'inherit', cwd: PROJECT_DIR });
}

function stageMergeAndOptimize() {
  console.log('\n=== STAGE: Merging soldier GLB animations & optimizing building GLBs ===');
  const mergeScript = path.join(PROJECT_DIR, 'scripts', 'merge_glb_animations.mjs');
  for (const s of SOLDIERS) {
    const rigDir = path.join(RAW_DIR, `${s.name}_clips`);
    const outPath = path.join(OUT_MOD_DIR, `${s.name}.glb`);
    if (fs.existsSync(path.join(rigDir, 'rigged_base.glb'))) {
      execFileSync(
        'node',
        [mergeScript, '--base', path.join(RAW_DIR, `${s.name}_base.glb`), '--clips-dir', rigDir, '--out', outPath, '--name', s.name],
        { stdio: 'inherit', cwd: PROJECT_DIR }
      );
    } else {
      console.warn(`[WARN] Skipping merge for ${s.name}: rigged_base.glb missing`);
    }
  }
  const optPy = path.join(RAW_DIR, 'process_textures.py');
  execFileSync('python3', [optPy, '--buildings-only'], { stdio: 'inherit', cwd: PROJECT_DIR });
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => !a.startsWith('--')) || 'all';
  const force = args.includes('--force');

  if (mode === 'all' || mode === 'images') await stageImages(force);
  if (mode === 'all' || mode === 'textures') stageTextures();
  if (mode === 'all' || mode === 'soldiers-3d') await stageSoldiers3d();
  if (mode === 'all' || mode === 'soldiers-rig') await stageSoldiersRig();
  if (mode === 'all' || mode === 'buildings-3d') await stageBuildings3d();
  if (mode === 'all' || mode === 'merge') stageMergeAndOptimize();
}

main().catch((err) => {
  console.error('\n[FATAL]', err.message);
  process.exit(1);
});
