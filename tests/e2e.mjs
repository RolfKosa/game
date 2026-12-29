import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME_BIN = '/usr/bin/google-chrome';
const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || join(PROJECT_DIR, 'qa_screenshots');
const PREVIEW_URL = 'http://127.0.0.1:4173';
const SINGLEFILE_PATH = existsSync(join(PROJECT_DIR, 'Scarpline-Sofortstart.html'))
  ? join(PROJECT_DIR, 'Scarpline-Sofortstart.html')
  : join(PROJECT_DIR, 'dist-singlefile', 'index.html');
const SINGLEFILE_URL = `file://${SINGLEFILE_PATH}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(new Error(`WS error: ${e.message || e}`)), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}, timeoutMs = 90000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout after ${timeoutMs}ms on ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }

  async waitFor(expression, timeoutMs = 15000, stepMs = 150) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await this.eval(`Boolean(${expression})`);
      if (ok) return true;
      await sleep(stepMs);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  async clickSelector(selector) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`Selector not found for click: ${selector}`);
  }

  async mouseClick(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
    await sleep(60);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  }

  async pressKey(key, code = key, keyCode = 0) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await sleep(70);
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
  }

  async screenshot(outPath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    writeFileSync(outPath, buf);
    return buf.length;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for HTTP ${url}`);
}

function pngBufferLooksNonBlank(buf) {
  return buf.length > 15000;
}

