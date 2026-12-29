#!/usr/bin/env bash
# =====================================================================
#  Scarpline — Lokaler macOS-Starter (AAA Edition, Apple Silicon & Intel)
#  Startet das Spiel offline im Browser inklusive custom-assets/-Unterstützung.
# =====================================================================
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST_DIR="$SCRIPT_DIR/dist"
CUSTOM_DIR="$SCRIPT_DIR/custom-assets"

# macOS Quarantine-Flag leise entfernen, falls per ZIP/Drive geladen
if command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine "$SCRIPT_DIR" 2>/dev/null || true
fi

echo ""
echo "====================================================="
echo "  SCARPLINE — Lokaler Starter für macOS (AAA Edition)"
echo "====================================================="
echo ""

if [ ! -f "$DIST_DIR/index.html" ]; then
  echo "FEHLER: dist/index.html wurde nicht gefunden!"
  echo "Bitte entpacke das vollständige scarpline-mac.zip und starte"
  echo "Start-Scarpline.command direkt aus dem Ordner Scarpline-Mac."
  echo ""
  if [ -t 0 ]; then
    read -r -p "Enter drücken zum Schließen ..."
  fi
  exit 1
fi

# 1. Bevorzugt: Node.js (falls installiert) — kein macOS Xcode-Popup!
if command -v node >/dev/null 2>&1; then
  echo "Starte lokalen Server mit Node.js ..."
  SERVE_DIR="$DIST_DIR" CUSTOM_DIR="$CUSTOM_DIR" node -e '
    const http = require("http");
    const fs = require("fs");
    const path = require("path");
    const { execFile } = require("child_process");

    const root = path.resolve(process.env.SERVE_DIR);
    const customRoot = path.resolve(process.env.CUSTOM_DIR || path.join(root, "..", "custom-assets"));
    const realRoot = fs.realpathSync(root);
    const realCustomRoot = fs.existsSync(customRoot) ? fs.realpathSync(customRoot) : customRoot;

    const mime = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon",
      ".wasm": "application/wasm",
      ".glb": "model/gltf-binary",
      ".gltf": "model/gltf+json",
      ".ktx2": "image/ktx2",
      ".mp3": "audio/mpeg",
    };

    function sendError(res, code, msg) {
      res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end(msg);
    }

    function isWithin(target, base) {
      return target === base || target.startsWith(base + path.sep);
    }

    function serveFile(res, candidate, realBase) {
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) return false;
        const realCandidate = fs.realpathSync(candidate);
        if (!isWithin(realCandidate, realBase)) {
          sendError(res, 403, "Forbidden");
          return true;
        }
        const ext = path.extname(realCandidate).toLowerCase();
        const data = fs.readFileSync(realCandidate);
        res.writeHead(200, {
          "Content-Type": mime[ext] || "application/octet-stream",
          "Cache-Control": "no-store",
        });
        res.end(data);
        return true;
      } catch {
        return false;
      }
    }

    const server = http.createServer((req, res) => {
      const rawUrl = (req.url || "/").split("?")[0].split("#")[0];
      let reqUrl;
      try {
        reqUrl = decodeURIComponent(rawUrl);
      } catch {
        sendError(res, 400, "Bad Request");
        return;
      }
      if (reqUrl.includes("\0")) {
        sendError(res, 400, "Bad Request");
        return;
      }

      // 1) /custom-assets/* -> $SCRIPT_DIR/custom-assets/ (strikter Path-Traversal-Schutz, kein index.html-Fallback)
      if (reqUrl === "/custom-assets" || reqUrl.startsWith("/custom-assets/")) {
        const rel = reqUrl.replace(/^\/custom-assets\/?/, "");
        const candidate = path.resolve(customRoot, rel);
        if (!isWithin(candidate, customRoot)) {
          sendError(res, 403, "Forbidden");
          return;
        }
        if (!rel || !serveFile(res, candidate, realCustomRoot)) {
          sendError(res, 404, "Not found");
        }
        return;
      }

      // 2) Reguläre Runtime-Dateien aus dist/
      const rel = reqUrl === "/" ? "index.html" : reqUrl.replace(/^\/+/, "");
      const candidate = path.resolve(root, rel);
      if (!isWithin(candidate, root)) {
        sendError(res, 403, "Forbidden");
        return;
      }
      if (serveFile(res, candidate, realRoot)) return;

      // Fehlendes statisches Asset -> 404 statt HTML-Fallback
      if (path.extname(candidate)) {
        sendError(res, 404, "Not found");
        return;
      }

      if (!serveFile(res, path.join(root, "index.html"), realRoot)) {
        sendError(res, 404, "Not found");
      }
    });

    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}/`;
      console.log(`\nSpiel läuft unter: ${url}`);
      console.log("Eigene Modelle unter custom-assets/ sind aktiv.");
      console.log("Dieses Fenster einfach offen lassen während du spielst.");
      console.log("Zum Beenden hier Strg+C drücken oder Fenster schließen.\n");
      execFile("open", [url], () => {});
    });
  '
  exit $?
fi

# 2. Alternative: Python 3 nur nutzen, wenn Xcode CLT bereits vorhanden ist (verhindert Mac-Install-Popup!)
if command -v xcode-select >/dev/null 2>&1 && xcode-select -p >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  echo "Starte lokalen Server mit Python 3 ..."
  SERVE_DIR="$DIST_DIR" CUSTOM_DIR="$CUSTOM_DIR" python3 - <<'PY'
import http.server
import os
import posixpath
import threading
import subprocess
import time
from urllib.parse import unquote

ROOT = os.path.realpath(os.environ["SERVE_DIR"])
CUSTOM_ROOT = os.path.realpath(os.environ.get("CUSTOM_DIR", os.path.join(ROOT, "..", "custom-assets")))

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".ktx2": "image/ktx2",
    ".mp3": "audio/mpeg",
}

def is_within(candidate: str, base: str) -> bool:
    try:
        return os.path.commonpath([candidate, base]) == base
    except ValueError:
        return False

def safe_join(base: str, rel: str):
    cleaned = rel.replace("\\", "/")
    if "\x00" in cleaned:
        return None, 400
    norm_rel = posixpath.normpath("/" + cleaned).lstrip("/")
    if not norm_rel:
        return None, 404
    candidate = os.path.realpath(os.path.join(base, *norm_rel.split("/")))
    if not is_within(candidate, base):
        return None, 403
    return candidate, 200

class ScarplineHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _send_error(self, code: int, msg: str):
        body = msg.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_file(self, filepath: str):
        ext = os.path.splitext(filepath)[1].lower()
        ctype = MIME.get(ext, "application/octet-stream")
        try:
            with open(filepath, "rb") as f:
                data = f.read()
        except OSError:
            self._send_error(404, "Not found")
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _handle(self):
        raw_path = self.path.split("?", 1)[0].split("#", 1)[0]
        try:
            req_path = unquote(raw_path)
        except Exception:
            self._send_error(400, "Bad Request")
            return
        if "\x00" in req_path or "\\" in req_path:
            self._send_error(400, "Bad Request")
            return

        # 1) /custom-assets/* -> $SCRIPT_DIR/custom-assets/
        if req_path == "/custom-assets" or req_path.startswith("/custom-assets/"):
            rel = req_path[len("/custom-assets"):].lstrip("/")
            if not rel:
                self._send_error(404, "Not found")
                return
            candidate, status = safe_join(CUSTOM_ROOT, rel)
            if status != 200 or candidate is None:
                self._send_error(status, "Forbidden" if status == 403 else "Bad Request")
                return
            if not os.path.isfile(candidate):
                self._send_error(404, "Not found")
                return
            self._send_file(candidate)
            return

        # 2) Reguläre Runtime-Dateien aus dist/
        rel = "index.html" if req_path == "/" else req_path.lstrip("/")
        candidate, status = safe_join(ROOT, rel)
        if status != 200 or candidate is None:
            self._send_error(status, "Forbidden" if status == 403 else "Bad Request")
            return
        if os.path.isfile(candidate):
            self._send_file(candidate)
            return
        if os.path.splitext(rel)[1]:
            self._send_error(404, "Not found")
            return
        index_path = os.path.join(ROOT, "index.html")
        if os.path.isfile(index_path):
            self._send_file(index_path)
        else:
            self._send_error(404, "Not found")

    def do_GET(self):
        self._handle()

    def do_HEAD(self):
        self._handle()

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ScarplineHandler)
port = server.server_address[1]
url = f"http://127.0.0.1:{port}/"
print(f"\nSpiel läuft unter: {url}", flush=True)
print("Eigene Modelle unter custom-assets/ sind aktiv.", flush=True)
print("Dieses Fenster einfach offen lassen während du spielst.", flush=True)
print("Zum Beenden hier Strg+C drücken oder Fenster schließen.\n", flush=True)

def open_browser():
    time.sleep(0.6)
    try:
        subprocess.run(["open", url], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        pass

threading.Thread(target=open_browser, daemon=True).start()
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
finally:
    server.server_close()
PY
  exit $?
fi

echo "FEHLER: Weder Node.js noch Python 3 (Xcode Command Line Tools) gefunden."
echo "Bitte installiere Node.js (https://nodejs.org) und starte"
echo "Start-Scarpline.command danach erneut."
echo ""
if [ -t 0 ]; then
  read -r -p "Enter drücken zum Schließen ..."
fi
exit 1
