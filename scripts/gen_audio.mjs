import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(PROJECT_DIR, 'src', 'assets', 'audio');
fs.mkdirSync(OUT_DIR, { recursive: true });

const RAW_KEY = process.env.ELEVENLABS_API_KEY_RAW || '';
const PROXY_KEY = process.env.ELEVENLABS_API_KEY || '';

if (!RAW_KEY && !PROXY_KEY) {
  console.error('No ElevenLabs API key found in environment.');
  process.exit(1);
}

const BASES = ['https://api.eu.residency.elevenlabs.io', 'https://api.elevenlabs.io'];
let activeBase = BASES[0];

async function elFetch(pathAndQuery, options = {}) {
  const tryBase = async (base, bearerMode) => {
    const headers = new Headers(options.headers || {});
    headers.delete('xi-api-key');
    headers.delete('authorization');
    if (bearerMode && PROXY_KEY) {
      headers.set('Authorization', `Bearer ${PROXY_KEY}`);
    } else if (RAW_KEY) {
      headers.set('xi-api-key', RAW_KEY);
    } else {
      headers.set('Authorization', `Bearer ${PROXY_KEY}`);
    }
    return fetch(`${base}${pathAndQuery}`, { ...options, headers });
  };

  let res = await tryBase(activeBase, false);
  if (res.status === 401 && activeBase === BASES[0]) {
    const alt = await tryBase(BASES[1], false);
    if (alt.ok || alt.status !== 401) {
      activeBase = BASES[1];
      return alt;
    }
    if (PROXY_KEY) {
      const prox = await tryBase(BASES[1], true);
      if (prox.ok) activeBase = BASES[1];
      return prox;
    }
    return alt;
  }
  return res;
}

const SFX_LIST = [
  ['rifle_1.mp3', 0.8, false, 'Sharp modern assault rifle single gunshot crack outdoors, crisp punchy military rifle shot with brief outdoor echo'],
  ['rifle_2.mp3', 0.8, false, 'Crisp tactical carbine rifle shot outdoors, dry mechanical crack and distant field reverberation'],
  ['mg_burst.mp3', 1.1, false, 'Heavy military machine gun short rapid 5-round burst firing outdoors, punchy low-mid thump and sharp crack'],
  ['autocannon.mp3', 1.0, false, '30mm armored vehicle autocannon firing 3 heavy rhythmic booming thump rounds outdoors'],
  ['tank_cannon.mp3', 1.8, false, 'Massive 120mm main battle tank cannon firing thunderous deep boom with metallic breech echo across open valley'],
  ['rpg_launch.mp3', 1.2, false, 'Anti-tank RPG rocket launcher ignition bang followed by intense fiery rocket whoosh flying away'],
  ['explosion_1.mp3', 2.0, false, 'Heavy military artillery shell explosion impact with deep bass shockwave and falling dirt debris'],
  ['explosion_2.mp3', 2.0, false, 'Powerful grenade and mortar blast explosion on dirt battlefield with sharp detonation crack and rumble'],
  ['artillery_incoming.mp3', 1.6, false, 'Incoming artillery shell high pitched whistling descending rapidly through air before impact'],
  ['fpv_loop.mp3', 3.5, true, 'High pitched racing FPV quadcopter military drone propellers buzzing whine continuous loop'],
  ['smoke_pop.mp3', 1.1, false, 'Military smoke grenade pop followed by pressurized hissing gas release'],
  ['cram_burst.mp3', 1.2, false, 'C-RAM air defense gatling cannon rapid roaring brrrt burst outdoors'],
  ['battle_ambience.mp3', 8.0, true, 'Subtle outdoor Eastern European autumn battlefield wind ambience with very faint distant artillery rumble, seamless loop'],
];

