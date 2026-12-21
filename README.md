# Scarpline v3.0 (macOS Apple Silicon Edition)

Ein eigenständiges **3D-isometrisches Echtzeit-Taktik-RTS** für moderne Gefechte um Höhenzüge, Schützengräben und verbundene Waffen, optimiert für **macOS auf Apple Silicon (M1–M4)** — mit **echten ElevenLabs-Waffensounds & deutschen Funksprüchen**, **echten texturierten fal.ai 3D-`.glb`-Fahrzeugmodellen**, **fotorealistischen PBR-Texturen**, **Bootcamp-Tutorial** und **glasklarer Karten-Orientierung**.

Komplett **offline spielbar** — alle Sounds, Funksprüche, 3D-Modelle, Texturen und Porträts sind fest eingebettet (null externe Laufzeit-Anfragen!).

## Sofort starten (Mac)

1. **Ohne Einrichtung & ohne macOS-Warnung:** Doppelklick auf **`Scarpline-Sofortstart.html`** (~8,6 MB).
2. **Mit lokalem Starter (`Start-Scarpline.command`):** Bei macOS 15+ beim ersten Mal unter *Systemeinstellungen → Datenschutz & Sicherheit → „Dennoch öffnen“* freigeben.

Siehe auch `START-ANLEITUNG.txt`.

## Neu in v3.0

- **Echter Kino-Sound & deutscher Militärfunk (ElevenLabs):**
  - 13 echte SFX (Sturmgewehr, MG, 30-mm-MK, 120-mm-Panzerkanone, RPG, Explosionen, Artillerie-Pfeifton, C-RAM, Rauch, FPV-Loop, Schlachtfeld-Wind) mit **echter Schallgeschwindigkeits-Verzögerung (`343 m/s`)**.
  - 10 gesprochene **deutsche Soldaten-Funksprüche** über Web-Audio-Bandpass/Squelch-Funkfilter.
- **Echte 3D-Modelle, fotorealistische Texturen & Porträts (fal.ai):**
  - 6 optimierte, texturierte **`.glb`-3D-Modelle** (`Leopard 2A7V`, `Bradley`, `T-90`, `BMP-3`, `Nachschub-LKW`, `Bagger`), nahtlos per `GLTFLoader.parse()` geladen (`file://`-sicher!).
  - 5 nahtlose fotorealistische `512×512` PBR-Texturen (Gras/Schlamm, Ackerboden, Asphalt, Putz/Backstein, Dachziegel) mit Sobel-Bump-Maps.
  - Scharfe **Einheiten-Porträts** in Bau-Palette und Truppkarte.
- **Glasklare Karten-Orientierung & wuchtiges Schießen:**
  - Näherer Start-Zoom (`1.38`), `1,25×` klarere Soldaten-Skalierung.
  - Große 3D-Schilder über **Flagge A / B / C** (mit Fortschrittsbalken) & über eigenen Basisgebäuden (**`★ HQ`**, **`KASERNE`**, **`FABRIK`**, **`FORSCHUNG`**, **`LAZARETT`** — Klick öffnet direkt die Produktion!).
  - Immer sichtbare **Ziel-Anzeige oben links** (`Nächstes Ziel` + `Hinfliegen`), **Live-Funkspruch-Ticker** (klickbar) & **Bildschirmrand-Warnpfeile**.
  - Helle, lange **Leuchtspur-Garben**, rauchende RPG-Raketen, Einschlag-Staub & Funken sowie **`💥 Artillerie-Schlag`** (`180` Nachschub, `35 s` Cooldown, Rauchmarker → Pfeifton → 5-Schuss-Salve mit Kratern!).

## Enthaltene Kernsysteme (alle 7 + Bootcamp)

Smart-AI-Soldaten & 8 Taktik-Drills · Echte 3D-Deckungslinse (`Option`/`V`) · Freies 3D-Grabenziehen & Anti-FPV-Netze · 3-stufige Sanitäter-Rettungskette (Trage → Solo-Ziehen → Seil-Wurf) · FPV-Drohnen (Ego-Flug, 150-m-Jamming, HQ C-RAM) · Physische LKW-Konvois & 6 Basisgebäude · Begehbare/zerstörbare Gebäude (`FloorView`, Taste `F`) · **6-Schritte-Bootcamp** & **`Anfänger`-Modus** · **DE/EN** · **Save/Load (LocalStorage + JSON)** · **3-Tab `ANALYSE`**.

## Weiterentwicklung (Entwickler)

```bash
npm install
npm run dev              # Lokaler Entwicklungsserver
npm run typecheck        # TypeScript Strict Check
npm test                 # Vitest Simulations-Testsuite (18 Tests)
npm run build            # Produktions-Build (dist/)
npm run build:singlefile # Einzeldatei-HTML (dist-singlefile/index.html)
```
