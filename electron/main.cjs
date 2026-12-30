'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  protocol,
  session,
  shell,
} = require('electron');

const APP_NAME = 'Scarpline';
const APP_PROTOCOL = 'scarpline';
const APP_HOST = 'app';
const APP_ORIGIN = `${APP_PROTOCOL}://${APP_HOST}`;

// Ensure consistent userData path on macOS (~/Library/Application Support/Scarpline) in both dev and packaged runs.
app.setName(APP_NAME);

// Chromium Metal / WebGPU switches MUST be appended before app.whenReady().
app.commandLine.appendSwitch('enable-unsafe-webgpu');
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('use-angle', 'metal');
}
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');

// Register secure-context custom protocol BEFORE app.whenReady() so navigator.gpu is enabled.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ktx2': 'image/ktx2',
  '.hdr': 'image/vnd.radiance',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
});

let mainWindow = null;

function getDistDir() {
  return path.resolve(__dirname, '..', 'dist');
}

function getBundledCustomAssetsDir() {
  return app.isPackaged
    ? path.resolve(process.resourcesPath, 'custom-assets')
    : path.resolve(__dirname, '..', 'custom-assets');
}

function getUserCustomAssetsDir() {
  return path.resolve(app.getPath('userData'), 'custom-assets');
}

function ensureDirExists(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch (err) {
    console.error(`[scarpline] Failed to create directory ${dirPath}:`, err);
  }
}

function resolveRealRoot(dirPath) {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function isWithin(target, base) {
  return target === base || target.startsWith(base + path.sep);
}

function isInternalAppUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === `${APP_PROTOCOL}:` && parsed.hostname === APP_HOST;
  } catch {
    return false;
  }
}

function isSafeExternalHttps(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isTrustedIpcEvent(event) {
  const frameUrl = event?.senderFrame?.url || '';
  return isInternalAppUrl(frameUrl);
}

function textResponse(status, message) {
  return new Response(message, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function serveFileFromRoot(request, candidate, realRoot, cacheControl) {
  let stat;
  try {
    stat = await fs.promises.stat(candidate);
  } catch {
    return { matched: false, response: null };
  }
  if (!stat.isFile()) {
    return { matched: false, response: null };
  }

  let realCandidate;
  try {
    realCandidate = await fs.promises.realpath(candidate);
  } catch {
    return { matched: false, response: null };
  }

  if (!isWithin(realCandidate, realRoot)) {
    return { matched: true, response: textResponse(403, 'Forbidden') };
  }

  const ext = path.extname(realCandidate).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'Accept-Ranges': 'bytes',
  };

  let data;
  try {
    data = await fs.promises.readFile(realCandidate);
  } catch {
    return { matched: true, response: textResponse(404, 'Not found') };
  }

  const isHead = (request.method || 'GET').toUpperCase() === 'HEAD';
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const total = data.length;
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), total - 1) : total - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= total) {
        return {
          matched: true,
          response: new Response(null, {
            status: 416,
            headers: {
              'Content-Range': `bytes */${total}`,
              'Cache-Control': cacheControl,
            },
          }),
        };
      }
      const slice = data.subarray(start, end + 1);
      headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
      headers['Content-Length'] = String(slice.length);
      return {
        matched: true,
        response: new Response(isHead ? null : slice, { status: 206, headers }),
      };
    }
  }

  headers['Content-Length'] = String(data.length);
  return {
    matched: true,
    response: new Response(isHead ? null : data, { status: 200, headers }),
  };
}

