import { spawn } from 'node:child_process';
import http from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME_BIN = '/usr/bin/google-chrome';
const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '/home/antigravity/game_work/qa_screenshots';
const PREVIEW_PORT = 4173;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;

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

  send(method, params = {}, timeoutMs = 120000) {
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

  async waitFor(expression, timeoutMs = 20000, stepMs = 150) {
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

  async mouseWheel(x, y, deltaY, steps = 1) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let i = 0; i < steps; i++) {
      await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
      await sleep(40);
    }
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

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method: 'GET' },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function launchChrome(port, width = 1280, height = 720) {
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
      `--window-size=${width},${height}`,
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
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

function attachListeners(cdp, consoleErrors, consoleShaderWarnings, pageErrors, externalRequests, failedRequests, originPrefix) {
  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
    if (p.type === 'error') {
      consoleErrors.push(text);
    } else if (
      p.type === 'warning' &&
      /THREE\.WebGLProgram|Shader Error|INVALID_OPERATION|INVALID_VALUE|WebGL: INVALID|GL_INVALID/i.test(text)
    ) {
      consoleShaderWarnings.push(text);
    }
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown');
  });
  cdp.on('Network.requestWillBeSent', (p) => {
    const url = p.request?.url || '';
    if (!url.startsWith(originPrefix) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      externalRequests.push(url);
    }
  });
  cdp.on('Network.loadingFailed', (p) => {
    if (!p.canceled) failedRequests.push(`${p.type}: ${p.errorText} (${p.blockedReason || ''})`);
  });
}

