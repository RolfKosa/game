# Eigene 3D-Modelle aus Higgsfield (`.glb`) in Scarpline einbinden

Scarpline nutzt ein **Zero-`blob:`-GLB-System** ([`src/view/modelLibrary.ts`](../../view/modelLibrary.ts)), damit eingebettete Texturen sowohl im lokalen Browser als auch in strengen HTML-Vorschauen (z. B. Google Drive) zuverlässig geladen werden. Eigene `.glb`-Exporte aus deinem **Higgsfield-Abo** (`3D Jutsu`, `Image-to-3D` oder **Higgsfield for Blender**) lassen sich direkt als Ersatz ablegen.

## 1. Vorhandene Asset-Dateien (Austausch 1:1)

| Datei | Einsatz | Empf. Polygonlimit | Ziel-Dateigröße |
| --- | --- | --- | --- |
| `leopard.glb` | Kampfpanzer West (`LEOPARD_2A7V`) | 10.000–30.000 Tris | ≤ 900 KB |
| `bradley.glb` | Schützenpanzer West (`BRADLEY`) | 10.000–30.000 Tris | ≤ 1,1 MB |
| `t90.glb` | Kampfpanzer Ost (`T90`) | 10.000–30.000 Tris | ≤ 900 KB |
| `bmp3.glb` | Schützenpanzer Ost (`BMP3`) | 10.000–30.000 Tris | ≤ 900 KB |
| `lorry.glb` | Versorgungs-/Munitions-Lkw | 10.000–30.000 Tris | ≤ 1,2 MB |
| `digger.glb` | Pionier-Bagger (`DIGGER`) | 10.000–30.000 Tris | ≤ 900 KB |
| `wrecked_car.glb` | Zerstörtes Zivilfahrzeug (Dorf/Straße) | 1.500–3.500 Tris | ≤ 350 KB |
| `field_generator.glb` | Feldgenerator (Basisgebäude) | 1.500–3.000 Tris | ≤ 300 KB |
| `farm_tractor.glb` | Landwirtschaftlicher Traktor (Felder) | 1.500–3.500 Tris | ≤ 350 KB |

## 2. Export-Workflow aus Higgsfield
1. **Erzeugen & Herunterladen**: Erstelle das gewünschte Objekt in Higgsfield (`Image-to-3D` oder `3D Jutsu`, bzw. über das Blender-Add-on). Wähle beim Export das Format **`.glb`** mit eingebetteter Textur (Albedo/BaseColor als JPEG oder PNG).
   - **Tipp für Props:** Nutze einen niedrigen Face-Limit-Wert (~2.000–3.000 Tris), damit `Scarpline-Sofortstart.html` unter 12 MB bleibt und 60 FPS hält.
   - **Tipp für Soldaten:** Scarpline rendert bis zu 512 Infanteristen instanziiert; falls du ein eigenes Soldaten-GLB testen willst, sollte es ungeriggt/statisch ≤ 1.200 Tris sein oder erst in Blender per *Decimate* reduziert werden.
2. **Ersetzen**: Kopiere deine Exportdatei in `scripts/_raw/models/<dateiname>.glb` (oder direkt in `src/assets/models/<dateiname>.glb` falls schon komprimiert).
3. **Texturkompression & Re-Build**:
   ```bash
   python3 scripts/optimize_assets.py --props-only   # für die 3 Props
   # oder ohne Flag für alle Modelle in scripts/_raw/models/
   npm run build
   npm run build:singlefile && cp dist-singlefile/index.html Scarpline-Sofortstart.html && rm -rf dist-singlefile
   ```
4. **Ausrichtung prüfen**: Falls ein eigenes Modell nach dem Import seitwärts oder rückwärts zeigt, passe `rotY` im entsprechenden Eintrag von `MODEL_SPECS` bzw. `PROP_SPECS` in `src/view/modelLibrary.ts` an (`0`, `Math.PI / 2`, `-Math.PI / 2` oder `Math.PI`).

> **Hinweis zu Higgsfield-API vs. Abo:** Das Higgsfield-Web-Abo und die Higgsfield-API werden getrennt abgerechnet. Die eingebauten Skripte nutzen deshalb automatisch deinen vorhandenen `fal.ai`-Key (mit Tripo/Trellis-Endpunkten), während du deine Abo-Exporte jederzeit lokal über diesen Ordner einbinden kannst.