function registerProtocolHandler(distDir, userCustomAssetsDir, bundledCustomAssetsDir) {
  const realDistDir = resolveRealRoot(distDir);
  const realUserCustomDir = resolveRealRoot(userCustomAssetsDir);
  const realBundledCustomDir = resolveRealRoot(bundledCustomAssetsDir);

  protocol.handle(APP_PROTOCOL, async (request) => {
    let parsed;
    try {
      parsed = new URL(request.url);
    } catch {
      return textResponse(400, 'Bad Request');
    }

    if (parsed.hostname !== APP_HOST) {
      return textResponse(404, 'Not found');
    }

    let reqPath;
    try {
      reqPath = decodeURIComponent(parsed.pathname || '/');
    } catch {
      return textResponse(400, 'Bad Request');
    }

    if (reqPath.includes('\0') || reqPath.includes('\\')) {
      return textResponse(400, 'Bad Request');
    }

    // 1) /custom-assets/* -> userData override directory first, then bundled resources.
    if (reqPath === '/custom-assets' || reqPath.startsWith('/custom-assets/')) {
      const rel = reqPath.replace(/^\/custom-assets\/?/, '');
      if (!rel) {
        return textResponse(404, 'Not found');
      }

      const userCandidate = path.resolve(userCustomAssetsDir, rel);
      if (!isWithin(userCandidate, userCustomAssetsDir)) {
        return textResponse(403, 'Forbidden');
      }
      const userResult = await serveFileFromRoot(
        request,
        userCandidate,
        realUserCustomDir,
        'no-store',
      );
      if (userResult.matched) {
        return userResult.response;
      }

      const bundledCandidate = path.resolve(bundledCustomAssetsDir, rel);
      if (!isWithin(bundledCandidate, bundledCustomAssetsDir)) {
        return textResponse(403, 'Forbidden');
      }
      const bundledResult = await serveFileFromRoot(
        request,
        bundledCandidate,
        realBundledCustomDir,
        'no-store',
      );
      if (bundledResult.matched) {
        return bundledResult.response;
      }

      return textResponse(404, 'Not found');
    }

    // 2) Application bundle served from dist/.
    const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const candidate = path.resolve(distDir, rel);
    if (!isWithin(candidate, distDir)) {
      return textResponse(403, 'Forbidden');
    }

    const result = await serveFileFromRoot(request, candidate, realDistDir, 'no-cache');
    if (result.matched) {
      return result.response;
    }

    // Never fall back to index.html for missing static assets.
    if (path.extname(candidate)) {
      return textResponse(404, 'Not found');
    }

    const indexResult = await serveFileFromRoot(
      request,
      path.join(distDir, 'index.html'),
      realDistDir,
      'no-cache',
    );
    if (indexResult.matched) {
      return indexResult.response;
    }

    return textResponse(404, 'Not found');
  });
}

async function openCustomAssetsFolder(userCustomAssetsDir) {
  ensureDirExists(userCustomAssetsDir);
  return shell.openPath(userCustomAssetsDir);
}

function buildApplicationMenu(userCustomAssetsDir) {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              {
                label: 'Custom Assets Folder...',
                accelerator: 'CmdOrCtrl+Shift+O',
                click: () => {
                  void openCustomAssetsFolder(userCustomAssetsDir);
                },
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : [
          {
            label: 'File',
            submenu: [
              {
                label: 'Custom Assets Folder...',
                accelerator: 'CmdOrCtrl+Shift+O',
                click: () => {
                  void openCustomAssetsFolder(userCustomAssetsDir);
                },
              },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]),
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Window',
      submenu: isMac
        ? [
            { role: 'minimize' },
            { role: 'zoom' },
            { type: 'separator' },
            { role: 'front' },
            { type: 'separator' },
            { role: 'close' },
          ]
        : [{ role: 'minimize' }, { role: 'close' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: APP_NAME,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#0e1114',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalHttps(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isInternalAppUrl(url)) {
      event.preventDefault();
      if (isSafeExternalHttps(url)) {
        void shell.openExternal(url);
      }
    }
  });

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  void win.loadURL(`${APP_ORIGIN}/index.html`);
  mainWindow = win;
  return win;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    } else if (app.isReady()) {
      createMainWindow();
    }
  });

  app.whenReady().then(() => {
    const distDir = getDistDir();
    const userCustomAssetsDir = getUserCustomAssetsDir();
    const bundledCustomAssetsDir = getBundledCustomAssetsDir();

    ensureDirExists(userCustomAssetsDir);
    registerProtocolHandler(distDir, userCustomAssetsDir, bundledCustomAssetsDir);

    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === 'fullscreen' || permission === 'pointerLock');
    });

    ipcMain.handle('open-custom-assets', (event) => {
      if (!isTrustedIpcEvent(event)) {
        return 'Untrusted sender';
      }
      return openCustomAssetsFolder(userCustomAssetsDir);
    });

    ipcMain.handle('get-gpu-info', (event) => {
      if (!isTrustedIpcEvent(event)) {
        return null;
      }
      return app.getGPUInfo('basic');
    });

    buildApplicationMenu(userCustomAssetsDir);
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