const RADIO_LIST = [
  ['radio_move.mp3', 'Verstanden! Wir rücken vor!'],
  ['radio_attack.mp3', 'Ziel erfasst, Feuer frei!'],
  ['radio_contact.mp3', 'Achtung, Feindkontakt!'],
  ['radio_suppressed.mp3', 'Schwerer Beschuss! Alle in Deckung!'],
  ['radio_garrison.mp3', 'Gebäude besetzt, sichern die Fenster!'],
  ['radio_trench.mp3', 'Schützengraben wird ausgehoben!'],
  ['radio_medic.mp3', 'Verwundeter! Sanitäter unterwegs!'],
  ['radio_fpv.mp3', 'Drohne in der Luft, Bild steht!'],
  ['radio_artillery.mp3', 'Artillerieschlag angefordert! Einschlag in drei Sekunden!'],
  ['radio_flag.mp3', 'Flagge gesichert! Stellung halten!'],
];

function isValidFile(fp) {
  try {
    return fs.existsSync(fp) && fs.statSync(fp).size > 1500;
  } catch {
    return false;
  }
}

async function pickVoiceId() {
  const preferred = [
    'JBFqnCBsd6RMkjVDRZzb', // George
    'pNInz6obpgDQGcFmaJgB', // Adam
    'ErXwobaYiN019PkySvjV', // Antoni
  ];
  try {
    const res = await elFetch('/v1/voices');
    if (!res.ok) {
      console.warn(`GET /v1/voices returned ${res.status} (base=${activeBase}), using default George voice`);
      return preferred[0];
    }
    const data = await res.json();
    const voices = Array.isArray(data.voices) ? data.voices : [];
    for (const id of preferred) {
      if (voices.some((v) => v.voice_id === id)) return id;
    }
    const male = voices.find((v) => String(v.labels?.gender || '').toLowerCase() === 'male');
    return male?.voice_id || voices[0]?.voice_id || preferred[0];
  } catch (err) {
    console.warn(`Voice lookup failed (${err.message}), using fallback George`);
    return preferred[0];
  }
}

async function generateSfx([filename, duration, loop, prompt]) {
  const outPath = path.join(OUT_DIR, filename);
  if (isValidFile(outPath)) {
    console.log(`[SKIP] ${filename} (${fs.statSync(outPath).size} B)`);
    return true;
  }
  const body = {
    text: prompt,
    duration_seconds: duration,
    prompt_influence: 0.45,
    model_id: 'eleven_text_to_sound_v2',
    ...(loop ? { loop: true } : {}),
  };
  let res = await elFetch('/v1/sound-generation?output_format=mp3_22050_32', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok && loop) {
    const { loop: _l, ...rest } = body;
    res = await elFetch('/v1/sound-generation?output_format=mp3_22050_32', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rest),
    });
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`[FAIL] SFX ${filename}: HTTP ${res.status} ${errText.slice(0, 200)}`);
    return false;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  console.log(`[OK]   SFX ${filename}: ${buf.length} B`);
  return true;
}

async function generateRadio(voiceId, [filename, text]) {
  const outPath = path.join(OUT_DIR, filename);
  if (isValidFile(outPath)) {
    console.log(`[SKIP] ${filename} (${fs.statSync(outPath).size} B)`);
    return true;
  }
  const res = await elFetch(
    `/v1/text-to-speech/${voiceId}?output_format=mp3_22050_32`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        model_id: 'eleven_multilingual_v2',
        voice_settings: {
          stability: 0.55,
          similarity_boost: 0.78,
          style: 0.35,
        },
      }),
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`[FAIL] Radio ${filename}: HTTP ${res.status} ${errText.slice(0, 200)}`);
    return false;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  console.log(`[OK]   Radio ${filename}: ${buf.length} B`);
  return true;
}

async function runPool(items, worker, concurrency = 3) {
  let idx = 0;
  const results = [];
  const runners = Array.from({ length: concurrency }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const voiceId = await pickVoiceId();
  console.log(`Selected ElevenLabs voice_id: ${voiceId}`);

  const sfxRes = await runPool(SFX_LIST, generateSfx, 3);
  const radRes = await runPool(RADIO_LIST, (item) => generateRadio(voiceId, item), 3);

  const okSfx = sfxRes.filter(Boolean).length;
  const okRad = radRes.filter(Boolean).length;
  console.log(`Done: SFX ${okSfx}/${SFX_LIST.length}, Radio ${okRad}/${RADIO_LIST.length}`);
  if (okSfx + okRad === 0) process.exit(2);
}

main().catch((err) => {
  console.error('Audio generation crashed:', err.message);
  process.exit(1);
});