async function launchChrome(port) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'scarpline-chrome-'));
  const proc = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      '--window-size=1280,720',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--allow-file-access-from-files',
      '--autoplay-policy=no-user-gesture-required',
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${port}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  let stderrBuf = '';
  proc.stderr.on('data', (d) => {
    stderrBuf += String(d);
  });

  await waitForHttp(`http://127.0.0.1:${port}/json/version`, 15000);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error(`No CDP page target found. stderr=${stderrBuf}`);
  }

  return {
    proc,
    wsUrl: pageTarget.webSocketDebuggerUrl,
    cleanup: () => {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

async function waitFrames(cdp, count = 4) {
  await cdp.eval(`new Promise((resolve) => {
    let left = ${count};
    const step = () => {
      if (--left <= 0) resolve(true);
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })`);
}

async function checkNoRectOverlap(cdp, selA, selB) {
  const res = await cdp.eval(`(() => {
    const a = document.querySelector(${JSON.stringify(selA)});
    const b = document.querySelector(${JSON.stringify(selB)});
    if (!a || !b) return { missing: true, selA: ${JSON.stringify(selA)}, selB: ${JSON.stringify(selB)} };
    if (a.hidden || b.hidden) return { skipped: true };
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    if (ra.width === 0 || ra.height === 0 || rb.width === 0 || rb.height === 0) return { skipped: true };
    const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
    const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    return {
      overlap: overlapX > 1 && overlapY > 1,
      overlapX,
      overlapY,
      ra: { l: ra.left, t: ra.top, r: ra.right, b: ra.bottom },
      rb: { l: rb.left, t: rb.top, r: rb.right, b: rb.bottom },
    };
  })()`);
  if (res.missing) {
    throw new Error(`Rect check missing element: ${JSON.stringify(res)}`);
  }
  if (!res.skipped && res.overlap) {
    throw new Error(`UI overlap detected between ${selA} and ${selB}: ${JSON.stringify(res)}`);
  }
}

async function runMode(label, targetUrl, port, captureScreenshots) {
  console.log(`\n=== E2E v3.0 Run: ${label} (${targetUrl}) ===`);
  const chrome = await launchChrome(port);
  const cdp = new CdpClient(chrome.wsUrl);
  const consoleErrors = [];
  const pageErrors = [];
  const externalRequests = [];
  const failedRequests = [];

  try {
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown');
    });
    cdp.on('Network.requestWillBeSent', (p) => {
      const url = p.request?.url || '';
      if (label === 'singlefile') {
        if (!url.startsWith('file://') && !url.startsWith('data:') && !url.startsWith('blob:')) {
          externalRequests.push(url);
        }
      } else {
        if (!url.startsWith(PREVIEW_URL) && !url.startsWith('data:') && !url.startsWith('blob:')) {
          externalRequests.push(url);
        }
      }
    });
    cdp.on('Network.loadingFailed', (p) => {
      if (!p.canceled) failedRequests.push(`${p.type}: ${p.errorText} (${p.blockedReason || ''})`);
    });

    await cdp.send('Page.navigate', { url: targetUrl });
    await cdp.waitFor('window.__SCARPLINE_DEBUG__ && document.getElementById("game-canvas")', 60000, 300);

    // Wait briefly so fal.ai .glb models & photoreal textures finish decoding
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getLoadedModelsCount() >= 4', 60000, 250);
    await sleep(1800);
    await waitFrames(cdp, 8);

    const loadedModels = await cdp.eval('window.__SCARPLINE_DEBUG__.getLoadedModelsCount()');
    const stateInit = await cdp.eval('window.__SCARPLINE_DEBUG__.getState()');
    console.log(`Initial load: loadedModels=${loadedModels}, defaultZoom=${stateInit.cameraZoom.toFixed(3)}`);
    if (loadedModels < 4) {
      throw new Error(`Expected loadedModels >= 4, got ${loadedModels}`);
    }
    if (stateInit.cameraZoom < 1.3) {
      throw new Error(`Expected closer default camera zoom >= 1.3, got ${stateInit.cameraZoom}`);
    }

    // Check WebGL canvas size
    const canvasInfo = await cdp.eval(`(() => {
      const c = document.getElementById('game-canvas');
      const r = c.getBoundingClientRect();
      return { w: r.width, h: r.height, cw: c.width, ch: c.height };
    })()`);
    console.log(`Canvas: ${canvasInfo.w}x${canvasInfo.h} (buf ${canvasInfo.cw}x${canvasInfo.ch})`);
    if (canvasInfo.w < 1000 || canvasInfo.h < 600) {
      throw new Error(`Canvas too small: ${JSON.stringify(canvasInfo)}`);
    }

    // 1. Main Menu check & screenshot
    const menuCheck = await cdp.eval(`(() => {
      const state = window.__SCARPLINE_DEBUG__.getState();
      const bootBtn = document.querySelector('[data-testid="start-bootcamp-btn"]');
      const begBtn = document.querySelector('[data-testid="diff-btn-BEGINNER"]');
      const desc = document.querySelector('[data-testid="menu-diff-desc"]');
      return {
        activeModal: state.activeModal,
        lang: state.lang,
        hasBootcampBtn: Boolean(bootBtn),
        beginnerActive: Boolean(begBtn && begBtn.classList.contains('active')),
        diffDesc: desc ? desc.textContent.trim() : '',
      };
    })()`);
    console.log('Main Menu check:', JSON.stringify(menuCheck));
    if (menuCheck.activeModal !== 'MAIN_MENU') throw new Error(`Expected MAIN_MENU, got ${menuCheck.activeModal}`);
    if (!menuCheck.hasBootcampBtn) throw new Error('Missing start-bootcamp-btn on Main Menu');
    if (!menuCheck.beginnerActive) throw new Error('Expected BEGINNER difficulty active by default');
    if (!menuCheck.diffDesc) throw new Error('Missing difficulty description on Main Menu');

    if (captureScreenshots) {
      const p1 = join(SCREENSHOT_DIR, 'v3_01_main_menu.png');
      const sz = await cdp.screenshot(p1);
      console.log(`Captured v3_01_main_menu.png (${sz} bytes)`);
      if (!pngBufferLooksNonBlank(readFileSync(p1))) throw new Error('v3_01_main_menu.png looks blank!');
    }

    // 2. Start Beginner Skirmish -> check Objective Banner, Portraits, Closer Zoom, Audio decode, Base Building click, Artillery Strike
    await cdp.clickSelector('[data-testid="start-skirmish-btn"]');
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE" && window.__SCARPLINE_DEBUG__.getState().mode === "SKIRMISH"',
      12000
    );
    await waitFrames(cdp, 6);
    await sleep(1400); // let audio MP3s decode & camera settle

    const skirmishStart = await cdp.eval(`(() => ({
      state: window.__SCARPLINE_DEBUG__.getState(),
      loadedModels: window.__SCARPLINE_DEBUG__.getLoadedModelsCount(),
      audioLoaded: window.__SCARPLINE_DEBUG__.getAudioLoadedCount(),
      bannerVisible: Boolean(document.querySelector('[data-testid="start-pause-banner"]')),
      objectiveVisible: (() => {
        const el = document.querySelector('[data-testid="objective-banner"]');
        return Boolean(el && !el.hidden && el.textContent.trim().length > 5);
      })(),
      objectiveText: document.querySelector('[data-testid="objective-banner"]')?.textContent?.trim() || '',
    }))()`);
    console.log('Skirmish start:', JSON.stringify(skirmishStart));
    if (!skirmishStart.state.paused) throw new Error('Expected Beginner Skirmish to start auto-paused');
    if (!skirmishStart.bannerVisible) throw new Error('Expected Start-Pause banner visible');
    if (!skirmishStart.objectiveVisible) throw new Error('Expected Next Objective Banner visible in Skirmish');
    if (skirmishStart.state.cameraZoom < 1.3) {
      throw new Error(`Expected closer zoom >= 1.3 in Skirmish, got ${skirmishStart.state.cameraZoom}`);
    }

    // Unpause Beginner Skirmish
    const tickAtPause = skirmishStart.state.tick;
    await cdp.clickSelector('[data-testid="start-pause-banner"] button');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().paused === false', 5000);
    await sleep(800);
    await waitFrames(cdp, 5);
    const skirmishRunning = await cdp.eval('window.__SCARPLINE_DEBUG__.getState()');
    if (skirmishRunning.tick <= tickAtPause) {
      throw new Error(`Simulation did not advance after unpause (${tickAtPause} -> ${skirmishRunning.tick})`);
    }

    // Verify topbar does not clip horizontally at 1280x720
    const topbarCheck = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="hud-topbar"]');
      if (!el) return { missing: true };
      const kids = Array.from(el.querySelectorAll('button, .perf-readout, .resource-chip'));
      const maxRight = kids.reduce((m, k) => Math.max(m, k.getBoundingClientRect().right), 0);
      return { scrollW: el.scrollWidth, clientW: el.clientWidth, maxRight };
    })()`);
    console.log('Topbar check:', JSON.stringify(topbarCheck));
    if (topbarCheck.missing || topbarCheck.scrollW > topbarCheck.clientW + 2 || topbarCheck.maxRight > 1281) {
      throw new Error(`Topbar clipping at 1280x720: ${JSON.stringify(topbarCheck)}`);
    }

    // Verify unit portrait <img> elements loaded (naturalWidth > 0)
    await cdp.waitFor(
      'document.querySelectorAll(\'img.pal-portrait, img.sel-portrait\').length >= 2',
      5000
    );
    await sleep(400);
    const portraitsCheck = await cdp.eval(`(() => {
      const imgs = Array.from(document.querySelectorAll('img.pal-portrait, img.sel-portrait'));
      const details = imgs.map((i) => ({ cls: i.className, alt: i.alt, complete: i.complete, nw: i.naturalWidth, nh: i.naturalHeight }));
      return {
        total: imgs.length,
        loaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
        broken: details.filter((d) => !d.complete || d.nw === 0),
        hasSelPortrait: imgs.some((i) => i.classList.contains('sel-portrait') && i.naturalWidth > 0),
      };
    })()`);
    console.log('Portraits check:', JSON.stringify(portraitsCheck));
    if (portraitsCheck.total < 2 || portraitsCheck.broken.length > 0 || !portraitsCheck.hasSelPortrait) {
      throw new Error(`Portrait image load failure: ${JSON.stringify(portraitsCheck)}`);
    }

    // Check HUD element overlaps at 1280x720
    await checkNoRectOverlap(cdp, '[data-testid="objective-banner"]', '[data-testid="hud-topbar"]');
    await checkNoRectOverlap(cdp, '[data-testid="objective-banner"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="quick-roster-strip"]', '[data-testid="palette-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="quick-roster-strip"]', '[data-testid="selection-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="radio-feed"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="radio-feed"]', '[data-testid="objective-banner"]');

    // Focus friendly armored vehicle (Bradley) / forward units with signposts visible for v3_02_battlefield_clarity.png
    const hasBradley = await cdp.eval('Boolean(document.querySelector(\'[data-testid^="roster-pill-BRADLEY-"]\'))');
    if (hasBradley) {
      await cdp.eval(`(() => {
        const el = document.querySelector('[data-testid^="roster-pill-BRADLEY-"]');
        el?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        el?.click();
      })()`);
      await waitFrames(cdp, 6);
      await sleep(750);
    }
    if (captureScreenshots) {
      const p2 = join(SCREENSHOT_DIR, 'v3_02_battlefield_clarity.png');
      const sz = await cdp.screenshot(p2);
      console.log(`Captured v3_02_battlefield_clarity.png (${sz} bytes)`);
      if (!pngBufferLooksNonBlank(readFileSync(p2))) throw new Error('v3_02_battlefield_clarity.png looks blank!');
    }

    // Verify Base Building click opens 'units' tab
    await cdp.clickSelector('button[data-tab="base"]');
    await cdp.waitFor('document.querySelector(\'button[data-tab="base"]\')?.classList.contains("active")', 5000);
    const mmTarget = await cdp.eval(`(() => {
      const c = document.getElementById('minimap-canvas');
      if (!c) return null;
      const ctx = c.getContext('2d');
      const img = ctx.getImageData(0, 0, c.width, c.height).data;
      // Locate WEST blue building cluster (x in 15..55, y in 30..130, strong blue #4f94ea)
      let sumX = 0, sumY = 0, count = 0;
      for (let y = 30; y < 130; y++) {
        for (let x = 15; x < 55; x++) {
          const i = (y * c.width + x) * 4;
          const r = img[i], g = img[i+1], b = img[i+2];
          if (b > 200 && g > 120 && r < 110) {
            sumX += x; sumY += y; count++;
          }
        }
      }
      const rect = c.getBoundingClientRect();
      if (count === 0) return { found: false, rect: { l: rect.left, t: rect.top, w: rect.width, h: rect.height } };
      return {
        found: true,
        count,
        cx: rect.left + (sumX / count / c.width) * rect.width,
        cy: rect.top + (sumY / count / c.height) * rect.height,
        normX: sumX / count / c.width,
        normY: sumY / count / c.height,
      };
    })()`);
    console.log('West base minimap scan:', JSON.stringify(mmTarget));
    if (mmTarget?.found) {
      await cdp.mouseClick(mmTarget.cx, mmTarget.cy, 'left');
      await sleep(950);
      await waitFrames(cdp, 6);
    } else {
      await cdp.mouseClick(38, 635, 'left'); // fallback left-center of minimap
      await sleep(950);
      await waitFrames(cdp, 6);
    }
    // Click around screen center to hit one of the base buildings (HQ/BARRACKS/FACTORY/RESEARCH/MEDIC_TENT)
    let switchedToUnits = false;
    const probePts = [
      [640, 360],
      [640, 330],
      [600, 355],
      [680, 355],
      [640, 405],
      [580, 390],
      [700, 320],
      [560, 310],
      [720, 390],
      [620, 290],
      [660, 430],
    ];
    for (const [px, py] of probePts) {
      await cdp.mouseClick(px, py, 'left');
      await sleep(140);
      await waitFrames(cdp, 2);
      const isUnits = await cdp.eval('Boolean(document.querySelector(\'button[data-tab="units"].active\'))');
      if (isUnits) {
        switchedToUnits = true;
        console.log(`Base Building click succeeded at (${px}, ${py}) -> opened Units tab`);
        break;
      }
    }
    if (!switchedToUnits) {
      throw new Error('Clicking West base building did not switch palette back to units tab!');
    }

    // 3. Artillery Strike button (aim -> click map -> strike active & cooldown > 0 & radio feed visible)
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await sleep(600);
    await waitFrames(cdp, 4);

    // Spawn an enemy squad + IFV near Flag B via Sandbox toggle so v3_03 shows intense live combat tracers & impacts!
    await cdp.clickSelector('[data-testid="sandbox-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().sandboxOpen === true', 5000);
    await cdp.waitFor('document.querySelector(\'button[data-sb="fac"][data-fac="EAST"]\')', 5000);
    await cdp.clickSelector('button[data-sb="fac"][data-fac="EAST"]');
    await cdp.waitFor('document.querySelector(\'button[data-sb="spawn"][data-unit="RIFLE_SQUAD"]\')', 5000);
    await cdp.clickSelector('button[data-sb="spawn"][data-unit="RIFLE_SQUAD"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "SANDBOX_SPAWN"', 5000);
    await cdp.mouseClick(665, 345, 'left');
    await sleep(120);
    await cdp.clickSelector('button[data-sb="spawn"][data-unit="BMP3"]');
    await waitFrames(cdp, 2);
    await cdp.mouseClick(705, 370, 'left');
    await sleep(120);
    // Spawn a friendly Bradley & Rifle Squad right across from them for instant tracers/sparks/dirt!
    await cdp.clickSelector('button[data-sb="fac"][data-fac="WEST"]');
    await waitFrames(cdp, 2);
    await cdp.clickSelector('button[data-sb="spawn"][data-unit="BRADLEY"]');
    await waitFrames(cdp, 2);
    await cdp.mouseClick(540, 355, 'left');
    await sleep(120);
    await cdp.clickSelector('button[data-sb="spawn"][data-unit="RIFLE_SQUAD"]');
    await waitFrames(cdp, 2);
    await cdp.mouseClick(555, 395, 'left');
    await sleep(120);
    await cdp.clickSelector('[data-testid="sandbox-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().sandboxOpen === false', 5000);
    await waitFrames(cdp, 4);

    // Click Artillery Strike button & fire onto Flag B!
    await cdp.waitFor('document.querySelector(\'[data-testid="artillery-btn"]\')?.disabled === false', 5000);
    await cdp.clickSelector('[data-testid="artillery-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "ARTILLERY"', 5000);
    await cdp.waitFor('Boolean(document.querySelector(\'[data-testid="artillery-aim-pill"]\'))', 5000);
    await cdp.mouseClick(685, 355, 'left');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "NONE"', 5000);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getArtilleryStrikeCount() >= 1', 5000);

    const artyInfo = await cdp.eval(`(() => ({
      strikes: window.__SCARPLINE_DEBUG__.getArtilleryStrikeCount(),
      cooldown: window.__SCARPLINE_DEBUG__.getArtilleryCooldown(),
      feedLen: window.__SCARPLINE_DEBUG__.getCombatFeedLength(),
      audioLoaded: window.__SCARPLINE_DEBUG__.getAudioLoadedCount(),
      feedVisible: (() => {
        const el = document.querySelector('[data-testid="radio-feed"]');
        return Boolean(el && !el.hidden && el.textContent.trim().length > 0);
      })(),
    }))()`);
    console.log('Artillery strike check:', JSON.stringify(artyInfo));
    if (artyInfo.strikes < 1 || artyInfo.cooldown <= 0 || artyInfo.feedLen < 1 || !artyInfo.feedVisible) {
      throw new Error(`Artillery strike verification failed: ${JSON.stringify(artyInfo)}`);
    }

    // Let combat & warning ring animate briefly (~1.1s) so tracers/impacts + orange warning zone + radio feed show together
    await sleep(1100);
    await waitFrames(cdp, 6);
    if (captureScreenshots) {
      const p3 = join(SCREENSHOT_DIR, 'v3_03_combat_artillery_fx.png');
      const sz = await cdp.screenshot(p3);
      console.log(`Captured v3_03_combat_artillery_fx.png (${sz} bytes)`);
      if (!pngBufferLooksNonBlank(readFileSync(p3))) throw new Error('v3_03_combat_artillery_fx.png looks blank!');
    }

    // Check DE <-> EN toggle, Save/Load, AAR while in Skirmish
    const langBefore = (await cdp.eval('window.__SCARPLINE_DEBUG__.getState()')).lang;
    await cdp.clickSelector('[data-testid="lang-toggle-btn"]');
    await cdp.waitFor(`window.__SCARPLINE_DEBUG__.getState().lang !== ${JSON.stringify(langBefore)}`, 5000);
    await cdp.clickSelector('[data-testid="lang-toggle-btn"]');
    await cdp.waitFor(`window.__SCARPLINE_DEBUG__.getState().lang === ${JSON.stringify(langBefore)}`, 5000);

    await cdp.clickSelector('[data-testid="saveload-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "SAVE_LOAD"', 5000);
    await cdp.pressKey('Escape', 'Escape', 27);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE"', 5000);

    await cdp.clickSelector('[data-testid="aar-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "AAR"', 5000);
    await cdp.pressKey('Escape', 'Escape', 27);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE"', 5000);
    console.log('DE<->EN toggle, Save/Load & AAR modals OK');

    // 4. Open Main Menu -> launch Bootcamp Tutorial (TUTORIAL) -> test Step 0, Cover Lens (V), FloorView (F), Trench Draw, FPV
    console.log('Opening Main Menu -> Bootcamp...');
    await cdp.clickSelector('button[data-top="menu"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "MAIN_MENU"', 5000);
    await cdp.waitFor('document.querySelector(\'[data-testid="start-bootcamp-btn"]\')', 5000);
    await cdp.clickSelector('[data-testid="start-bootcamp-btn"]');
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE" && window.__SCARPLINE_DEBUG__.getState().mode === "TUTORIAL"',
      10000
    );
    await waitFrames(cdp, 3);
    await sleep(600);
    console.log('Bootcamp started.');

    const tutState0 = await cdp.eval('window.__SCARPLINE_DEBUG__.getTutorialState()');
    if (!tutState0?.active || tutState0.step !== 0) {
      throw new Error(`Expected active tutorial step 0, got ${JSON.stringify(tutState0)}`);
    }
    await cdp.waitFor('document.querySelector(\'[data-testid="tutorial-card"]\')', 5000);
    await checkNoRectOverlap(cdp, '[data-testid="tutorial-card"]', '[data-testid="hud-topbar"]');
    await checkNoRectOverlap(cdp, '[data-testid="tutorial-card"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="tutorial-card"]', '[data-testid="palette-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="tutorial-card"]', '[data-testid="selection-card"]');
    console.log('Bootcamp Step 0 layout OK.');

    // Switch Quick Roster -> Recon & back -> Move order
    await cdp.clickSelector('[data-testid^="roster-pill-RECON_TEAM-"]');
    await waitFrames(cdp, 2);
    await cdp.clickSelector('[data-testid^="roster-pill-RIFLE_SQUAD-"]');
    await waitFrames(cdp, 2);
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await waitFrames(cdp, 2);
    await cdp.clickSelector('[data-testid="quick-order-move"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "MOVE"', 5000);
    await cdp.mouseClick(640, 355, 'left');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "NONE"', 5000);
    console.log('Bootcamp Quick Roster + Move OK.');

    // Pause, FloorView (F), Trench draw via green finish button
    await cdp.pressKey(' ', 'Space', 32);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().paused === true', 5000);
    await cdp.pressKey(' ', 'Space', 32);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().paused === false', 5000);

    await cdp.pressKey('f', 'KeyF', 70);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().floorViewActive === true', 5000);

    const trenchBefore = (await cdp.eval('window.__SCARPLINE_DEBUG__.getState()')).trenchCount;
    await cdp.clickSelector('[data-testid="tab-trenches-btn"]');
    await cdp.waitFor('document.querySelector(\'[data-testid="draw-trench-btn"]\')', 5000);
    await cdp.clickSelector('[data-testid="draw-trench-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "TRENCH_DRAW"', 5000);
    await cdp.mouseClick(480, 320, 'left');
    await sleep(100);
    await cdp.mouseClick(660, 415, 'left');
    await cdp.waitFor('document.querySelector(\'[data-testid="finish-trench-btn"]\')?.disabled === false', 5000);
    await cdp.clickSelector('[data-testid="finish-trench-btn"]');
    await cdp.waitFor(`window.__SCARPLINE_DEBUG__.getState().trenchCount > ${trenchBefore}`, 6000);
    const trenchAfter = (await cdp.eval('window.__SCARPLINE_DEBUG__.getState()')).trenchCount;
    console.log(`Trench draw OK (${trenchBefore} -> ${trenchAfter}).`);

    // Sample ridge trench + Cover Lens (V) for v3_05_bootcamp_and_cover_lens.png
    await cdp.eval('window.__SCARPLINE_DEBUG__.drawSampleTrench()');
    await cdp.pressKey('v', 'KeyV', 86);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().coverLensActive === true', 5000);
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await sleep(300);
    await waitFrames(cdp, 3);
    await checkNoRectOverlap(cdp, '.cover-lens-legend', '[data-testid="tutorial-card"]');

    if (captureScreenshots) {
      const p5 = join(SCREENSHOT_DIR, 'v3_05_bootcamp_and_cover_lens.png');
      const sz = await cdp.screenshot(p5);
      console.log(`Captured v3_05_bootcamp_and_cover_lens.png (${sz} bytes)`);
      if (!pngBufferLooksNonBlank(readFileSync(p5))) throw new Error('v3_05_bootcamp_and_cover_lens.png looks blank!');
    }
    console.log(`Bootcamp/CoverLens(V)/FloorView(F)/Trench (${trenchBefore} -> ${trenchAfter}) OK`);

    await cdp.pressKey('v', 'KeyV', 86);
    await cdp.pressKey('f', 'KeyF', 70);
    await cdp.waitFor(
      '!window.__SCARPLINE_DEBUG__.getState().coverLensActive && !window.__SCARPLINE_DEBUG__.getState().floorViewActive',
      5000
    );

    // 5. Launch FPV & verify clean FPV mode (HUD, tutorial, objective banner, radio feed, offscreen alerts hidden)
    console.log('Launching FPV...');
    await cdp.clickSelector('[data-testid^="roster-pill-RECON_TEAM-"]');
    await cdp.waitFor('document.querySelector(\'[data-testid="fpv-manual-btn"]\')?.disabled === false', 5000);
    await cdp.clickSelector('[data-testid="fpv-manual-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeFpvDroneId !== null', 8000);
    await sleep(300);
    await waitFrames(cdp, 3);
    const fpvUiCheck = await cdp.eval(`(() => ({
      topHidden: Boolean(document.querySelector('[data-testid="hud-topbar"]')?.hidden),
      tutHidden: Boolean(document.querySelector('[data-hud="tutorial-root"]')?.hidden),
      objHidden: Boolean(document.querySelector('[data-testid="objective-banner"]')?.hidden),
      feedHidden: Boolean(document.querySelector('[data-testid="radio-feed"]')?.hidden),
      alertsHidden: Boolean(document.querySelector('[data-testid="offscreen-alerts"]')?.hidden),
    }))()`);
    console.log('FPV UI check:', JSON.stringify(fpvUiCheck));
    if (
      !fpvUiCheck.topHidden ||
      !fpvUiCheck.tutHidden ||
      !fpvUiCheck.objHidden ||
      !fpvUiCheck.feedHidden ||
      !fpvUiCheck.alertsHidden
    ) {
      throw new Error(`Expected all HUD/banners/alerts hidden in FPV mode: ${JSON.stringify(fpvUiCheck)}`);
    }
    if (captureScreenshots) {
      const p4 = join(SCREENSHOT_DIR, 'v3_04_fpv_clean.png');
      const sz = await cdp.screenshot(p4);
      console.log(`Captured v3_04_fpv_clean.png (${sz} bytes)`);
      if (!pngBufferLooksNonBlank(readFileSync(p4))) throw new Error('v3_04_fpv_clean.png looks blank!');
    }
    await cdp.pressKey('Escape', 'Escape', 27);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeFpvDroneId === null', 5000);

    // Wait briefly and check final audio buffer count too
    const finalAudioCount = await cdp.eval('window.__SCARPLINE_DEBUG__.getAudioLoadedCount()');
    const finalModelsCount = await cdp.eval('window.__SCARPLINE_DEBUG__.getLoadedModelsCount()');
    const finalState = await cdp.eval('window.__SCARPLINE_DEBUG__.getState()');

    if (consoleErrors.length > 0) {
      throw new Error(`Console errors (${consoleErrors.length}):\n${consoleErrors.join('\n')}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`Page errors (${pageErrors.length}):\n${pageErrors.join('\n')}`);
    }
    if (externalRequests.length > 0) {
      throw new Error(`External requests detected in ${label}: ${externalRequests.join(', ')}`);
    }
    if (failedRequests.length > 0) {
      throw new Error(`Failed requests detected in ${label}: ${failedRequests.join(', ')}`);
    }

    console.log(
      `PASS [${label}]: 0 console errors, 0 page errors, 0 failed requests, 0 external requests | models=${finalModelsCount}, audio=${finalAudioCount}, fps=${finalState.fps}`
    );
    return {
      fps: finalState.fps,
      loadedModels: finalModelsCount,
      audioLoaded: finalAudioCount,
      defaultZoom: stateInit.cameraZoom,
      trenchBefore,
      trenchAfter,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      externalRequests: externalRequests.length,
      failedRequests: failedRequests.length,
    };
  } finally {
    cdp.close();
    chrome.cleanup();
    await sleep(1000);
  }
}