async function runKompakt(targetUrl, port, captureScreenshots) {
  console.log(`\n=== E2E Run 1: KOMPAKT (default auto-detect on SwiftShader) (${targetUrl}) ===`);
  const chrome = await launchChrome(port, 1280, 720);
  const cdp = new CdpClient(chrome.wsUrl);
  const consoleErrors = [];
  const consoleShaderWarnings = [];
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

    attachListeners(cdp, consoleErrors, consoleShaderWarnings, pageErrors, externalRequests, failedRequests, PREVIEW_URL);

    await cdp.send('Page.navigate', { url: targetUrl });
    await cdp.waitFor('window.__SCARPLINE_DEBUG__ && document.getElementById("game-canvas")', 120000, 500);

    // Wait for vehicles (6) + rigged soldiers (2) + base buildings (6) + props (>=3) to finish decoding
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getLoadedModelsCount() >= 14 && window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount() >= 2 && window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount() >= 6 && window.__SCARPLINE_DEBUG__.getLoadedPropModelsCount() >= 3',
      240000,
      1000
    );
    await sleep(1200);
    await waitFrames(cdp, 3);

    const initInfo = await cdp.eval(`(() => ({
      quality: window.__SCARPLINE_DEBUG__.getQuality(),
      cameraMode: window.__SCARPLINE_DEBUG__.getCameraMode(),
      loadedModels: window.__SCARPLINE_DEBUG__.getLoadedModelsCount(),
      texturedModels: window.__SCARPLINE_DEBUG__.getTexturedModelsCount(),
      loadedSoldiers: window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount(),
      loadedBaseModels: window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount(),
      loadedProps: window.__SCARPLINE_DEBUG__.getLoadedPropModelsCount(),
      texturedProps: window.__SCARPLINE_DEBUG__.getTexturedPropModelsCount(),
      state: window.__SCARPLINE_DEBUG__.getState(),
      renderStats: window.__SCARPLINE_DEBUG__.getRenderStats(),
    }))()`);
    console.log('Initial load:', JSON.stringify(initInfo));

    if (initInfo.quality !== 'KOMPAKT') {
      throw new Error(`Expected auto-detected quality KOMPAKT on SwiftShader, got ${initInfo.quality}`);
    }
    if (initInfo.cameraMode !== 'PERSPECTIVE') {
      throw new Error(`Expected cameraMode === 'PERSPECTIVE', got ${initInfo.cameraMode}`);
    }
    if (initInfo.loadedModels < 14) {
      throw new Error(`Expected loadedModels >= 14 (6 vehicles + 2 soldiers + 6 base buildings), got ${initInfo.loadedModels}`);
    }
    if (initInfo.loadedSoldiers < 2) {
      throw new Error(`Expected loadedSoldiers >= 2, got ${initInfo.loadedSoldiers}`);
    }
    if (initInfo.loadedBaseModels < 6) {
      throw new Error(`Expected loadedBaseModels >= 6, got ${initInfo.loadedBaseModels}`);
    }
    if (initInfo.loadedProps < 3) {
      throw new Error(`Expected loadedProps >= 3, got ${initInfo.loadedProps}`);
    }
    if (initInfo.state.cameraZoom < 1.3) {
      throw new Error(`Expected cameraZoom >= 1.3, got ${initInfo.state.cameraZoom}`);
    }
    if (!initInfo.renderStats?.webglActive) {
      throw new Error(`Expected WebGL active, got ${JSON.stringify(initInfo.renderStats)}`);
    }

    // 1. Main Menu check & quality selector presence
    const menuCheck = await cdp.eval(`(() => {
      const state = window.__SCARPLINE_DEBUG__.getState();
      const bootBtn = document.querySelector('[data-testid="start-bootcamp-btn"]');
      const begBtn = document.querySelector('[data-testid="diff-btn-BEGINNER"]');
      const qAaa = document.querySelector('[data-testid="quality-btn-AAA"]');
      const qStd = document.querySelector('[data-testid="quality-btn-STANDARD"]');
      const qKom = document.querySelector('[data-testid="quality-btn-KOMPAKT"]');
      return {
        activeModal: state.activeModal,
        lang: state.lang,
        hasBootcampBtn: Boolean(bootBtn),
        beginnerActive: Boolean(begBtn && begBtn.classList.contains('active')),
        hasQualityButtons: Boolean(qAaa && qStd && qKom),
        kompaktActive: Boolean(qKom && qKom.classList.contains('active')),
      };
    })()`);
    console.log('Main Menu check:', JSON.stringify(menuCheck));
    if (menuCheck.activeModal !== 'MAIN_MENU') throw new Error(`Expected MAIN_MENU, got ${menuCheck.activeModal}`);
    if (!menuCheck.hasBootcampBtn) throw new Error('Missing start-bootcamp-btn');
    if (!menuCheck.beginnerActive) throw new Error('Expected BEGINNER active by default');
    if (!menuCheck.hasQualityButtons || !menuCheck.kompaktActive) {
      throw new Error(`Quality buttons missing or KOMPAKT not active: ${JSON.stringify(menuCheck)}`);
    }

    // 2. Start Beginner Skirmish -> check Tactical Pins, 9-soldier strip clipping, HUD overlaps
    await cdp.clickSelector('[data-testid="start-skirmish-btn"]');
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE" && window.__SCARPLINE_DEBUG__.getState().mode === "SKIRMISH"',
      12000
    );
    await waitFrames(cdp, 6);
    await sleep(1200);

    const skirmishStart = await cdp.eval(`(() => ({
      state: window.__SCARPLINE_DEBUG__.getState(),
      pinCount: window.__SCARPLINE_DEBUG__.getTacticalPinCount(),
      audioLoaded: window.__SCARPLINE_DEBUG__.getAudioLoadedCount(),
      bannerVisible: Boolean(document.querySelector('[data-testid="start-pause-banner"]')),
      objectiveVisible: (() => {
        const el = document.querySelector('[data-testid="objective-banner"]');
        return Boolean(el && !el.hidden && el.textContent.trim().length > 5);
      })(),
    }))()`);
    console.log('Skirmish start:', JSON.stringify(skirmishStart));
    if (!skirmishStart.state.paused) throw new Error('Expected Beginner Skirmish to start auto-paused');
    if (!skirmishStart.bannerVisible) throw new Error('Expected Start-Pause banner visible');
    if (!skirmishStart.objectiveVisible) throw new Error('Expected Objective Banner visible');
    if (skirmishStart.state.cameraZoom < 1.3) {
      throw new Error(`Expected cameraZoom >= 1.3 in Skirmish, got ${skirmishStart.state.cameraZoom}`);
    }
    if (skirmishStart.pinCount < 3) {
      throw new Error(`Expected getTacticalPinCount() >= 3, got ${skirmishStart.pinCount}`);
    }

    // Unpause
    const tickAtPause = skirmishStart.state.tick;
    await cdp.clickSelector('[data-testid="start-pause-banner"] button');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().paused === false', 5000);
    await sleep(800);
    await waitFrames(cdp, 5);
    const skirmishRunning = await cdp.eval('window.__SCARPLINE_DEBUG__.getState()');
    if (skirmishRunning.tick <= tickAtPause) {
      throw new Error(`Simulation did not advance after unpause (${tickAtPause} -> ${skirmishRunning.tick})`);
    }

    // Check topbar non-clipping at 1280x720
    const topbarCheck = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="hud-topbar"]');
      if (!el) return { missing: true };
      const kids = Array.from(el.querySelectorAll('button, .perf-readout, .resource-chip'));
      const maxRight = kids.reduce((m, k) => Math.max(m, k.getBoundingClientRect().right), 0);
      return { scrollW: el.scrollWidth, clientW: el.clientWidth, maxRight };
    })()`);
    if (topbarCheck.missing || topbarCheck.scrollW > topbarCheck.clientW + 2 || topbarCheck.maxRight > 1281) {
      throw new Error(`Topbar clipping at 1280x720: ${JSON.stringify(topbarCheck)}`);
    }

    // Check 9-soldier .soldier-strip has zero vertical clipping!
    await cdp.eval('window.__SCARPLINE_DEBUG__.selectFirstSquad()');
    await sleep(300);
    await waitFrames(cdp, 4);
    const stripCheck = await cdp.eval(`(() => {
      const strip = document.querySelector('.soldier-strip');
      if (!strip) return { missing: true };
      const pills = Array.from(strip.querySelectorAll('.soldier-pill'));
      const sr = strip.getBoundingClientRect();
      const clippedPills = pills.filter((p) => p.getBoundingClientRect().bottom > sr.bottom + 2).length;
      return {
        pillCount: pills.length,
        scrollHeight: strip.scrollHeight,
        clientHeight: strip.clientHeight,
        clippedPills,
        names: pills.map((p) => p.textContent?.trim()?.replace(/\\s+/g, ' ') || ''),
      };
    })()`);
    console.log('Soldier strip check:', JSON.stringify(stripCheck));
    if (stripCheck.missing) throw new Error('Missing .soldier-strip after selecting first squad');
    if (stripCheck.pillCount < 9) throw new Error(`Expected all 9 soldiers in RIFLE_SQUAD strip, got ${stripCheck.pillCount}`);
    if (stripCheck.scrollHeight > stripCheck.clientHeight + 2) {
      throw new Error(
        `Soldier strip vertical clipping: scrollHeight=${stripCheck.scrollHeight} > clientHeight=${stripCheck.clientHeight}`
      );
    }
    if (stripCheck.clippedPills > 0) {
      throw new Error(`Soldier pills clipped below .soldier-strip bottom: ${stripCheck.clippedPills}`);
    }

    // Portraits check
    const portraitsCheck = await cdp.eval(`(() => {
      const imgs = Array.from(document.querySelectorAll('img.pal-portrait, img.sel-portrait'));
      return {
        total: imgs.length,
        broken: imgs.filter((i) => !i.complete || i.naturalWidth === 0).length,
        hasSelPortrait: imgs.some((i) => i.classList.contains('sel-portrait') && i.naturalWidth > 0),
      };
    })()`);
    console.log('Portraits check:', JSON.stringify(portraitsCheck));
    if (portraitsCheck.total < 2 || portraitsCheck.broken > 0 || !portraitsCheck.hasSelPortrait) {
      throw new Error(`Portrait image load failure: ${JSON.stringify(portraitsCheck)}`);
    }

    // HUD overlaps
    await checkNoRectOverlap(cdp, '[data-testid="objective-banner"]', '[data-testid="hud-topbar"]');
    await checkNoRectOverlap(cdp, '[data-testid="objective-banner"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="quick-roster-strip"]', '[data-testid="palette-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="quick-roster-strip"]', '[data-testid="selection-card"]');
    await checkNoRectOverlap(cdp, '[data-testid="radio-feed"]', '[data-testid="quick-roster-strip"]');
    await checkNoRectOverlap(cdp, '[data-testid="radio-feed"]', '[data-testid="objective-banner"]');

    // Check tactical pins survive focusing Flag B
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await sleep(300);
    await waitFrames(cdp, 4);
    const pinCountAtB = await cdp.eval('window.__SCARPLINE_DEBUG__.getTacticalPinCount()');
    console.log(`Tactical pin count at Flag B: ${pinCountAtB}`);
    if (pinCountAtB < 3) {
      throw new Error(`Expected getTacticalPinCount() >= 3 at Flag B, got ${pinCountAtB}`);
    }

    if (captureScreenshots) {
      const pMenu = join(SCREENSHOT_DIR, 'e2e_kompakt_flag_b.png');
      const sz = await cdp.screenshot(pMenu);
      console.log(`Captured e2e_kompakt_flag_b.png (${sz} bytes)`);
      if (!pngBufferLooksNonBlank(readFileSync(pMenu))) throw new Error('e2e_kompakt_flag_b.png looks blank!');
    }

    // FloorView (F) + CoverLens (V) + Artillery button check
    await cdp.pressKey('f', 'KeyF', 70);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().floorViewActive === true', 5000);
    await cdp.pressKey('f', 'KeyF', 70);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().floorViewActive === false', 5000);

    await cdp.pressKey('v', 'KeyV', 86);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().coverLensActive === true', 5000);
    await cdp.pressKey('v', 'KeyV', 86);
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().coverLensActive === false', 5000);

    await cdp.waitFor('document.querySelector(\'[data-testid="artillery-btn"]\')?.disabled === false', 5000);
    await cdp.clickSelector('[data-testid="artillery-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeTool === "ARTILLERY"', 5000);
    await cdp.mouseClick(640, 360, 'left');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getArtilleryStrikeCount() >= 1', 5000);

    // DE <-> EN toggle, Save/Load, AAR modals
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

    // Assert zero errors & requests
    if (consoleErrors.length > 0) {
      throw new Error(`Console errors (${consoleErrors.length}):\n${consoleErrors.join('\n')}`);
    }
    if (consoleShaderWarnings.length > 0) {
      throw new Error(`WebGL/Shader warnings (${consoleShaderWarnings.length}):\n${consoleShaderWarnings.join('\n')}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`Page errors (${pageErrors.length}):\n${pageErrors.join('\n')}`);
    }
    if (externalRequests.length > 0) {
      throw new Error(`External requests detected: ${externalRequests.join(', ')}`);
    }
    if (failedRequests.length > 0) {
      throw new Error(`Failed requests detected: ${failedRequests.join(', ')}`);
    }

    console.log(
      `PASS [KOMPAKT]: 0 console errors, 0 shader warnings, 0 page errors, 0 failed/external requests | models=${initInfo.loadedModels} (soldiers=${initInfo.loadedSoldiers}), props=${initInfo.loadedProps}, pins=${pinCountAtB}, strip=${stripCheck.pillCount}, audio=${skirmishStart.audioLoaded}`
    );
    return {
      quality: initInfo.quality,
      cameraMode: initInfo.cameraMode,
      cameraZoom: initInfo.state.cameraZoom,
      loadedModels: initInfo.loadedModels,
      loadedSoldiers: initInfo.loadedSoldiers,
      loadedProps: initInfo.loadedProps,
      pinCount: pinCountAtB,
      soldierStripPills: stripCheck.pillCount,
      soldierStripClipped: false,
      audioLoaded: skirmishStart.audioLoaded,
      consoleErrors: 0,
      shaderWarnings: 0,
      pageErrors: 0,
      failedRequests: 0,
      externalRequests: 0,
    };
  } finally {
    cdp.close();
    chrome.cleanup();
    await sleep(800);
  }
}

