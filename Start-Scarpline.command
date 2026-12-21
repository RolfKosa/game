#!/usr/bin/env bash
# =====================================================================
#  Scarpline — Einfacher macOS-Starter (Apple Silicon & Intel)
#  Startet das Spiel lokal im Browser ohne Internet & ohne Installation.
# =====================================================================
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST_DIR="$SCRIPT_DIR/dist"
SINGLE_FILE="$SCRIPT_DIR/Scarpline-Sofortstart.html"

# macOS Quarantine-Flag leise entfernen, falls per ZIP/Drive geladen
if command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine "$SCRIPT_DIR" 2>/dev/null || true
fi

echo ""
echo "====================================================="
echo "  SCARPLINE — Lokaler Starter für macOS"
echo "====================================================="
echo ""

SERVE_DIR=""
OPEN_PATH="/"
if [ -f "$DIST_DIR/index.html" ]; then
  SERVE_DIR="$DIST_DIR"
elif [ -f "$SINGLE_FILE" ]; then
  SERVE_DIR="$SCRIPT_DIR"
  OPEN_PATH="/Scarpline-Sofortstart.html"
fi

# 1. Bevorzugt: Node.js (falls installiert) — kein macOS Xcode-Popup!
if [ -n "$SERVE_DIR" ] && command -v node >/dev/null 2>&1; then
  echo "Starte lokalen Server mit Node.js ..."
  SERVE_DIR="$SERVE_DIR" OPEN_PATH="$OPEN_PATH" node -e '
    const http = require("http");
    const fs = require("fs");
    const path = require("path");
    const { execFile } = require("child_process");

    const root = process.env.SERVE_DIR;
    const openPath = process.env.OPEN_PATH || "/";
    const mime = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon",
      ".wasm": "application/wasm",
    };

    const server = http.createServer((req, res) => {
      const reqUrl = decodeURIComponent((req.url || "/").split("?")[0]);
      let filePath = path.join(root, reqUrl === "/" ? "index.html" : reqUrl);
      if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(root, "index.html");
      }
      try {
        const ext = path.extname(filePath).toLowerCase();
        const data = fs.readFileSync(filePath);
        res.writeHead(200, { "Content-Type": mime[ext] || "application/octet-stream", "Cache-Control": "no-store" });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end("Not found");
      }
    });

    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}${openPath}`;
      console.log(`\nSpiel läuft unter: ${url}`);
      console.log("Dieses Fenster einfach offen lassen während du spielst.");
      console.log("Zum Beenden hier Strg+C drücken oder Fenster schließen.\n");
      execFile("open", [url], () => {});
    });
  '
  exit $?
fi

# 2. Alternative: Python 3 nur nutzen, wenn Xcode CLT bereits vorhanden ist (verhindert Mac-Install-Popup!)
if [ -n "$SERVE_DIR" ] && command -v xcode-select >/dev/null 2>&1 && xcode-select -p >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
  URL="http://127.0.0.1:${PORT}${OPEN_PATH}"
  echo "Starte lokalen Server mit Python 3 ..."
  echo "Spiel läuft unter: $URL"
  echo "Dieses Fenster offen lassen während du spielst (Beenden: Strg+C)."
  echo ""
  (sleep 0.6 && open "$URL") &
  cd "$SERVE_DIR" && exec python3 -m http.server "$PORT" --bind 127.0.0.1
fi

# 3. Null-Abhängigkeits-Fallback: Einzeldatei-HTML direkt in Safari/Chrome öffnen!
if [ -f "$SINGLE_FILE" ]; then
  echo "Kein lokaler Server nötig — öffne Einzeldatei-Version direkt im Browser ..."
  open "$SINGLE_FILE"
  echo "Fertig! Scarpline wurde in deinem Standardbrowser geöffnet."
  exit 0
fi

echo "FEHLER: Weder dist/index.html noch Scarpline-Sofortstart.html gefunden."
read -r -p "Enter drücken zum Schließen ..."
exit 1