async function main() {
  if (!existsSync(CHROME_BIN)) throw new Error(`Chrome not found at ${CHROME_BIN}`);
  mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const modeFilter = (process.env.E2E_MODE || 'all').toLowerCase();
  const runPreview = modeFilter === 'all' || modeFilter === 'preview';
  const runSinglefile = modeFilter === 'all' || modeFilter === 'singlefile';

  let preview = null;
  let previewLog = '';
  let exitCode = 0;
  try {
    const results = {};
    if (runPreview) {
      const viteBin = join(PROJECT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
      preview = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], {
        cwd: PROJECT_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      preview.stdout.on('data', (d) => (previewLog += String(d)));
      preview.stderr.on('data', (d) => (previewLog += String(d)));
      await waitForHttp(PREVIEW_URL, 15000);
      results.preview = await runMode('preview', PREVIEW_URL, 9222, true);
    }
    if (runSinglefile) {
      results.singlefile = await runMode('singlefile', SINGLEFILE_URL, 9223, false);
    }
    console.log('\n=== E2E v3.0 SUMMARY ===');
    console.log(JSON.stringify(results, null, 2));
  } catch (err) {
    console.error('E2E FAILED:', err);
    if (previewLog) console.error('Preview output:', previewLog);
    exitCode = 1;
  } finally {
    if (preview) {
      try {
        preview.kill('SIGKILL');
      } catch {
        // ignore
      }
      await sleep(150);
    }
  }
  process.exit(exitCode);
}

main();