async function runAaaSmoke(targetUrl, port) {
  console.log(`\n=== E2E Run 2: ?quality=aaa smoke run (${targetUrl}) ===`);
  const chrome = await launchChrome(port, 1280, 720);
  const cdp = new CdpClient(chrome.wsUrl);
  const consoleErrors = [];
  const consoleShaderWarnings = [];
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

    attachListeners(cdp, consoleErrors, consoleShaderWarnings, pageErrors, externalRequests, failedRequests, PREVIEW_URL);

    await cdp.send('Page.navigate', { url: targetUrl });
    await cdp.waitFor('window.__SCARPLINE_DEBUG__ && document.getElementById("game-canvas")', 180000, 1000);
    await cdp.waitFor(
      'window.__SCARPLINE_DEBUG__.getLoadedModelsCount() >= 14 && window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount() >= 2 && window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount() >= 6',
      300000,
      1000
    );
    await sleep(1500);
    await waitFrames(cdp, 2);

    const aaaInfo = await cdp.eval(`(() => ({
      quality: window.__SCARPLINE_DEBUG__.getQuality(),
      cameraMode: window.__SCARPLINE_DEBUG__.getCameraMode(),
      loadedModels: window.__SCARPLINE_DEBUG__.getLoadedModelsCount(),
      loadedSoldiers: window.__SCARPLINE_DEBUG__.getLoadedSoldierModelsCount(),
      loadedBaseModels: window.__SCARPLINE_DEBUG__.getLoadedBaseModelsCount(),
      loadedProps: window.__SCARPLINE_DEBUG__.getLoadedPropModelsCount(),
      renderStats: window.__SCARPLINE_DEBUG__.getRenderStats(),
      state: window.__SCARPLINE_DEBUG__.getState(),
    }))()`);
    console.log('AAA initial info:', JSON.stringify(aaaInfo));
    if (aaaInfo.quality !== 'AAA') {
      throw new Error(`Expected quality === 'AAA', got ${aaaInfo.quality}`);
    }
    if (aaaInfo.cameraMode !== 'PERSPECTIVE') {
      throw new Error(`Expected PERSPECTIVE in AAA, got ${aaaInfo.cameraMode}`);
    }
    if (!aaaInfo.renderStats?.webglActive) {
      throw new Error(`Expected active WebGL in AAA, got ${JSON.stringify(aaaInfo.renderStats)}`);
    }

    // Start skirmish briefly so EffectComposer + GTAOPass + UnrealBloomPass + AgX render live 3D battlefield frames
    await cdp.clickSelector('[data-testid="start-skirmish-btn"]');
    await cdp.waitFor('window.__SCARPLINE_DEBUG__.getState().activeModal === "NONE"', 60000, 500);
    await sleep(1500);
    await cdp.eval('window.__SCARPLINE_DEBUG__.focusFlag("B")');
    await sleep(1000);
    await waitFrames(cdp, 2);

    const outPath = join(SCREENSHOT_DIR, 'e2e_aaa_smoke.png');
    const sz = await cdp.screenshot(outPath);
    const buf = readFileSync(outPath);
    console.log(`Captured AAA smoke frame e2e_aaa_smoke.png (${sz} bytes)`);
    if (!pngBufferLooksNonBlank(buf)) {
      throw new Error(`AAA smoke screenshot appears blank (${sz} bytes)`);
    }

    if (consoleErrors.length > 0) {
      throw new Error(`AAA Console errors (${consoleErrors.length}):\n${consoleErrors.join('\n')}`);
    }
    if (consoleShaderWarnings.length > 0) {
      throw new Error(`AAA WebGL/Shader warnings (${consoleShaderWarnings.length}):\n${consoleShaderWarnings.join('\n')}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`AAA Page errors (${pageErrors.length}):\n${pageErrors.join('\n')}`);
    }
    if (externalRequests.length > 0) {
      throw new Error(`AAA External requests: ${externalRequests.join(', ')}`);
    }
    if (failedRequests.length > 0) {
      throw new Error(`AAA Failed requests: ${failedRequests.join(', ')}`);
    }

    console.log(
      `PASS [AAA]: 0 console/shader/page errors, 0 failed/external requests, non-blank ${sz} bytes, drawCalls=${aaaInfo.renderStats.drawCalls}, tris=${aaaInfo.renderStats.triangles}`
    );
    return {
      quality: aaaInfo.quality,
      loadedModels: aaaInfo.loadedModels,
      loadedSoldiers: aaaInfo.loadedSoldiers,
      loadedProps: aaaInfo.loadedProps,
      screenshotBytes: sz,
      drawCalls: aaaInfo.renderStats.drawCalls,
      triangles: aaaInfo.renderStats.triangles,
      consoleErrors: 0,
      shaderWarnings: 0,
      pageErrors: 0,
      failedRequests: 0,
    };
  } finally {
    cdp.close();
    chrome.cleanup();
    await sleep(800);
  }
}

async function runLauncherServerCheck() {
  console.log('\n=== E2E Run 3: Start-Scarpline.command Node server check ===');
  const distAssetsDir = join(PROJECT_DIR, 'dist', 'assets');
  const glbFile = readdirSync(distAssetsDir).find((f) => f.endsWith('.glb'));
  if (!glbFile) throw new Error(`No .glb file found in ${distAssetsDir}`);

  // Provide a no-op `open` binary so launching the macOS script on Linux stays headless
  const shimDir = mkdtempSync(join(tmpdir(), 'scarpline-shim-'));
  writeFileSync(join(shimDir, 'open'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(shimDir, 'open'), 0o755);

  const proc = spawn('bash', [join(PROJECT_DIR, 'Start-Scarpline.command')], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  proc.stdout.on('data', (d) => (stdoutBuf += String(d)));
  proc.stderr.on('data', (d) => (stderrBuf += String(d)));

  try {
    const start = Date.now();
    let match = null;
    while (Date.now() - start < 10000) {
      match = stdoutBuf.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) break;
      await sleep(100);
    }
    if (!match) {
      throw new Error(`Start-Scarpline.command did not print local URL. stdout=${stdoutBuf} stderr=${stderrBuf}`);
    }
    const port = Number(match[1]);
    const base = `http://127.0.0.1:${port}`;
    console.log(`Launcher server listening on ${base}`);

    const rRoot = await fetch(`${base}/`);
    if (rRoot.status !== 200 || !(rRoot.headers.get('content-type') || '').includes('text/html')) {
      throw new Error(`GET / failed: status=${rRoot.status} ct=${rRoot.headers.get('content-type')}`);
    }

    const rManifest = await fetch(`${base}/custom-assets/manifest.json`);
    if (rManifest.status !== 200) {
      throw new Error(`GET /custom-assets/manifest.json failed: status=${rManifest.status}`);
    }
    const manifestJson = await rManifest.json();
    const keys = Object.keys(manifestJson);
    if (!keys.includes('soldier_west') || !keys.includes('hq') || !keys.includes('leopard')) {
      throw new Error(`Unexpected manifest keys: ${keys.join(',')}`);
    }

    const rGlb = await fetch(`${base}/assets/${glbFile}`);
    const glbCt = rGlb.headers.get('content-type') || '';
    if (rGlb.status !== 200 || glbCt !== 'model/gltf-binary') {
      throw new Error(`GET /assets/${glbFile} failed: status=${rGlb.status} ct=${glbCt}`);
    }

    const rMissingCustom = await rawHttpGet(port, '/custom-assets/does_not_exist.glb');
    if (rMissingCustom.statusCode !== 404) {
      throw new Error(`Expected 404 for missing custom asset, got ${rMissingCustom.statusCode}`);
    }

    const rTraversal1 = await rawHttpGet(port, '/custom-assets/..%2Fpackage.json');
    if (rTraversal1.statusCode !== 403 && rTraversal1.statusCode !== 404) {
      throw new Error(`Path traversal check 1 failed: got ${rTraversal1.statusCode}`);
    }

    const rTraversal2 = await rawHttpGet(port, '/custom-assets/../../etc/passwd');
    if (rTraversal2.statusCode !== 403 && rTraversal2.statusCode !== 404) {
      throw new Error(`Path traversal check 2 failed: got ${rTraversal2.statusCode}`);
    }

    console.log(
      `PASS [launcher]: / (200 HTML), /custom-assets/manifest.json (200, ${keys.length} keys), /assets/${glbFile} (200 ${glbCt}), traversal blocked (${rTraversal1.statusCode}/${rTraversal2.statusCode}), missing custom 404`
    );
    return {
      glbFile,
      glbContentType: glbCt,
      manifestKeys: keys.length,
      traversalStatus: [rTraversal1.statusCode, rTraversal2.statusCode],
    };
  } finally {
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    await sleep(300);
    try {
      rmSync(shimDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  if (!existsSync(CHROME_BIN)) throw new Error(`Chrome not found at ${CHROME_BIN}`);
  mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const modeFilter = (process.env.E2E_MODE || 'all').toLowerCase();
  const runPreview = modeFilter === 'all' || modeFilter === 'kompakt' || modeFilter === 'preview';
  const runAaa = modeFilter === 'all' || modeFilter === 'aaa';
  const runLauncher = modeFilter === 'all' || modeFilter === 'launcher';

  let preview = null;
  let previewLog = '';
  let exitCode = 0;
  try {
    const results = {};
    if (runPreview || runAaa) {
      const viteBin = join(PROJECT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
      preview = spawn(
        process.execPath,
        [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
        { cwd: PROJECT_DIR, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      preview.stdout.on('data', (d) => (previewLog += String(d)));
      preview.stderr.on('data', (d) => (previewLog += String(d)));
      await waitForHttp(PREVIEW_URL, 15000);
    }

    if (runPreview) {
      results.kompakt = await runKompakt(PREVIEW_URL, 9222, true);
    }
    if (runAaa) {
      results.aaa = await runAaaSmoke(`${PREVIEW_URL}/?quality=aaa`, 9223);
    }
    if (runLauncher) {
      results.launcher = await runLauncherServerCheck();
    }

    console.log('\n=== E2E AAA SUMMARY ===');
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
