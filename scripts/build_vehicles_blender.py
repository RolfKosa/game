#!/usr/bin/env python3
"""
AAA Hard-Surface Military Vehicle, Tactical Prop, Studio Portrait & App Icon Pipeline
for Scarpline (/home/antigravity/RolfKosa/game).

Runs headless inside Blender 4.0.2:
  PYTHONPATH=/opt/pyenv/versions/3.12.16/lib/python3.12/site-packages \
    blender --background --python scripts/build_vehicles_blender.py -- [--only=...]

Outputs:
  - src/assets/models/{leopard,bradley,t90,bmp3,lorry,digger}.glb
  - src/assets/models/{sandbag_wall,barbed_wire_coil,soldier_rifle_kit}.glb
  - src/assets/portraits/{rifle,mg,at,recon,engineer,medic,bradley,leopard,t90,bmp3}.webp
  - build/icon.png
  - /tmp/vehicles_contact.png & /tmp/portraits_contact.png

Coordinate convention (Blender -> glTF export_yup=True):
  - Blender -Y  -> glTF +Z (FORWARD: bumper / gun barrel!)
  - Blender +Z  -> glTF +Y (UP)
  - Blender +X  -> glTF +X (vehicle LEFT side facing forward)
  - Ground contact at Blender Z = 0 -> glTF Y = 0
"""

import os
import sys
import math
import json
import random
import subprocess

# Ensure pyenv site-packages (numpy, PIL) are accessible from system Blender Python
for _candidate in (
    "/opt/pyenv/versions/3.12.16/lib/python3.12/site-packages",
    os.path.expanduser("~/.local/lib/python3.12/site-packages"),
):
    if os.path.isdir(_candidate) and _candidate not in sys.path:
        sys.path.append(_candidate)

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
MODELS_DIR = os.path.join(REPO_ROOT, "src", "assets", "models")
PORTRAITS_DIR = os.path.join(REPO_ROOT, "src", "assets", "portraits")
BUILD_DIR = os.path.join(REPO_ROOT, "build")
TEX_CACHE = "/tmp/scarpline_pbr_tex"
RENDER_TMP = "/tmp/scarpline_renders"

os.makedirs(MODELS_DIR, exist_ok=True)
os.makedirs(PORTRAITS_DIR, exist_ok=True)
os.makedirs(BUILD_DIR, exist_ok=True)
os.makedirs(TEX_CACHE, exist_ok=True)
os.makedirs(RENDER_TMP, exist_ok=True)


# ---------------------------------------------------------------------------
# 1. Procedural High-Craft PBR Texture Synthesizer (NumPy + PIL, lossless PNG)
# ---------------------------------------------------------------------------

def _tileable_fbm(size: int, octaves: int = 5, base_freq: int = 4, seed: int = 1) -> np.ndarray:
    """Fast seamless periodic value-noise FBM in [0, 1]."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 0.5
    total = 0.0
    for o in range(octaves):
        freq = base_freq * (2 ** o)
        grid = rng.random((freq, freq), dtype=np.float32)
        # Tileable bilinear upsample using periodic wrapping
        y = np.linspace(0, freq, size, endpoint=False)
        x = np.linspace(0, freq, size, endpoint=False)
        yi = np.floor(y).astype(np.int32)
        xi = np.floor(x).astype(np.int32)
        yf = (y - yi).astype(np.float32)
        xf = (x - xi).astype(np.float32)
        yf = yf * yf * (3.0 - 2.0 * yf)
        xf = xf * xf * (3.0 - 2.0 * xf)
        yi1 = (yi + 1) % freq
        xi1 = (xi + 1) % freq
        c00 = grid[np.ix_(yi, xi)]
        c10 = grid[np.ix_(yi, xi1)]
        c01 = grid[np.ix_(yi1, xi)]
        c11 = grid[np.ix_(yi1, xi1)]
        top = c00 * (1.0 - xf[None, :]) + c10 * xf[None, :]
        bot = c01 * (1.0 - xf[None, :]) + c11 * xf[None, :]
        layer = top * (1.0 - yf[:, None]) + bot * yf[:, None]
        acc += layer * amp
        total += amp
        amp *= 0.5
    return acc / max(total, 1e-6)


def _height_to_normal(height: np.ndarray, strength: float = 2.0) -> np.ndarray:
    """Convert periodic heightfield [0,1] into tangent-space OpenGL normal uint8 RGB."""
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5 * strength
    # OpenGL normal: +X right, +Y up (image row increases downward, so flip dy sign)
    nx = -dx
    ny = dy
    nz = np.ones_like(height)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    nx /= norm
    ny /= norm
    nz /= norm
    rgb = np.stack([(nx * 0.5 + 0.5), (ny * 0.5 + 0.5), (nz * 0.5 + 0.5)], axis=-1)
    return np.clip(rgb * 255.0, 0, 255).astype(np.uint8)


def _save_png(arr: np.ndarray, path: str, mode: str = "RGB"):
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode=mode).save(path, format="PNG", optimize=True)


def _save_mr(rough: np.ndarray, metal: np.ndarray, ao: np.ndarray | None, path: str):
    """glTF metallicRoughness texture: R=AO (255 default), G=Roughness, B=Metallic (linear)."""
    r = np.ones_like(rough, dtype=np.float32) * 255.0 if ao is None else np.clip(ao * 255.0, 0, 255)
    g = np.clip(rough * 255.0, 0, 255)
    b = np.clip(metal * 255.0, 0, 255)
    _save_png(np.stack([r, g, b], axis=-1), path)


def _add_armor_panel_details(size: int, step: int = 128, rivet_margin: int = 9, rivet_spacing: int = 24):
    """Returns (seam_mask [0..1], rivet_mask [0..1], edge_wear [0..1]) for painted armor."""
    seam = np.zeros((size, size), dtype=np.float32)
    rivet = np.zeros((size, size), dtype=np.float32)
    wear = np.zeros((size, size), dtype=np.float32)

    y, x = np.mgrid[0:size, 0:size]
    # Primary grid panel seams
    dx = np.minimum(x % step, step - (x % step))
    dy = np.minimum(y % step, step - (y % step))
    d = np.minimum(dx, dy)
    seam = np.clip(1.0 - d / 2.2, 0.0, 1.0)
    wear = np.clip(1.0 - np.abs(d - 3.5) / 3.0, 0.0, 1.0)

    # Secondary staggered panel line inside large plates
    mid_y = (y + step // 2) % step
    sub_seam = np.clip(1.0 - np.minimum(mid_y, step - mid_y) / 1.8, 0.0, 1.0)
    # Apply only on alternating columns
    alt = ((x // step) % 2 == 0).astype(np.float32)
    seam = np.maximum(seam, sub_seam * alt * 0.75)

    # Bolt/rivet dots along seams
    for gy in range(0, size, step):
        for gx in range(rivet_spacing // 2, size, rivet_spacing):
            if abs((gx % step) - 0) > 6 and abs((gx % step) - step) > 6:
                for oy in (rivet_margin, -rivet_margin):
                    ry = (gy + oy) % size
                    rr = np.sqrt(((x - gx + size / 2) % size - size / 2) ** 2 + ((y - ry + size / 2) % size - size / 2) ** 2)
                    rivet = np.maximum(rivet, np.clip(1.0 - rr / 2.4, 0.0, 1.0))
    for gx in range(0, size, step):
        for gy in range(rivet_spacing // 2, size, rivet_spacing):
            if abs((gy % step) - 0) > 6 and abs((gy % step) - step) > 6:
                for ox in (rivet_margin, -rivet_margin):
                    rx = (gx + ox) % size
                    rr = np.sqrt(((x - rx + size / 2) % size - size / 2) ** 2 + ((y - gy + size / 2) % size - size / 2) ** 2)
                    rivet = np.maximum(rivet, np.clip(1.0 - rr / 2.4, 0.0, 1.0))

    return seam, rivet, wear


def generate_armor_texture(
    name: str,
    base_rgb: tuple[int, int, int],
    camo_colors: list[tuple[int, int, int]] | None = None,
    size: int = 512,
    seed: int = 10,
    rough_base: float = 0.76,
    metal_base: float = 0.12,
    dust_amount: float = 0.16,
    panel_step: int = 128,
) -> dict[str, str]:
    out = {
        "albedo": os.path.join(TEX_CACHE, f"{name}_albedo.png"),
        "mr": os.path.join(TEX_CACHE, f"{name}_mr.png"),
        "normal": os.path.join(TEX_CACHE, f"{name}_normal.png"),
    }

    fbm_macro = _tileable_fbm(size, octaves=4, base_freq=3, seed=seed)
    fbm_mid = _tileable_fbm(size, octaves=4, base_freq=8, seed=seed + 17)
    fbm_micro = _tileable_fbm(size, octaves=3, base_freq=32, seed=seed + 31)
    # Vertical rain streak noise
    rng = np.random.default_rng(seed + 53)
    streak_1d = _tileable_fbm(size, octaves=3, base_freq=16, seed=seed + 71)
    streaks = np.repeat(streak_1d[0:1, :], size, axis=0) * 0.6 + streak_1d * 0.4
    streaks = np.clip((streaks - 0.56) * 3.0, 0.0, 1.0)

    col = np.zeros((size, size, 3), dtype=np.float32)
    col[:, :, 0] = base_rgb[0]
    col[:, :, 1] = base_rgb[1]
    col[:, :, 2] = base_rgb[2]

    if camo_colors:
        # Sharp organic military CARC camouflage patches
        c1 = np.array(camo_colors[0], dtype=np.float32)
        c2 = np.array(camo_colors[1], dtype=np.float32)
        n1 = _tileable_fbm(size, octaves=4, base_freq=2, seed=seed + 101)
        n2 = _tileable_fbm(size, octaves=4, base_freq=2, seed=seed + 202)
        m1 = np.clip((n1 - 0.53) * 18.0, 0.0, 1.0)
        m2 = np.clip((n2 - 0.60) * 20.0, 0.0, 1.0)
        col = col * (1.0 - m1[:, :, None]) + c1[None, None, :] * m1[:, :, None]
        col = col * (1.0 - m2[:, :, None]) + c2[None, None, :] * m2[:, :, None]

    # Subtle CARC tonal mottling + dust specks + rain streaks
    mottle = (fbm_mid - 0.5) * 22.0 + (fbm_micro - 0.5) * 10.0
    col += mottle[:, :, None]
    grime = np.clip((fbm_macro - 0.45) * 1.3, 0.0, 1.0) * streaks * 0.35
    col = col * (1.0 - grime[:, :, None] * 0.42) + np.array([38, 36, 29], dtype=np.float32) * (grime[:, :, None] * 0.42)

    dust_col = np.array([124, 114, 92], dtype=np.float32)
    dust_mask = np.clip((fbm_mid - 0.48) * 2.2, 0.0, 1.0) * dust_amount
    col = col * (1.0 - dust_mask[:, :, None]) + dust_col * dust_mask[:, :, None]

    # Subtle rolled-armor panel seams (NOT harsh tile grids!) + organic dust/grime & micro-grain
    seam, rivet, wear = _add_armor_panel_details(size, step=256, rivet_margin=12, rivet_spacing=32)
    col *= (1.0 - seam[:, :, None] * 0.16)
    col += rivet[:, :, None] * 4.0
    # Subtle broad tonal mottling across large armor plates
    broad = (fbm_macro - 0.5) * 18.0
    col += broad[:, :, None]
    chip_mask = wear * np.clip((fbm_micro - 0.72) * 4.0, 0.0, 1.0)
    chip_col = np.array([118, 120, 114], dtype=np.float32)
    col = col * (1.0 - chip_mask[:, :, None] * 0.28) + chip_col * (chip_mask[:, :, None] * 0.28)

    # Anti-slip CARC micro-grain normal + whisper-subtle seams & weld rivets
    height = 0.5 + (fbm_micro - 0.5) * 0.26 + (fbm_mid - 0.5) * 0.10 - seam * 0.24 + rivet * 0.18
    normal = _height_to_normal(height, strength=2.4)

    rough = np.clip(
        rough_base + (fbm_mid - 0.5) * 0.16 + dust_mask * 0.14 + seam * 0.06 - chip_mask * 0.30,
        0.34,
        0.95,
    )
    metal = np.clip(metal_base + chip_mask * 0.55 - dust_mask * 0.06, 0.0, 0.85)
    ao = np.clip(1.0 - seam * 0.14 - grime * 0.18, 0.55, 1.0)

    _save_png(col, out["albedo"])
    _save_mr(rough, metal, ao, out["mr"])
    _save_png(normal, out["normal"])
    return out


def _generate_batched_pbr_extras(tex: dict[str, dict[str, str]], force_regen: bool = False):
    """Synthesize neutral vertex-color base PBR sets and crisp non-bleeding atlas PNGs."""
    s = 256

    def _ready(name: str) -> bool:
        entry = tex.get(name)
        return (not force_regen) and entry is not None and all(os.path.exists(p) for p in entry.values())

    def _entry(name: str) -> dict[str, str]:
        return {
            "albedo": os.path.join(TEX_CACHE, f"{name}_albedo.png"),
            "mr": os.path.join(TEX_CACHE, f"{name}_mr.png"),
            "normal": os.path.join(TEX_CACHE, f"{name}_normal.png"),
        }

    # 16. Bright brushed steel neutral base (multiplied by COLOR_0 for gunmetal, steel, dark bore)
    tex["metal_neutral"] = _entry("metal_neutral")
    if not _ready("metal_neutral"):
        mn_n = _tileable_fbm(s, octaves=4, base_freq=10, seed=801)
        mn_brush = _tileable_fbm(s, octaves=3, base_freq=4, seed=803)
        mn_lines = np.repeat(mn_brush[:, 0:1], s, axis=1) * 0.5 + mn_n * 0.5
        mn_val = 216.0 + mn_lines * 34.0
        mn_col = np.stack([mn_val, mn_val * 1.005, np.minimum(255.0, mn_val * 1.015)], axis=-1)
        mn_rough = np.clip(0.35 + (mn_n - 0.5) * 0.14, 0.24, 0.50)
        mn_metal = np.clip(0.84 + (mn_n - 0.5) * 0.08, 0.76, 0.92)
        mn_norm = _height_to_normal(mn_lines * 0.5, strength=1.35)
        _save_png(mn_col, tex["metal_neutral"]["albedo"])
        _save_mr(mn_rough, mn_metal, None, tex["metal_neutral"]["mr"])
        _save_png(mn_norm, tex["metal_neutral"]["normal"])

    # 17. Neutral light-grey matte grain base (multiplied by COLOR_0 for rubber, wood, canvas, crates)
    tex["matte_neutral"] = _entry("matte_neutral")
    if not _ready("matte_neutral"):
        mt_n = _tileable_fbm(s, octaves=4, base_freq=8, seed=811)
        mt_micro = _tileable_fbm(s, octaves=3, base_freq=28, seed=817)
        y, x = np.mgrid[0:s, 0:s]
        weave = (np.sin(x * 0.85) * 0.5 + 0.5) * 0.5 + (np.sin(y * 0.85) * 0.5 + 0.5) * 0.5
        mt_val = 214.0 + (mt_n - 0.5) * 32.0 + (mt_micro - 0.5) * 14.0 + (weave - 0.5) * 6.0
        mt_col = np.stack([mt_val, mt_val, mt_val * 0.99], axis=-1)
        mt_rough = np.clip(0.84 + (mt_n - 0.5) * 0.10, 0.74, 0.95)
        mt_metal = np.full((s, s), 0.06, dtype=np.float32)
        mt_norm = _height_to_normal(weave * 0.18 + mt_n * 0.35 + mt_micro * 0.22, strength=1.9)
        _save_png(mt_col, tex["matte_neutral"]["albedo"])
        _save_mr(mt_rough, mt_metal, None, tex["matte_neutral"]["mr"])
        _save_png(mt_norm, tex["matte_neutral"]["normal"])

    # 18. Unified rifle neutral base (satin polymer/anodized metal hybrid, multiplied by COLOR_0)
    tex["rifle_neutral"] = _entry("rifle_neutral")
    if not _ready("rifle_neutral"):
        rf_n = _tileable_fbm(s, octaves=4, base_freq=14, seed=821)
        rf_val = 216.0 + (rf_n - 0.5) * 28.0
        rf_col = np.stack([rf_val, rf_val * 1.005, np.minimum(255.0, rf_val * 1.01)], axis=-1)
        rf_rough = np.clip(0.50 + (rf_n - 0.5) * 0.12, 0.36, 0.64)
        rf_metal = np.clip(0.45 + (rf_n - 0.5) * 0.10, 0.30, 0.60)
        rf_norm = _height_to_normal(rf_n * 0.45, strength=1.2)
        _save_png(rf_col, tex["rifle_neutral"]["albedo"])
        _save_mr(rf_rough, rf_metal, None, tex["rifle_neutral"]["mr"])
        _save_png(rf_norm, tex["rifle_neutral"]["normal"])

    # 19. Lorry wheel 512x512 atlas:
    #     Top half (v=[0.5,1.0], rows 0..255): rubber chevron tread (tiled 2x horizontally)
    #     Bottom-left (u=[0,0.5], v=[0,0.5], rows 256..511, cols 0..255): lorry_armor olive rim
    #     Bottom-right (u=[0.5,1], v=[0,0.5], rows 256..511, cols 256..511): steel_bare hub & lugs
    tex["lorry_wheel_atlas"] = _entry("lorry_wheel_atlas")
    if not _ready("lorry_wheel_atlas"):
        for ch in ("albedo", "mr", "normal"):
            canvas = Image.new("RGB", (512, 512))
            rb = Image.open(tex["rubber"][ch]).convert("RGB")
            ar = Image.open(tex["lorry_armor"][ch]).convert("RGB").resize((256, 256), Image.Resampling.LANCZOS)
            st = Image.open(tex["steel_bare"][ch]).convert("RGB")
            canvas.paste(rb, (0, 0))
            canvas.paste(rb, (256, 0))
            canvas.paste(ar, (0, 256))
            canvas.paste(st, (256, 256))
            canvas.save(tex["lorry_wheel_atlas"][ch], format="PNG", optimize=True)

    # 20. Digger boom/stick 512x512 atlas:
    #     Left half (u=[0,0.5], v=[0,1.0], cols 0..255): digger_armor ochre-olive camo (cropped center)
    #     Top-right (u=[0.5,1], v=[0.5,1], rows 0..255, cols 256..511): metal_neutral (VC tints gunmetal/steel)
    #     Bottom-right (u=[0.5,1], v=[0,0.5], rows 256..511, cols 256..511): rubber hydraulic hoses
    tex["digger_arm_atlas"] = _entry("digger_arm_atlas")
    if not _ready("digger_arm_atlas"):
        for ch in ("albedo", "mr", "normal"):
            canvas = Image.new("RGB", (512, 512))
            da = Image.open(tex["digger_armor"][ch]).convert("RGB").crop((128, 0, 384, 512))
            mn = Image.open(tex["metal_neutral"][ch]).convert("RGB")
            rb = Image.open(tex["rubber"][ch]).convert("RGB")
            canvas.paste(da, (0, 0))
            canvas.paste(mn, (256, 0))
            canvas.paste(rb, (256, 256))
            canvas.save(tex["digger_arm_atlas"][ch], format="PNG", optimize=True)


def generate_all_pbr_textures(force_regen: bool = False) -> dict[str, dict[str, str]]:
    """Synthesize all crisp 512px PBR texture sets (lossless PNG, zero JPEG)."""
    names = [
        "leopard_armor", "bradley_armor", "t90_armor", "bmp3_armor", "lorry_armor", "digger_armor",
        "gunmetal", "steel_bare", "rubber", "tracks", "grating", "wood_crate", "canvas", "burlap", "hazard",
    ]
    cached = {
        n: {
            "albedo": os.path.join(TEX_CACHE, f"{n}_albedo.png"),
            "mr": os.path.join(TEX_CACHE, f"{n}_mr.png"),
            "normal": os.path.join(TEX_CACHE, f"{n}_normal.png"),
        }
        for n in names
    }
    if not force_regen and all(os.path.exists(p) for entry in cached.values() for p in entry.values()):
        print("[TEX] Reusing cached PBR texture PNGs in", TEX_CACHE)
        _generate_batched_pbr_extras(cached, force_regen=False)
        return cached
    print("[TEX] Generating procedural PBR texture sets...")
    tex = {}

    # 1. Leopard 2A7V: NATO 3-tone CARC (Bronze green, leather brown, tar black)
    tex["leopard_armor"] = generate_armor_texture(
        "leopard_armor",
        base_rgb=(68, 82, 54),
        camo_colors=[(76, 62, 46), (34, 38, 35)],
        size=512, seed=101, rough_base=0.76, metal_base=0.12, dust_amount=0.14,
    )
    # 2. Bradley M2A3: weathered NATO olive-tan / olive drab
    tex["bradley_armor"] = generate_armor_texture(
        "bradley_armor",
        base_rgb=(98, 102, 70),
        camo_colors=[(82, 88, 60), (112, 106, 78)],
        size=512, seed=202, rough_base=0.78, metal_base=0.10, dust_amount=0.22,
    )
    # 3. T-90M: cool Russian dark olive
    tex["t90_armor"] = generate_armor_texture(
        "t90_armor",
        base_rgb=(58, 76, 61),
        camo_colors=[(46, 62, 50), (70, 82, 62)],
        size=512, seed=303, rough_base=0.75, metal_base=0.14, dust_amount=0.18,
    )
    # 4. BMP-3: muted Eastern green-olive
    tex["bmp3_armor"] = generate_armor_texture(
        "bmp3_armor",
        base_rgb=(64, 84, 67),
        camo_colors=[(54, 70, 56), (76, 92, 74)],
        size=512, seed=404, rough_base=0.76, metal_base=0.12, dust_amount=0.20,
    )
    # 5. Supply Lorry: utilitarian olive drab
    tex["lorry_armor"] = generate_armor_texture(
        "lorry_armor",
        base_rgb=(82, 90, 65),
        camo_colors=None,
        size=512, seed=505, rough_base=0.78, metal_base=0.10, dust_amount=0.22,
    )
    # 6. Armored Digger: olive-ochre engineering armor
    tex["digger_armor"] = generate_armor_texture(
        "digger_armor",
        base_rgb=(112, 106, 60),
        camo_colors=[(86, 88, 52), (132, 114, 54)],
        size=512, seed=606, rough_base=0.74, metal_base=0.12, dust_amount=0.25,
    )

    # 7. Dark parkerized gunmetal steel (barrels, receivers, MG, bolts)
    s = 256
    gm_n = _tileable_fbm(s, octaves=4, base_freq=10, seed=707)
    gm_brush = _tileable_fbm(s, octaves=3, base_freq=4, seed=709)
    gm_lines = np.repeat(gm_brush[:, 0:1], s, axis=1) * 0.5 + gm_n * 0.5
    gm_col = np.stack([42 + gm_lines * 18, 45 + gm_lines * 18, 48 + gm_lines * 20], axis=-1)
    gm_rough = np.clip(0.36 + (gm_n - 0.5) * 0.16, 0.25, 0.52)
    gm_metal = np.clip(0.82 + (gm_n - 0.5) * 0.08, 0.72, 0.90)
    gm_norm = _height_to_normal(gm_lines * 0.5, strength=1.5)
    tex["gunmetal"] = {
        "albedo": os.path.join(TEX_CACHE, "gunmetal_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "gunmetal_mr.png"),
        "normal": os.path.join(TEX_CACHE, "gunmetal_normal.png"),
    }
    _save_png(gm_col, tex["gunmetal"]["albedo"])
    _save_mr(gm_rough, gm_metal, None, tex["gunmetal"]["mr"])
    _save_png(gm_norm, tex["gunmetal"]["normal"])

    # 8. Bare worn steel (tow cables, hydraulic pistons, bucket teeth, razor wire)
    st_n = _tileable_fbm(s, octaves=4, base_freq=12, seed=711)
    st_col = np.stack([112 + (st_n - 0.5) * 44, 114 + (st_n - 0.5) * 40, 118 + (st_n - 0.5) * 42], axis=-1)
    st_rough = np.clip(0.34 + (st_n - 0.5) * 0.18, 0.22, 0.52)
    st_metal = np.full((s, s), 0.85, dtype=np.float32)
    st_norm = _height_to_normal(st_n, strength=1.4)
    tex["steel_bare"] = {
        "albedo": os.path.join(TEX_CACHE, "steel_bare_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "steel_bare_mr.png"),
        "normal": os.path.join(TEX_CACHE, "steel_bare_normal.png"),
    }
    _save_png(st_col, tex["steel_bare"]["albedo"])
    _save_mr(st_rough, st_metal, None, tex["steel_bare"]["mr"])
    _save_png(st_norm, tex["steel_bare"]["normal"])

    # 9. Matte rubber / tire tread / mudflaps
    y, x = np.mgrid[0:s, 0:s]
    rb_n = _tileable_fbm(s, octaves=3, base_freq=16, seed=719)
    chevron = np.sin((y / s) * 2 * math.pi * 12 + np.abs((x / s) - 0.5) * 8.0)
    tread = np.clip(chevron * 2.5, -1.0, 1.0) * 0.5 + 0.5
    rb_dust = np.clip((1.0 - tread) * 0.65 + (rb_n - 0.4) * 0.5, 0.0, 1.0) * 0.32
    rb_col = np.array([28, 30, 31], dtype=np.float32)[None, None, :] * (1.0 - rb_dust[:, :, None]) + \
             np.array([94, 84, 68], dtype=np.float32)[None, None, :] * rb_dust[:, :, None]
    rb_rough = np.clip(0.87 + (rb_n - 0.5) * 0.08 + rb_dust * 0.08, 0.80, 0.96)
    rb_metal = np.zeros((s, s), dtype=np.float32)
    rb_norm = _height_to_normal(tread * 0.65 + rb_n * 0.15, strength=3.6)
    tex["rubber"] = {
        "albedo": os.path.join(TEX_CACHE, "rubber_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "rubber_mr.png"),
        "normal": os.path.join(TEX_CACHE, "rubber_normal.png"),
    }
    _save_png(rb_col, tex["rubber"]["albedo"])
    _save_mr(rb_rough, rb_metal, None, tex["rubber"]["mr"])
    _save_png(rb_norm, tex["rubber"]["normal"])

    # 10. Tank tracks (steel grousers + rubber pads + dried earth dust)
    tk_n = _tileable_fbm(s, octaves=3, base_freq=14, seed=727)
    link = ((y % 32) > 5).astype(np.float32)
    pad_l = ((x > 24) & (x < 110) & (link > 0.5)).astype(np.float32)
    pad_r = ((x > 146) & (x < 232) & (link > 0.5)).astype(np.float32)
    pad = np.maximum(pad_l, pad_r)
    mud = np.clip((1.0 - link) * 0.85 + (tk_n - 0.45) * 0.5, 0.0, 1.0) * 0.48
    tk_col = np.array([48, 46, 43], dtype=np.float32) * (1.0 - pad[:, :, None]) + \
             np.array([28, 30, 31], dtype=np.float32) * pad[:, :, None]
    tk_col = tk_col * (1.0 - mud[:, :, None]) + np.array([98, 84, 65], dtype=np.float32) * mud[:, :, None]
    tk_rough = np.clip(0.80 + pad * 0.10 + mud * 0.10, 0.65, 0.96)
    tk_metal = np.clip(0.45 * (1.0 - pad) * (1.0 - mud), 0.0, 0.60)
    tk_norm = _height_to_normal(link * 0.45 + pad * 0.35 + tk_n * 0.1, strength=4.2)
    tex["tracks"] = {
        "albedo": os.path.join(TEX_CACHE, "tracks_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "tracks_mr.png"),
        "normal": os.path.join(TEX_CACHE, "tracks_normal.png"),
    }
    _save_png(tk_col, tex["tracks"]["albedo"])
    _save_mr(tk_rough, tk_metal, None, tex["tracks"]["mr"])
    _save_png(tk_norm, tex["tracks"]["normal"])

    # 11. Engine deck grating / louvers
    gr_slat = np.clip(np.sin((y / s) * 2 * math.pi * 24) * 3.0, -1.0, 1.0) * 0.5 + 0.5
    gr_rib = ((x % 64) < 8).astype(np.float32)
    gr_h = np.maximum(gr_slat * 0.7, gr_rib)
    gr_col = np.stack([24 + gr_h * 34, 26 + gr_h * 36, 24 + gr_h * 30], axis=-1)
    gr_rough = np.clip(0.68 - gr_h * 0.16, 0.42, 0.85)
    gr_metal = np.clip(0.25 + gr_h * 0.48, 0.2, 0.78)
    gr_norm = _height_to_normal(gr_h, strength=5.0)
    tex["grating"] = {
        "albedo": os.path.join(TEX_CACHE, "grating_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "grating_mr.png"),
        "normal": os.path.join(TEX_CACHE, "grating_normal.png"),
    }
    _save_png(gr_col, tex["grating"]["albedo"])
    _save_mr(gr_rough, gr_metal, None, tex["grating"]["mr"])
    _save_png(gr_norm, tex["grating"]["normal"])

    # 12. Military wood ammo crate / flatbed planks
    wd_n = _tileable_fbm(s, octaves=4, base_freq=8, seed=733)
    wd_grain = np.sin((x / s) * 2 * math.pi * 10 + wd_n * 5.0) * 0.5 + 0.5
    plank_seam = ((y % 64) < 3).astype(np.float32)
    wd_col = np.array([96, 78, 52], dtype=np.float32) * (0.84 + wd_grain[:, :, None] * 0.26)
    wd_col *= (1.0 - plank_seam[:, :, None] * 0.55)
    wd_rough = np.clip(0.84 + (wd_n - 0.5) * 0.12, 0.72, 0.95)
    wd_metal = np.zeros((s, s), dtype=np.float32)
    wd_norm = _height_to_normal(wd_grain * 0.25 - plank_seam * 0.65, strength=3.0)
    tex["wood_crate"] = {
        "albedo": os.path.join(TEX_CACHE, "wood_crate_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "wood_crate_mr.png"),
        "normal": os.path.join(TEX_CACHE, "wood_crate_normal.png"),
    }
    _save_png(wd_col, tex["wood_crate"]["albedo"])
    _save_mr(wd_rough, wd_metal, None, tex["wood_crate"]["mr"])
    _save_png(wd_norm, tex["wood_crate"]["normal"])

    # 13. Canvas tarpaulin (lorry cargo tarp / stowage rolls)
    cv_n = _tileable_fbm(s, octaves=4, base_freq=6, seed=739)
    weave = (np.sin(x * 1.1) * 0.5 + 0.5) * 0.5 + (np.sin(y * 1.1) * 0.5 + 0.5) * 0.5
    cv_col = np.array([86, 92, 68], dtype=np.float32) * (0.82 + cv_n[:, :, None] * 0.34)
    cv_rough = np.clip(0.89 + (cv_n - 0.5) * 0.08, 0.80, 0.97)
    cv_metal = np.zeros((s, s), dtype=np.float32)
    cv_norm = _height_to_normal(weave * 0.25 + cv_n * 0.35, strength=2.6)
    tex["canvas"] = {
        "albedo": os.path.join(TEX_CACHE, "canvas_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "canvas_mr.png"),
        "normal": os.path.join(TEX_CACHE, "canvas_normal.png"),
    }
    _save_png(cv_col, tex["canvas"]["albedo"])
    _save_mr(cv_rough, cv_metal, None, tex["canvas"]["mr"])
    _save_png(cv_norm, tex["canvas"]["normal"])

    # 14. Burlap woven sandbags
    bp_n = _tileable_fbm(s, octaves=3, base_freq=8, seed=743)
    wx = np.sin((x / s) * 2 * math.pi * 38)
    wy = np.sin((y / s) * 2 * math.pi * 38)
    bp_weave = ((wx > 0) ^ (wy > 0)).astype(np.float32) * 0.35 + (wx * wy) * 0.15 + 0.5
    bp_col = np.array([146, 130, 96], dtype=np.float32) * (0.78 + bp_weave[:, :, None] * 0.26 + (bp_n[:, :, None] - 0.5) * 0.22)
    bp_rough = np.clip(0.92 + (bp_n - 0.5) * 0.06, 0.84, 0.98)
    bp_metal = np.zeros((s, s), dtype=np.float32)
    bp_norm = _height_to_normal(bp_weave * 0.55 + bp_n * 0.25, strength=3.4)
    tex["burlap"] = {
        "albedo": os.path.join(TEX_CACHE, "burlap_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "burlap_mr.png"),
        "normal": os.path.join(TEX_CACHE, "burlap_normal.png"),
    }
    _save_png(bp_col, tex["burlap"]["albedo"])
    _save_mr(bp_rough, bp_metal, None, tex["burlap"]["mr"])
    _save_png(bp_norm, tex["burlap"]["normal"])

    # 15. Muted olive/amber chevron hazard stripe (digger counterweight)
    hz = (((x + y) // 32) % 2).astype(np.float32)
    hz_n = _tileable_fbm(s, octaves=3, base_freq=10, seed=751)
    hz_col = np.array([46, 48, 42], dtype=np.float32) * (1.0 - hz[:, :, None]) + \
             np.array([178, 138, 42], dtype=np.float32) * hz[:, :, None]
    hz_col *= (0.85 + hz_n[:, :, None] * 0.25)
    hz_rough = np.clip(0.70 + (hz_n - 0.5) * 0.14, 0.55, 0.88)
    hz_metal = np.full((s, s), 0.12, dtype=np.float32)
    hz_norm = _height_to_normal(hz_n * 0.2, strength=1.5)
    tex["hazard"] = {
        "albedo": os.path.join(TEX_CACHE, "hazard_albedo.png"),
        "mr": os.path.join(TEX_CACHE, "hazard_mr.png"),
        "normal": os.path.join(TEX_CACHE, "hazard_normal.png"),
    }
    _save_png(hz_col, tex["hazard"]["albedo"])
    _save_mr(hz_rough, hz_metal, None, tex["hazard"]["mr"])
    _save_png(hz_norm, tex["hazard"]["normal"])

    _generate_batched_pbr_extras(tex, force_regen=force_regen)
    return tex


# ---------------------------------------------------------------------------
# 2. Blender Material & Hard-Surface Geometry Helpers
# ---------------------------------------------------------------------------

def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # Remove any default scene objects cleanly
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def make_pbr_material(name: str, tex_entry: dict[str, str] | None = None,
                      base_color: tuple[float, float, float, float] = (0.3, 0.35, 0.25, 1.0),
                      metallic: float = 0.1, roughness: float = 0.75,
                      normal_strength: float = 1.0,
                      emissive: tuple[float, float, float] | None = None,
                      emissive_strength: float = 0.0,
                      use_vc: bool = False) -> bpy.types.Material:
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (500, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (120, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    node_a = None
    if tex_entry:
        # Base Color (sRGB)
        img_a = bpy.data.images.load(tex_entry["albedo"], check_existing=True)
        img_a.colorspace_settings.name = "sRGB"
        img_a.pack()
        node_a = nt.nodes.new("ShaderNodeTexImage")
        node_a.image = img_a
        node_a.location = (-360, 260)
        if not use_vc:
            nt.links.new(node_a.outputs["Color"], bsdf.inputs["Base Color"])

        # MetallicRoughness (Non-Color: G=Roughness, B=Metallic)
        img_mr = bpy.data.images.load(tex_entry["mr"], check_existing=True)
        img_mr.colorspace_settings.name = "Non-Color"
        img_mr.pack()
        node_mr = nt.nodes.new("ShaderNodeTexImage")
        node_mr.image = img_mr
        node_mr.location = (-520, -20)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-200, -20)
        nt.links.new(node_mr.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

        # Normal map (Non-Color)
        img_n = bpy.data.images.load(tex_entry["normal"], check_existing=True)
        img_n.colorspace_settings.name = "Non-Color"
        img_n.pack()
        node_n = nt.nodes.new("ShaderNodeTexImage")
        node_n.image = img_n
        node_n.location = (-520, -320)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nmap.location = (-200, -320)
        nt.links.new(node_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if use_vc:
        vc_node = nt.nodes.new("ShaderNodeVertexColor")
        vc_node.layer_name = "Col"
        vc_node.location = (-360, 480)
        if node_a is not None:
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = 'RGBA'
            mix.blend_type = 'MULTIPLY'
            mix.inputs["Factor"].default_value = 1.0
            mix.location = (-120, 260)
            nt.links.new(node_a.outputs["Color"], mix.inputs["A"])
            nt.links.new(vc_node.outputs["Color"], mix.inputs["B"])
            nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            nt.links.new(vc_node.outputs["Color"], bsdf.inputs["Base Color"])

    if emissive is not None and emissive_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emissive, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emissive_strength

    return mat


class BatchedMat:
    """Lightweight material descriptor pairing a consolidated Blender material with linear vertex color & optional UV rect."""
    __slots__ = ("mat", "color", "uv_rect")

    def __init__(
        self,
        mat: bpy.types.Material,
        color: tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0),
        uv_rect: tuple[float, float, float, float] | None = None,
    ):
        self.mat = mat
        self.color = color
        self.uv_rect = uv_rect


def make_batched_mats(tex: dict[str, dict[str, str]]) -> dict:
    """Consolidated shared PBR palette for vehicles (preserves exact hues via linear COLOR_0 with minimal draw calls)."""
    metal = make_pbr_material("Mat_Metal", tex["metal_neutral"], normal_strength=0.60, use_vc=True)
    matte = make_pbr_material("Mat_MatteTrim", tex["matte_neutral"], normal_strength=0.82, use_vc=True)
    accents = make_pbr_material(
        "Mat_Accents",
        base_color=(1.0, 1.0, 1.0, 1.0),
        metallic=0.18,
        roughness=0.14,
        use_vc=True,
    )
    tracks = make_pbr_material("Mat_Tracks", tex["tracks"], normal_strength=1.0)
    grating = make_pbr_material("Mat_Grating", tex["grating"], normal_strength=1.2)
    hazard = make_pbr_material("Mat_Hazard", tex["hazard"], normal_strength=0.45)
    shtora = make_pbr_material(
        "Mat_ShtoraIR", base_color=(0.24, 0.03, 0.04, 1.0), metallic=0.22, roughness=0.12,
        emissive=(0.45, 0.04, 0.02), emissive_strength=0.35
    )

    # Linear COLOR_0 tints tuned so neutral_albedo_linear * tint == original material albedo_linear
    return {
        "metal_mat": metal,
        "matte_mat": matte,
        "accent_mat": accents,
        "tracks": tracks,
        "grating": grating,
        "hazard": hazard,
        "shtora": shtora,
        "gunmetal": BatchedMat(metal, (0.052, 0.057, 0.064, 1.0)),
        "steel": BatchedMat(metal, (0.24, 0.25, 0.27, 1.0)),
        "polymer_blk": BatchedMat(metal, (0.015, 0.016, 0.018, 1.0)),
        "rubber": BatchedMat(matte, (0.030, 0.032, 0.032, 1.0)),
        "wood": BatchedMat(matte, (0.150, 0.097, 0.044, 1.0)),
        "canvas": BatchedMat(matte, (0.119, 0.137, 0.074, 1.0)),
        "crate_olive": BatchedMat(matte, (0.079, 0.100, 0.054, 1.0)),
        "jerrycan": BatchedMat(matte, (0.049, 0.070, 0.036, 1.0)),
        "optics": BatchedMat(accents, (0.008, 0.036, 0.048, 1.0)),
        "headlight": BatchedMat(accents, (0.90, 0.85, 0.68, 1.0)),
        "taillight": BatchedMat(accents, (0.58, 0.05, 0.03, 1.0)),
        "amber": BatchedMat(accents, (0.96, 0.56, 0.08, 1.0)),
    }


def make_shared_mats(tex: dict[str, dict[str, str]]) -> dict[str, bpy.types.Material]:
    return {
        "gunmetal": make_pbr_material("Mat_Gunmetal", tex["gunmetal"], normal_strength=0.65),
        "steel": make_pbr_material("Mat_Steel", tex["steel_bare"], normal_strength=0.55),
        "rubber": make_pbr_material("Mat_Rubber", tex["rubber"], normal_strength=0.85),
        "tracks": make_pbr_material("Mat_Tracks", tex["tracks"], normal_strength=1.0),
        "grating": make_pbr_material("Mat_Grating", tex["grating"], normal_strength=1.2),
        "wood": make_pbr_material("Mat_Wood", tex["wood_crate"], normal_strength=0.8),
        "canvas": make_pbr_material("Mat_Canvas", tex["canvas"], normal_strength=0.75),
        "burlap": make_pbr_material("Mat_Burlap", tex["burlap"], normal_strength=0.95),
        "hazard": make_pbr_material("Mat_Hazard", tex["hazard"], normal_strength=0.45),
        "optics": make_pbr_material(
            "Mat_Optics", base_color=(0.008, 0.036, 0.048, 1.0), metallic=0.22, roughness=0.09
        ),
        "shtora": make_pbr_material(
            "Mat_ShtoraIR", base_color=(0.24, 0.03, 0.04, 1.0), metallic=0.22, roughness=0.12,
            emissive=(0.45, 0.04, 0.02), emissive_strength=0.35
        ),
        "headlight": make_pbr_material(
            "Mat_Headlight", base_color=(0.76, 0.72, 0.58, 1.0), metallic=0.10, roughness=0.14,
            emissive=(1.0, 0.92, 0.72), emissive_strength=0.55
        ),
        "taillight": make_pbr_material(
            "Mat_Taillight", base_color=(0.38, 0.04, 0.03, 1.0), metallic=0.08, roughness=0.20,
            emissive=(0.65, 0.06, 0.03), emissive_strength=0.22
        ),
        "amber": make_pbr_material(
            "Mat_AmberBeacon", base_color=(0.76, 0.44, 0.06, 1.0), metallic=0.08, roughness=0.18,
            emissive=(0.95, 0.56, 0.08), emissive_strength=0.35
        ),
        "jerrycan": make_pbr_material(
            "Mat_Jerrycan", base_color=(0.038, 0.055, 0.028, 1.0), metallic=0.16, roughness=0.66
        ),
        "crate_olive": make_pbr_material(
            "Mat_CrateOlive", base_color=(0.062, 0.078, 0.042, 1.0), metallic=0.08, roughness=0.80
        ),
        "polymer_blk": make_pbr_material(
            "Mat_PolymerBlack", base_color=(0.012, 0.013, 0.015, 1.0), metallic=0.06, roughness=0.58
        ),
    }


def _assign_box_uvs(
    bm: bmesh.types.BMesh,
    uv_scale: float = 0.55,
    uv_rect: tuple[float, float, float, float] | None = None,
    uv_pad: float = 0.016,
):
    """Consistent tri-planar box UVs in local meter space; clamps per-face cleanly inside uv_rect for atlases."""
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        raw = []
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * uv_scale, co.y * uv_scale
            elif ax >= ay:
                u, v = co.y * uv_scale, co.z * uv_scale
            else:
                u, v = co.x * uv_scale, co.z * uv_scale
            raw.append((u, v))
        if uv_rect is None:
            for loop, uv in zip(f.loops, raw):
                loop[uv_layer].uv = uv
        else:
            u0, v0, u1, v1 = uv_rect
            lo_u, hi_u = u0 + uv_pad, u1 - uv_pad
            lo_v, hi_v = v0 + uv_pad, v1 - uv_pad
            span_u = max(hi_u - lo_u, 1e-4)
            span_v = max(hi_v - lo_v, 1e-4)
            us = [p[0] for p in raw]
            vs = [p[1] for p in raw]
            min_u, max_u = min(us), max(us)
            min_v, max_v = min(vs), max(vs)
            cu = 0.5 * (min_u + max_u)
            cv = 0.5 * (min_v + max_v)
            du = max(max_u - min_u, 1e-6)
            dv = max(max_v - min_v, 1e-6)
            su = min(1.0, 0.96 / du)
            sv = min(1.0, 0.96 / dv)
            for loop, (u, v) in zip(f.loops, raw):
                lu = max(0.0, min(1.0, 0.5 + (u - cu) * su))
                lv = max(0.0, min(1.0, 0.5 + (v - cv) * sv))
                loop[uv_layer].uv = (lo_u + lu * span_u, lo_v + lv * span_v)


def _new_part_bm() -> bmesh.types.BMesh:
    return bmesh.new()


def _finalize_part(
    bm: bmesh.types.BMesh,
    name: str,
    mat: bpy.types.Material | BatchedMat,
    bevel_width: float = 0.0,
    bevel_segments: int = 1,
    uv_scale: float = 0.55,
    smooth_angle_deg: float = 36.0,
) -> bpy.types.Object:
    if isinstance(mat, BatchedMat):
        actual_mat, vc_col, uv_rect = mat.mat, mat.color, mat.uv_rect
    else:
        actual_mat, vc_col, uv_rect = mat, (1.0, 1.0, 1.0, 1.0), None

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel_width > 0.0 and len(bm.edges) > 0:
        sharp_edges = [
            e for e in bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(28.0)
        ]
        if sharp_edges:
            bmesh.ops.bevel(
                bm,
                geom=sharp_edges,
                offset=bevel_width,
                segments=bevel_segments,
                affect='EDGES',
                clamp_overlap=True,
                profile=0.5,
            )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_box_uvs(bm, uv_scale=uv_scale, uv_rect=uv_rect)
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method='BEAUTY', ngon_method='EAR_CLIP')

    # Mark faces smooth; sharp edges via use_auto_smooth
    for f in bm.faces:
        f.smooth = True

    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    # Consistent corner color attribute across all joined parts (white identity on un-tinted materials)
    ca = mesh.color_attributes.new(name="Col", type='BYTE_COLOR', domain='CORNER')
    n_loops = len(ca.data)
    if n_loops > 0:
        ca.data.foreach_set("color", list(vc_col) * n_loops)
    mesh.use_auto_smooth = True
    mesh.auto_smooth_angle = math.radians(smooth_angle_deg)
    mesh.materials.append(actual_mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def add_box(
    parts: list,
    name: str,
    size: tuple[float, float, float],
    center: tuple[float, float, float],
    mat: bpy.types.Material,
    rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.025,
    bevel_seg: int = 1,
    uv_scale: float = 0.55,
):
    bm = _new_part_bm()
    sx, sy, sz = size
    mat_t = (
        Matrix.Translation(Vector(center))
        @ Euler(rot, 'XYZ').to_matrix().to_4x4()
        @ Matrix.Diagonal((sx, sy, sz, 1.0))
    )
    bmesh.ops.create_cube(bm, size=1.0, matrix=mat_t)
    parts.append(_finalize_part(bm, name, mat, bevel_width=bevel, bevel_segments=bevel_seg, uv_scale=uv_scale))


def add_cyl(
    parts: list,
    name: str,
    r1: float,
    r2: float,
    depth: float,
    center: tuple[float, float, float],
    mat: bpy.types.Material,
    segs: int = 12,
    rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    uv_scale: float = 0.9,
):
    bm = _new_part_bm()
    mat_t = Matrix.Translation(Vector(center)) @ Euler(rot, 'XYZ').to_matrix().to_4x4()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth, matrix=mat_t
    )
    parts.append(_finalize_part(bm, name, mat, bevel_width=bevel, bevel_segments=1, uv_scale=uv_scale, smooth_angle_deg=42.0))


def add_cyl_between(
    parts: list,
    name: str,
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    radius: float,
    mat: bpy.types.Material,
    segs: int = 8,
):
    """Exact endpoint-to-endpoint cylinder (for hydraulic cylinders, piston rods, struts, rails)."""
    v0, v1 = Vector(p0), Vector(p1)
    dv = v1 - v0
    length = dv.length
    if length < 1e-4:
        return
    center = (v0 + v1) * 0.5
    rot_e = dv.normalized().to_track_quat('Z', 'Y').to_euler()
    add_cyl(parts, name, radius, radius, length, tuple(center), mat, segs=segs, rot=tuple(rot_e), bevel=0.0)


def add_profile_extrude_x(
    parts: list,
    name: str,
    yz_points: list[tuple[float, float]],
    x_min: float,
    x_max: float,
    mat: bpy.types.Material,
    bevel: float = 0.028,
    uv_scale: float = 0.5,
):
    """Extrude a 2D side-profile polygon (y, z) along X from x_min to x_max."""
    bm = _new_part_bm()
    verts_l = [bm.verts.new((x_min, y, z)) for (y, z) in yz_points]
    verts_r = [bm.verts.new((x_max, y, z)) for (y, z) in yz_points]
    bm.faces.new(verts_l)
    bm.faces.new(list(reversed(verts_r)))
    n = len(yz_points)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([verts_l[i], verts_r[i], verts_r[j], verts_l[j]])
    parts.append(_finalize_part(bm, name, mat, bevel_width=bevel, bevel_segments=1, uv_scale=uv_scale))


def add_profile_extrude_z(
    parts: list,
    name: str,
    xy_points: list[tuple[float, float]],
    z_min: float,
    z_max: float,
    mat: bpy.types.Material,
    bevel: float = 0.028,
    top_scale: tuple[float, float] = (1.0, 1.0),
    top_shift_y: float = 0.0,
    uv_scale: float = 0.5,
):
    """Extrude a 2D plan polygon (x, y) along Z, with optional turret slope taper."""
    bm = _new_part_bm()
    cx = sum(p[0] for p in xy_points) / len(xy_points)
    cy = sum(p[1] for p in xy_points) / len(xy_points)
    vb = [bm.verts.new((x, y, z_min)) for (x, y) in xy_points]
    vt = [
        bm.verts.new((cx + (x - cx) * top_scale[0], cy + (y - cy) * top_scale[1] + top_shift_y, z_max))
        for (x, y) in xy_points
    ]
    bm.faces.new(list(reversed(vb)))
    bm.faces.new(vt)
    n = len(xy_points)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([vb[i], vb[j], vt[j], vt[i]])
    parts.append(_finalize_part(bm, name, mat, bevel_width=bevel, bevel_segments=1, uv_scale=uv_scale))


def add_tube_along_points(
    parts: list,
    name: str,
    points: list[tuple[float, float, float]],
    radius: float,
    mat: bpy.types.Material,
    sides: int = 6,
    closed: bool = False,
):
    """Sweep a circular cross-section cleanly along a 3D polyline (for tow cables, hoses, wire)."""
    bm = _new_part_bm()
    pts = [Vector(p) for p in points]
    rings = []
    n = len(pts)
    for i, p in enumerate(pts):
        if closed:
            tangent = (pts[(i + 1) % n] - pts[(i - 1) % n]).normalized()
        elif i == 0:
            tangent = (pts[1] - pts[0]).normalized()
        elif i == n - 1:
            tangent = (pts[-1] - pts[-2]).normalized()
        else:
            tangent = (pts[i + 1] - pts[i - 1]).normalized()
        up = Vector((0, 0, 1)) if abs(tangent.z) < 0.92 else Vector((1, 0, 0))
        binorm = tangent.cross(up).normalized()
        norm = binorm.cross(tangent).normalized()
        ring = []
        for s in range(sides):
            a = 2.0 * math.pi * s / sides
            v = p + (binorm * math.cos(a) + norm * math.sin(a)) * radius
            ring.append(bm.verts.new(v))
        rings.append(ring)

    count = n if closed else n - 1
    for i in range(count):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for s in range(sides):
            sn = (s + 1) % sides
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
    if not closed:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    parts.append(_finalize_part(bm, name, mat, bevel_width=0.0, uv_scale=2.0, smooth_angle_deg=65.0))


def join_parts_into_node(
    parts: list[bpy.types.Object],
    node_name: str,
    pivot_world: tuple[float, float, float] = (0.0, 0.0, 0.0),
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Join list of mesh objects into a single clean named node with origin at pivot_world."""
    assert parts, f"No parts for {node_name}"
    bpy.ops.object.select_all(action='DESELECT')
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = node_name
    obj.data.name = node_name + "_Mesh"

    # Shift vertices so object origin sits exactly at pivot_world (no scale/rot transforms!)
    pv = Vector(pivot_world)
    for v in obj.data.vertices:
        v.co -= pv
    obj.data.update()

    if parent is not None:
        obj.parent = parent
        obj.location = pv - parent.matrix_world.translation
    else:
        obj.location = pv
    obj.rotation_euler = (0.0, 0.0, 0.0)
    obj.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()
    return obj


def make_empty_node(name: str, world_pos: tuple[float, float, float], parent: bpy.types.Object | None = None) -> bpy.types.Object:
    emp = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(emp)
    if parent is not None:
        emp.parent = parent
        emp.location = Vector(world_pos) - parent.matrix_world.translation
    else:
        emp.location = Vector(world_pos)
    emp.rotation_euler = (0.0, 0.0, 0.0)
    emp.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()
    return emp


def build_roadwheel(
    name: str,
    x_center: float,
    y_center: float,
    z_center: float,
    radius: float,
    width: float,
    armor_mat: bpy.types.Material,
    rubber_mat: bpy.types.Material | BatchedMat,
    steel_mat: bpy.types.Material | BatchedMat,
    parent: bpy.types.Object | None,
    segs: int = 12,
    collect_into: list | None = None,
) -> bpy.types.Object | None:
    """Dual rubber-rimmed armored roadwheel with bolted hub cap; joins into collect_into if supplied."""
    parts = collect_into if collect_into is not None else []
    # Dual tire discs separated by narrow track-horn gap
    half_w = width * 0.41
    gap = width * 0.18
    for sx in (-1, 1):
        ox = x_center + sx * (gap * 0.5 + half_w * 0.5)
        add_cyl(parts, f"{name}_tire_{sx}", radius, radius, half_w, (ox, y_center, z_center), rubber_mat, segs=segs, rot=(0, math.pi / 2, 0), bevel=0.0)
        add_cyl(parts, f"{name}_rim_{sx}", radius * 0.77, radius * 0.77, half_w + 0.014, (ox, y_center, z_center), armor_mat, segs=segs, rot=(0, math.pi / 2, 0), bevel=0.0)
    # Outer bolted hub cap
    out_sign = 1.0 if x_center >= 0 else -1.0
    add_cyl(parts, f"{name}_hub", radius * 0.28, radius * 0.22, 0.08, (x_center + out_sign * (width * 0.50), y_center, z_center), steel_mat, segs=8, rot=(0, math.pi / 2, 0), bevel=0.0)
    if collect_into is not None:
        return None
    return join_parts_into_node(parts, name, pivot_world=(x_center, y_center, z_center), parent=parent)


def build_track_belt(
    parts: list,
    prefix: str,
    x_center: float,
    track_w: float,
    y_front: float,
    y_rear: float,
    z_top: float,
    z_bottom: float,
    r_front: float,
    r_rear: float,
    track_mat: bpy.types.Material,
    steel_mat: bpy.types.Material,
    include_sprocket_teeth: bool = True,
):
    """Crisp closed tracked belt wrapping front idler -> bottom run -> rear sprocket -> top run."""
    pts = []
    # Front idler semicircle (facing -Y)
    zf = z_bottom + r_front + 0.06
    for i in range(6):
        a = math.pi * 0.5 + math.pi * (i / 5.0)
        pts.append((y_front - math.sin(a) * r_front, zf + math.cos(a) * r_front))
    # Bottom flat run touching exactly z = 0.045 (thickness 0.09 -> outer face sits at z = 0.00!)
    pts.append((y_front + r_front * 0.45, 0.045))
    pts.append((y_rear - r_rear * 0.45, 0.045))
    # Rear drive sprocket semicircle (facing +Y)
    zr = z_bottom + r_rear + 0.14
    for i in range(6):
        a = -math.pi * 0.5 + math.pi * (i / 5.0)
        pts.append((y_rear - math.sin(a) * r_rear, zr + math.cos(a) * r_rear))

    # Build thick ribbon along yz loop
    bm = _new_part_bm()
    thick = 0.09
    n = len(pts)
    inner_l, inner_r, outer_l, outer_r = [], [], [], []
    # Compute centroid for outward direction
    cy = sum(p[0] for p in pts) / n
    cz = sum(p[1] for p in pts) / n
    for i, (py, pz) in enumerate(pts):
        p_prev = pts[(i - 1) % n]
        p_next = pts[(i + 1) % n]
        ty = p_next[0] - p_prev[0]
        tz = p_next[1] - p_prev[1]
        tl = math.hypot(ty, tz) or 1.0
        ny, nz = -tz / tl, ty / tl
        # Ensure normal points outward from centroid
        if ny * (py - cy) + nz * (pz - cz) < 0:
            ny, nz = -ny, -nz
        hw = track_w * 0.5
        inner_l.append(bm.verts.new((x_center - hw, py - ny * thick * 0.5, max(0.08, pz - nz * thick * 0.5))))
        inner_r.append(bm.verts.new((x_center + hw, py - ny * thick * 0.5, max(0.08, pz - nz * thick * 0.5))))
        outer_l.append(bm.verts.new((x_center - hw, py + ny * thick * 0.5, max(0.0, pz + nz * thick * 0.5))))
        outer_r.append(bm.verts.new((x_center + hw, py + ny * thick * 0.5, max(0.0, pz + nz * thick * 0.5))))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([outer_l[i], outer_r[i], outer_r[j], outer_l[j]])
        bm.faces.new([inner_r[i], inner_l[i], inner_l[j], inner_r[j]])
        bm.faces.new([inner_l[i], outer_l[i], outer_l[j], inner_l[j]])
        bm.faces.new([outer_r[i], inner_r[i], inner_r[j], outer_r[j]])
    # Clamp bottommost z explicitly to 0.0
    min_z = min(v.co.z for v in bm.verts)
    for v in bm.verts:
        if abs(v.co.z - min_z) < 0.06:
            v.co.z = 0.0
    parts.append(_finalize_part(bm, f"{prefix}_belt", track_mat, bevel_width=0.008, uv_scale=1.1, smooth_angle_deg=30.0))

    # Add drive sprocket & front idler hubs inside belt
    add_cyl(parts, f"{prefix}_idler", r_front - 0.05, r_front - 0.05, track_w * 0.72, (x_center, y_front, zf), steel_mat, segs=12, rot=(0, math.pi / 2, 0), bevel=0.01)
    add_cyl(parts, f"{prefix}_sprocket", r_rear - 0.04, r_rear - 0.04, track_w * 0.78, (x_center, y_rear, zr), steel_mat, segs=12, rot=(0, math.pi / 2, 0), bevel=0.01)
    if include_sprocket_teeth:
        for k in range(8):
            a = 2.0 * math.pi * k / 8.0
            ty = y_rear + math.cos(a) * (r_rear - 0.01)
            tz = zr + math.sin(a) * (r_rear - 0.01)
            add_box(parts, f"{prefix}_tooth_{k}", (track_w * 0.88, 0.07, 0.06), (x_center, ty, tz), steel_mat, rot=(a, 0, 0), bevel=0.0)


def build_wheel_tire(
    name: str,
    x_center: float,
    y_center: float,
    z_center: float,
    radius: float,
    width: float,
    armor_mat: bpy.types.Material,
    rubber_mat: bpy.types.Material,
    steel_mat: bpy.types.Material,
    segs: int = 18,
    wheel_atlas_mat: bpy.types.Material | None = None,
) -> bpy.types.Object:
    """Chunky off-road military truck wheel with recessed bolted steel rim."""
    parts = []
    out_sign = 1.0 if x_center >= 0 else -1.0
    if wheel_atlas_mat is not None:
        m_tire = BatchedMat(wheel_atlas_mat, (1.0, 1.0, 1.0, 1.0), (0.0, 0.50, 1.0, 1.0))
        m_rim = BatchedMat(wheel_atlas_mat, (1.0, 1.0, 1.0, 1.0), (0.0, 0.0, 0.50, 0.50))
        m_steel = BatchedMat(wheel_atlas_mat, (1.0, 1.0, 1.0, 1.0), (0.50, 0.0, 1.0, 0.50))
    else:
        m_tire, m_rim, m_steel = rubber_mat, armor_mat, steel_mat
    add_cyl(parts, f"{name}_tire", radius, radius, width, (x_center, y_center, z_center), m_tire, segs=16, rot=(0, math.pi / 2, 0), bevel=0.0, uv_scale=1.15)
    add_cyl(parts, f"{name}_rim", radius * 0.56, radius * 0.56, width + 0.02, (x_center, y_center, z_center), m_rim, segs=12, rot=(0, math.pi / 2, 0), bevel=0.0)
    add_cyl(parts, f"{name}_hub", radius * 0.24, radius * 0.20, 0.09, (x_center + out_sign * (width * 0.51), y_center, z_center), m_steel, segs=8, rot=(0, math.pi / 2, 0), bevel=0.0)
    for k in range(6):
        a = 2.0 * math.pi * k / 6.0
        add_box(parts, f"{name}_lug_{k}", (0.04, 0.05, 0.05),
                (x_center + out_sign * (width * 0.52), y_center + math.cos(a) * radius * 0.38, z_center + math.sin(a) * radius * 0.38),
                m_steel, bevel=0.0)
    return join_parts_into_node(parts, name, pivot_world=(x_center, y_center, z_center))


def add_smoke_cluster(parts: list, prefix: str, pos: tuple[float, float, float], yaw: float, count: int, mat: bpy.types.Material, cap_mat: bpy.types.Material):
    """Multi-tube angled smoke grenade discharger pod."""
    bx, by, bz = pos
    add_box(parts, f"{prefix}_mount", (0.24, 0.16, 0.16), (bx, by, bz), mat, rot=(0, 0, yaw), bevel=0.0)
    rows = 2 if count >= 6 else 1
    per_row = count // rows
    for r in range(rows):
        for c in range(per_row):
            spread = (c - (per_row - 1) * 0.5) * 0.088
            elev = math.radians(32 + r * 14)
            dx = spread * math.cos(yaw)
            dy = spread * math.sin(yaw)
            dz = r * 0.085
            add_cyl(
                parts, f"{prefix}_t{r}_{c}", 0.036, 0.036, 0.24,
                (bx + dx, by + dy - 0.10 * math.cos(yaw), bz + dz + 0.06),
                mat, segs=6, rot=(elev, 0, yaw + (c - (per_row - 1) * 0.5) * 0.14), bevel=0.0
            )
            add_cyl(
                parts, f"{prefix}_c{r}_{c}", 0.039, 0.039, 0.025,
                (bx + dx, by + dy - 0.21 * math.cos(yaw), bz + dz + 0.13),
                cap_mat, segs=6, rot=(elev, 0, yaw + (c - (per_row - 1) * 0.5) * 0.14), bevel=0.0
            )


def add_headlights_and_tail(parts: list, prefix: str, x_off: float, y_front: float, y_rear: float, z_front: float, z_rear: float, mats: dict):
    for sx in (-1, 1):
        # Front brush-guarded headlights
        add_box(parts, f"{prefix}_hl_box_{sx}", (0.22, 0.14, 0.16), (sx * x_off, y_front, z_front), mats["gunmetal"], bevel=0.01)
        add_box(parts, f"{prefix}_hl_lens_{sx}", (0.14, 0.04, 0.10), (sx * x_off, y_front - 0.065, z_front), mats["headlight"], bevel=0.0)
        # Guard bars
        add_box(parts, f"{prefix}_hg_t_{sx}", (0.25, 0.025, 0.025), (sx * x_off, y_front - 0.10, z_front + 0.07), mats["steel"], bevel=0.0)
        add_box(parts, f"{prefix}_hg_b_{sx}", (0.25, 0.025, 0.025), (sx * x_off, y_front - 0.10, z_front - 0.07), mats["steel"], bevel=0.0)
        # Rear taillight clusters
        add_box(parts, f"{prefix}_tl_box_{sx}", (0.18, 0.08, 0.12), (sx * x_off, y_rear, z_rear), mats["gunmetal"], bevel=0.0)
        add_box(parts, f"{prefix}_tl_lens_{sx}", (0.12, 0.04, 0.07), (sx * x_off, y_rear + 0.035, z_rear), mats["taillight"], bevel=0.0)


def add_antenna(parts: list, name: str, base_pos: tuple[float, float, float], height: float, mat: bpy.types.Material):
    x, y, z = base_pos
    add_cyl(parts, f"{name}_spring", 0.032, 0.024, 0.14, (x, y, z + 0.07), mat, segs=6, bevel=0.0)
    add_cyl(parts, f"{name}_whip", 0.014, 0.007, height, (x, y + 0.08, z + 0.14 + height * 0.5), mat, segs=5, rot=(math.radians(-6), 0, 0), bevel=0.0)


def add_jerrycan(parts: list, name: str, pos: tuple[float, float, float], mat: bpy.types.Material, rot=(0, 0, 0)):
    add_box(parts, name, (0.17, 0.34, 0.44), pos, mat, rot=rot, bevel=0.018)
    add_box(parts, f"{name}_handle", (0.04, 0.18, 0.06), (pos[0], pos[1], pos[2] + 0.23), mat, rot=rot, bevel=0.0)


def add_roof_mg(parts: list, prefix: str, pos: tuple[float, float, float], gun_mat: bpy.types.Material, ammo_mat: bpy.types.Material):
    x, y, z = pos
    add_cyl(parts, f"{prefix}_post", 0.028, 0.028, 0.22, (x, y, z + 0.11), gun_mat, segs=6, bevel=0.0)
    add_box(parts, f"{prefix}_body", (0.09, 0.44, 0.11), (x, y - 0.10, z + 0.25), gun_mat, bevel=0.0)
    add_cyl(parts, f"{prefix}_barrel", 0.018, 0.015, 0.58, (x, y - 0.58, z + 0.26), gun_mat, segs=6, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_box(parts, f"{prefix}_ammo", (0.12, 0.20, 0.16), (x + 0.11, y - 0.10, z + 0.24), ammo_mat, bevel=0.01)


def export_glb(filepath: str):
    """Export scene cleanly to GLB with Godot 4 & Three.js standard settings."""
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_colors=True,
        export_materials='EXPORT',
        export_image_format='AUTO',
        export_lights=False,
        export_cameras=False,
    )


# ---------------------------------------------------------------------------
# 3. Vehicle Builders (6 Hard-Surface AAA Vehicles)
# ---------------------------------------------------------------------------

def build_leopard(tex: dict):
    """Leopard 2A7V MBT (~7.7m hull / ~10m w/ barrel, ~3.75m wide, 7 roadwheels/side)."""
    reset_scene()
    shared = make_batched_mats(tex)
    armor = make_pbr_material("Mat_Leopard_Armor", tex["leopard_armor"], normal_strength=0.95)
    hull_parts = []

    # Main sloped lower+upper hull profile (side view y, z)
    hull_profile = [
        (-3.82, 0.90),  # nose tip beak
        (-3.12, 0.50),  # lower glacis toe
        (3.15, 0.50),   # belly rear
        (3.75, 0.98),   # rear transom lower
        (3.75, 1.50),   # rear transom upper
        (1.25, 1.62),   # raised engine deck step
        (1.05, 1.44),   # fighting compartment deck
        (-2.35, 1.42),  # driver deck
        (-3.82, 0.90),
    ]
    add_profile_extrude_x(hull_parts, "hull_core", hull_profile[:-1], -1.26, 1.26, armor, bevel=0.032)

    # Wide composite armored fenders & glacis add-on wedge (2A7V belly/front upgrade)
    add_box(hull_parts, "glacis_addon", (2.68, 1.15, 0.16), (0, -2.98, 1.18), armor, rot=(math.radians(24), 0, 0), bevel=0.025)
    for sx in (-1, 1):
        # Upper sponson deck over tracks
        add_box(hull_parts, f"sponson_{sx}", (0.64, 7.20, 0.18), (sx * 1.55, 0.02, 1.28), armor, bevel=0.02)
        # 7 hinged heavy composite side skirt panels (thicker front 3 like real 2A7V)
        for i in range(7):
            py = -2.85 + i * 0.96
            th = 0.14 if i < 3 else 0.08
            h = 0.72 if i < 3 else 0.64
            add_box(hull_parts, f"skirt_{sx}_{i}", (th, 0.92, h), (sx * (1.84 + th * 0.15), py, 0.94), armor, bevel=0.0)
        # Front & rear mudflaps
        add_box(hull_parts, f"mudflap_f_{sx}", (0.66, 0.10, 0.44), (sx * 1.55, -3.58, 0.95), shared["rubber"], rot=(math.radians(26), 0, 0), bevel=0.01)
        add_box(hull_parts, f"mudflap_r_{sx}", (0.66, 0.08, 0.42), (sx * 1.55, 3.68, 0.95), shared["rubber"], bevel=0.01)
        # Track belt
        build_track_belt(hull_parts, f"track_{sx}", sx * 1.53, 0.60, -3.10, 3.12, 1.06, 0.05, 0.34, 0.36, shared["tracks"], shared["steel"])

    # Engine deck raised twin fan grilles & exhaust louvers
    add_box(hull_parts, "eng_deck_frame", (2.15, 2.10, 0.08), (0, 2.50, 1.60), armor, bevel=0.016)
    for sx in (-1, 1):
        add_cyl(hull_parts, f"eng_fan_{sx}", 0.48, 0.48, 0.07, (sx * 0.54, 2.38, 1.63), shared["grating"], segs=12, bevel=0.01)
        add_box(hull_parts, f"eng_louver_{sx}", (0.72, 0.46, 0.06), (sx * 0.54, 3.18, 1.62), shared["grating"], bevel=0.0)
        # Rear exhaust ports
        add_box(hull_parts, f"exhaust_{sx}", (0.58, 0.12, 0.24), (sx * 0.62, 3.74, 1.32), shared["grating"], bevel=0.01)

    # Driver hooded hatch + 3 armored periscopes
    add_box(hull_parts, "drv_hatch", (0.56, 0.50, 0.09), (-0.52, -2.02, 1.47), armor, bevel=0.0)
    for px in (-0.68, -0.52, -0.36):
        add_box(hull_parts, f"drv_peri_{px:.2f}", (0.10, 0.09, 0.08), (px, -2.30, 1.48), shared["optics"], bevel=0.0)

    # Tow cables draped across rear/front glacis
    add_tube_along_points(hull_parts, "tow_f", [(-0.98, -3.55, 1.06), (-0.52, -3.22, 1.24), (0.52, -3.22, 1.24), (0.98, -3.55, 1.06)], 0.032, shared["steel"], sides=6)
    add_tube_along_points(hull_parts, "tow_r", [(-1.02, 3.65, 1.42), (-0.6, 3.78, 1.20), (0.6, 3.78, 1.20), (1.02, 3.65, 1.42)], 0.032, shared["steel"], sides=6)
    # Spare track links on nose
    for i in range(4):
        add_box(hull_parts, f"spare_tk_{i}", (0.26, 0.18, 0.07), (-0.45 + i * 0.30, -3.38, 1.15), shared["tracks"], rot=(math.radians(24), 0, 0), bevel=0.0)
    # Tow shackles
    for sx in (-1, 1):
        add_box(hull_parts, f"shackle_f_{sx}", (0.10, 0.22, 0.12), (sx * 0.72, -3.82, 0.88), shared["steel"], bevel=0.01)
        add_box(hull_parts, f"shackle_r_{sx}", (0.10, 0.20, 0.12), (sx * 0.85, 3.78, 1.02), shared["steel"], bevel=0.01)

    add_headlights_and_tail(hull_parts, "leo", 1.18, -3.48, 3.74, 1.38, 1.30, shared)

    # 7 dual roadwheels per side (joined into Hull to avoid 42 extra draw calls)
    for side_label, sx in (("L", 1.0), ("R", -1.0)):
        for i in range(7):
            wy = -2.42 + i * 0.80
            build_roadwheel(
                f"Wheel_{side_label}{i}",
                sx * 1.53, wy, 0.42, 0.35, 0.56,
                armor, shared["rubber"], shared["steel"], parent=None, segs=12,
                collect_into=hull_parts,
            )

    hull = join_parts_into_node(hull_parts, "Hull", pivot_world=(0, 0, 0))

    # Turret node (pivot at turret ring center)
    turret_pivot = (0.0, -0.30, 1.44)
    turret_parts = []
    # Main turret box core
    turret_plan = [
        (-1.28, -1.35), (1.28, -1.35),
        (1.48, -0.30), (1.42, 1.95),
        (1.18, 2.38), (-1.18, 2.38),
        (-1.42, 1.95), (-1.48, -0.30),
    ]
    add_profile_extrude_z(turret_parts, "tur_core", turret_plan, 1.44, 2.28, armor, bevel=0.036, top_scale=(0.95, 0.96), top_shift_y=0.04)

    # Iconic Leopard 2A7V wedge arrowhead composite cheeks flanking mantlet
    for sx in (-1, 1):
        wedge_pts = [
            (sx * 0.28, -1.62), (sx * 1.32, -1.20),
            (sx * 1.38, -0.45), (sx * 0.28, -0.45),
        ]
        # Build angled arrowhead wedge cheek explicitly (sharp horizontal ridge!)
        bm = _new_part_bm()
        z_bot, z_mid, z_top = 1.48, 1.88, 2.26
        in_x = sx * 0.30
        out_x = sx * 1.38
        # Tip protrudes sharply forward (-Y) along mid height!
        pts_b = [bm.verts.new((in_x, -1.38, z_bot)), bm.verts.new((out_x, -0.95, z_bot)), bm.verts.new((out_x, -0.32, z_bot)), bm.verts.new((in_x, -0.32, z_bot))]
        pts_m = [bm.verts.new((in_x, -2.02, z_mid)), bm.verts.new((sx * 1.44, -1.28, z_mid)), bm.verts.new((sx * 1.46, -0.32, z_mid)), bm.verts.new((in_x, -0.32, z_mid))]
        pts_t = [bm.verts.new((in_x, -1.38, z_top)), bm.verts.new((out_x, -0.95, z_top)), bm.verts.new((out_x, -0.32, z_top)), bm.verts.new((in_x, -0.32, z_top))]
        def _quad(a, b, c, d):
            bm.faces.new([a, b, c, d])
        _quad(pts_b[0], pts_b[1], pts_m[1], pts_m[0])
        _quad(pts_m[0], pts_m[1], pts_t[1], pts_t[0])
        _quad(pts_b[1], pts_b[2], pts_m[2], pts_m[1])
        _quad(pts_m[1], pts_m[2], pts_t[2], pts_t[1])
        _quad(pts_t[0], pts_t[1], pts_t[2], pts_t[3])
        _quad(pts_b[3], pts_b[2], pts_b[1], pts_b[0])
        _quad(pts_b[0], pts_m[0], pts_m[3], pts_b[3])
        _quad(pts_m[0], pts_t[0], pts_t[3], pts_m[3])
        _quad(pts_b[2], pts_b[3], pts_t[3], pts_t[2])
        turret_parts.append(_finalize_part(bm, f"wedge_cheek_{sx}", armor, bevel_width=0.0, uv_scale=0.55))

    # Gun mantlet housing recessed between arrowhead cheeks
    add_box(turret_parts, "mantlet", (0.62, 0.56, 0.68), (0.0, -1.62, 1.88), armor, bevel=0.03)
    add_box(turret_parts, "coax_port", (0.09, 0.24, 0.09), (0.20, -1.94, 1.88), shared["gunmetal"], bevel=0.0)

    # Gunner EMES 15 doghouse sight recessed in right cheek top
    add_box(turret_parts, "emes_box", (0.48, 0.52, 0.36), (-0.72, -1.26, 2.34), armor, bevel=0.02)
    add_box(turret_parts, "emes_lens", (0.32, 0.06, 0.20), (-0.72, -1.52, 2.34), shared["optics"], bevel=0.0)

    # Commander elevated PERI R17A3 CITV panoramic sight
    add_cyl(turret_parts, "citv_base", 0.16, 0.18, 0.24, (0.58, -0.45, 2.40), armor, segs=10, bevel=0.01)
    add_box(turret_parts, "citv_head", (0.28, 0.30, 0.28), (0.58, -0.45, 2.60), armor, bevel=0.018)
    add_box(turret_parts, "citv_lens", (0.20, 0.06, 0.14), (0.58, -0.60, 2.61), shared["optics"], bevel=0.0)

    # Commander & loader hatches + roof MG3
    add_cyl(turret_parts, "hatch_cmd", 0.34, 0.34, 0.07, (-0.56, -0.05, 2.31), armor, segs=10, bevel=0.01)
    add_cyl(turret_parts, "hatch_ldr", 0.32, 0.32, 0.07, (0.56, 0.18, 2.31), armor, segs=10, bevel=0.01)
    add_roof_mg(turret_parts, "leo_mg3", (0.58, -0.10, 2.33), shared["gunmetal"], shared["crate_olive"])

    # Side bustle stowage boxes + rear slatted bustle rack
    for sx in (-1, 1):
        add_box(turret_parts, f"tur_bin_{sx}", (0.24, 1.85, 0.56), (sx * 1.50, 0.85, 1.88), armor, bevel=0.02)
        add_smoke_cluster(turret_parts, f"leo_smk_{sx}", (sx * 1.52, -0.20, 1.98), sx * math.radians(-22), 8, shared["gunmetal"], shared["rubber"])
    # Rear bustle rack frame & slatted bars
    add_box(turret_parts, "bustle_bot", (2.22, 0.62, 0.06), (0.0, 2.66, 1.66), shared["gunmetal"], bevel=0.01)
    for k in range(3):
        add_box(turret_parts, f"bustle_bar_{k}", (2.26, 0.05, 0.05), (0.0, 2.94, 1.82 + k * 0.16), shared["gunmetal"], bevel=0.0)
    for sx in (-1, 1):
        add_box(turret_parts, f"bustle_side_{sx}", (0.05, 0.62, 0.50), (sx * 1.12, 2.66, 1.91), shared["gunmetal"], bevel=0.0)
        add_antenna(turret_parts, f"leo_ant_{sx}", (sx * 0.92, 1.95, 2.28), 1.45, shared["gunmetal"])
    # Rolled tarp & jerrycan inside bustle rack
    add_cyl(turret_parts, "bustle_tarp", 0.19, 0.19, 1.18, (-0.30, 2.62, 1.88), shared["canvas"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.02)
    add_jerrycan(turret_parts, "leo_jcan", (0.72, 2.62, 1.90), shared["jerrycan"])

    turret = join_parts_into_node(turret_parts, "Turret", pivot_world=turret_pivot, parent=hull)

    # Barrel node (child of Turret, pivot at trunnion so recoil slides along +Y Blender / -Z glTF)
    barrel_pivot = (0.0, -1.70, 1.88)
    barrel_parts = []
    # Base thermal sleeve
    add_cyl(barrel_parts, "b_base", 0.145, 0.132, 1.60, (0, -2.50, 1.88), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    # Asymmetric bore evacuator (fume extractor)
    add_cyl(barrel_parts, "b_evac", 0.188, 0.188, 0.72, (0, -3.55, 1.88), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.018)
    # Long L/55 forward smoothbore barrel with thermal wrap
    add_cyl(barrel_parts, "b_mid", 0.116, 0.100, 2.75, (0, -5.22, 1.88), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    # Gunmetal muzzle ring + MRS (muzzle reference sensor)
    add_cyl(barrel_parts, "b_muzzle", 0.120, 0.115, 0.24, (0, -6.66, 1.88), shared["gunmetal"], segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_box(barrel_parts, "b_mrs", (0.06, 0.08, 0.14), (0.0, -6.58, 2.02), shared["gunmetal"], bevel=0.0)
    # Inner dark bore recess
    add_cyl(barrel_parts, "b_bore", 0.072, 0.072, 0.10, (0, -6.76, 1.88), shared["polymer_blk"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)

    barrel = join_parts_into_node(barrel_parts, "Barrel", pivot_world=barrel_pivot, parent=turret)
    make_empty_node("Muzzle", (0.0, -6.82, 1.88), parent=barrel)

    out_path = os.path.join(MODELS_DIR, "leopard.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_bradley(tex: dict):
    """M2A3 Bradley IFV (~6.55m long, ~3.6m wide, 6 roadwheels/side, TOW pod, ERA bricks)."""
    reset_scene()
    shared = make_batched_mats(tex)
    armor = make_pbr_material("Mat_Bradley_Armor", tex["bradley_armor"], normal_strength=0.95)
    hull_parts = []

    hull_profile = [
        (-3.26, 0.96),  # trim vane beak
        (-2.65, 0.48),  # lower glacis toe
        (2.85, 0.48),   # belly rear
        (3.22, 0.88),   # rear ramp hinge
        (3.02, 1.94),   # sloped rear troop ramp top
        (1.65, 1.96),   # troop roof
        (-1.55, 1.90),  # forward deck
        (-3.26, 0.96),
    ]
    add_profile_extrude_x(hull_parts, "hull_core", hull_profile[:-1], -1.24, 1.24, armor, bevel=0.032)

    # Folded bow trim vane & rear troop ramp recessed infantry door
    add_box(hull_parts, "trim_vane", (2.60, 0.56, 0.08), (0, -2.96, 1.28), armor, rot=(math.radians(32), 0, 0), bevel=0.015)
    add_box(hull_parts, "ramp_door", (0.96, 0.10, 0.86), (-0.18, 3.13, 1.38), armor, rot=(math.radians(-10), 0, 0), bevel=0.018)
    add_box(hull_parts, "ramp_frame", (2.18, 0.10, 1.02), (0, 3.14, 1.40), armor, rot=(math.radians(-10), 0, 0), bevel=0.02)

    # Track sponsons, BRAT reactive ERA armor bricks, side skirts & track belts
    for sx in (-1, 1):
        add_box(hull_parts, f"sponson_{sx}", (0.58, 6.08, 0.32), (sx * 1.44, 0.10, 1.28), armor, bevel=0.02)
        add_box(hull_parts, f"skirt_base_{sx}", (0.12, 5.75, 0.68), (sx * 1.72, 0.05, 0.94), armor, bevel=0.016)
        # Rows of distinctive chamfered BRAT ERA reactive tiles along hull sides
        for col in range(8):
            py = -2.25 + col * 0.68
            add_box(hull_parts, f"era_lo_{sx}_{col}", (0.12, 0.58, 0.34), (sx * 1.80, py, 0.88), armor, bevel=0.0)
            add_box(hull_parts, f"era_hi_{sx}_{col}", (0.12, 0.58, 0.34), (sx * 1.74, py, 1.36), armor, bevel=0.0)
        # Front mudflaps
        add_box(hull_parts, f"mudflap_{sx}", (0.58, 0.10, 0.42), (sx * 1.44, -2.98, 0.92), shared["rubber"], rot=(math.radians(24), 0, 0), bevel=0.01)
        build_track_belt(hull_parts, f"track_{sx}", sx * 1.42, 0.52, -2.55, 2.55, 0.98, 0.05, 0.30, 0.32, shared["tracks"], shared["steel"])

    # Upper glacis ERA tiles
    for i in range(4):
        add_box(hull_parts, f"era_glac_{i}", (0.52, 0.42, 0.11), (-0.82 + i * 0.55, -2.18, 1.54), armor, rot=(math.radians(31), 0, 0), bevel=0.0)

    # Engine exhaust grille (right front hull deck!) & driver hatch (left front!)
    add_box(hull_parts, "eng_grille", (0.86, 0.92, 0.05), (-0.68, -1.86, 1.89), shared["grating"], bevel=0.0)
    add_box(hull_parts, "drv_hood", (0.62, 0.58, 0.14), (0.62, -1.65, 1.95), armor, bevel=0.016)
    for px in (0.44, 0.62, 0.80):
        add_box(hull_parts, f"drv_peri_{px:.2f}", (0.10, 0.09, 0.09), (px, -1.96, 1.96), shared["optics"], bevel=0.0)
    # Rear troop roof hatch + external vision blocks
    add_box(hull_parts, "troop_hatch", (0.96, 0.86, 0.09), (0.0, 2.24, 1.98), armor, bevel=0.016)
    # Tow cables & spare jerry cans
    add_jerrycan(hull_parts, "brad_jc_1", (0.95, 2.75, 2.16), shared["jerrycan"])
    add_jerrycan(hull_parts, "brad_jc_2", (-0.95, 2.75, 2.16), shared["jerrycan"])
    add_headlights_and_tail(hull_parts, "brad", 1.05, -2.92, 3.16, 1.38, 1.62, shared)

    # 6 dual roadwheels per side (joined into Hull to avoid 36 extra draw calls)
    for side_label, sx in (("L", 1.0), ("R", -1.0)):
        for i in range(6):
            wy = -1.96 + i * 0.78
            build_roadwheel(
                f"Wheel_{side_label}{i}",
                sx * 1.42, wy, 0.39, 0.32, 0.48,
                armor, shared["rubber"], shared["steel"], parent=None, segs=12,
                collect_into=hull_parts,
            )

    hull = join_parts_into_node(hull_parts, "Hull", pivot_world=(0, 0, 0))

    # Tall boxy Bradley turret
    turret_pivot = (0.0, 0.25, 1.94)
    turret_parts = []
    tur_plan = [
        (-0.88, -0.82), (0.88, -0.82),
        (1.04, 0.08), (0.96, 1.28),
        (-0.96, 1.28), (-1.04, 0.08),
    ]
    add_profile_extrude_z(turret_parts, "tur_core", tur_plan, 1.94, 2.72, armor, bevel=0.032, top_scale=(0.88, 0.88), top_shift_y=0.06)
    # Frontal ERA cheek plates + armored turret side ERA bricks
    for sx in (-1, 1):
        add_box(turret_parts, f"t_era_f_{sx}", (0.58, 0.14, 0.56), (sx * 0.56, -0.78, 2.34), armor, rot=(math.radians(16), 0, sx * math.radians(-12)), bevel=0.015)
        for j in range(2):
            add_box(turret_parts, f"t_era_s_{sx}_{j}", (0.12, 0.56, 0.48), (sx * 1.04, 0.15 + j * 0.62, 2.32), armor, bevel=0.0)

    # Gun mantlet housing
    add_box(turret_parts, "mantlet", (0.56, 0.44, 0.46), (0.0, -0.88, 2.34), armor, bevel=0.025)

    # Iconic side-mounted armored DUAL TOW missile launcher pod (left side +X)
    add_box(turret_parts, "tow_arm", (0.28, 0.34, 0.22), (1.06, 0.42, 2.38), shared["gunmetal"], bevel=0.0)
    add_box(turret_parts, "tow_pod", (0.58, 1.24, 0.34), (1.36, 0.22, 2.48), armor, bevel=0.022)
    # Twin recessed TOW tube faces
    for tx in (1.22, 1.50):
        add_cyl(turret_parts, f"tow_cap_f_{tx:.2f}", 0.105, 0.105, 0.08, (tx, -0.42, 2.48), shared["gunmetal"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
        add_cyl(turret_parts, f"tow_cap_r_{tx:.2f}", 0.105, 0.105, 0.08, (tx, 0.86, 2.48), shared["gunmetal"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)

    # IBAS primary sight + Commander Independent Viewer (CIV)
    add_box(turret_parts, "ibas_box", (0.44, 0.42, 0.32), (-0.54, -0.42, 2.82), armor, bevel=0.018)
    add_box(turret_parts, "ibas_lens", (0.30, 0.06, 0.18), (-0.54, -0.63, 2.82), shared["optics"], bevel=0.0)
    add_cyl(turret_parts, "civ_base", 0.16, 0.16, 0.22, (0.44, 0.32, 2.82), armor, segs=10, bevel=0.01)
    add_box(turret_parts, "civ_head", (0.28, 0.28, 0.26), (0.44, 0.32, 3.00), armor, bevel=0.016)
    add_box(turret_parts, "civ_lens", (0.20, 0.05, 0.14), (0.44, 0.17, 3.00), shared["optics"], bevel=0.0)

    # Smoke launchers (2x4 tubes)
    for sx in (-1, 1):
        add_smoke_cluster(turret_parts, f"brad_smk_{sx}", (sx * 0.90, -0.62, 2.44), sx * math.radians(-18), 4, shared["gunmetal"], shared["rubber"])

    # Rear bustle wire stowage rack + rolled tarp + twin antennas
    add_box(turret_parts, "bustle_bot", (1.68, 0.56, 0.06), (0.0, 1.54, 2.12), shared["gunmetal"], bevel=0.0)
    for k in range(2):
        add_box(turret_parts, f"bustle_bar_{k}", (1.72, 0.045, 0.045), (0.0, 1.80, 2.30 + k * 0.18), shared["gunmetal"], bevel=0.0)
    add_cyl(turret_parts, "bustle_tarp", 0.18, 0.18, 1.24, (0.0, 1.52, 2.32), shared["canvas"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.02)
    for sx in (-1, 1):
        add_antenna(turret_parts, f"brad_ant_{sx}", (sx * 0.72, 1.12, 2.72), 1.40, shared["gunmetal"])

    turret = join_parts_into_node(turret_parts, "Turret", pivot_world=turret_pivot, parent=hull)

    # Barrel node: 25mm M242 Bushmaster chain gun + fluted barrel + coaxial port
    barrel_pivot = (0.0, -0.92, 2.34)
    barrel_parts = []
    add_box(barrel_parts, "b_shroud", (0.20, 0.52, 0.20), (0.0, -1.16, 2.34), shared["gunmetal"], bevel=0.015)
    add_cyl(barrel_parts, "b_tube", 0.056, 0.042, 1.65, (0.0, -2.14, 2.34), shared["gunmetal"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
    # Fluted flash suppressor
    add_cyl(barrel_parts, "b_flash", 0.064, 0.058, 0.18, (0.0, -3.02, 2.34), shared["steel"], segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)
    # Coaxial 7.62 stub
    add_cyl(barrel_parts, "b_coax", 0.022, 0.020, 0.42, (0.22, -1.24, 2.34), shared["gunmetal"], segs=6, rot=(math.pi / 2, 0, 0), bevel=0.0)
    barrel = join_parts_into_node(barrel_parts, "Barrel", pivot_world=barrel_pivot, parent=turret)
    make_empty_node("Muzzle", (0.0, -3.14, 2.34), parent=barrel)

    out_path = os.path.join(MODELS_DIR, "bradley.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_t90(tex: dict):
    """T-90M MBT (~6.9m hull, ~9.5m w/ barrel, ~3.78m wide, Relikt ERA, Shtora eyes, fuel drums)."""
    reset_scene()
    shared = make_batched_mats(tex)
    armor = make_pbr_material("Mat_T90_Armor", tex["t90_armor"], normal_strength=0.95)
    hull_parts = []

    hull_profile = [
        (-3.42, 0.86),  # low sharp glacis nose
        (-2.78, 0.46),  # belly front
        (2.85, 0.46),   # belly rear
        (3.42, 0.88),   # rear lower
        (3.42, 1.38),   # rear deck upper
        (-1.45, 1.40),  # low sleek hull roof
        (-3.42, 0.86),
    ]
    add_profile_extrude_x(hull_parts, "hull_core", hull_profile[:-1], -1.22, 1.22, armor, bevel=0.030)

    # Front glacis Relikt ERA bricks & V-splash guard
    for row in range(2):
        for col in range(5):
            add_box(hull_parts, f"g_era_{row}_{col}", (0.44, 0.48, 0.11),
                    (-0.92 + col * 0.46, -2.10 - row * 0.52, 1.28 - row * 0.16),
                    armor, rot=(math.radians(17), 0, 0), bevel=0.0)
    add_box(hull_parts, "splash_l", (1.08, 0.08, 0.14), (0.50, -2.78, 1.18), armor, rot=(0, 0, math.radians(-14)), bevel=0.01)
    add_box(hull_parts, "splash_r", (1.08, 0.08, 0.14), (-0.50, -2.78, 1.18), armor, rot=(0, 0, math.radians(14)), bevel=0.01)

    # Side fenders, heavy front Relikt skirt panels + rear rubber curtains + tracks
    for sx in (-1, 1):
        add_box(hull_parts, f"sponson_{sx}", (0.64, 6.62, 0.16), (sx * 1.54, 0.0, 1.20), armor, bevel=0.018)
        for i in range(6):
            py = -2.42 + i * 0.94
            mat_sk = armor if i < 4 else shared["rubber"]
            th = 0.14 if i < 3 else 0.08
            add_box(hull_parts, f"skirt_{sx}_{i}", (th, 0.88, 0.66), (sx * 1.84, py, 0.88), mat_sk, bevel=0.0)
            if i < 3:
                # Chamfered Relikt side ERA panel
                add_box(hull_parts, f"side_era_{sx}_{i}", (0.10, 0.72, 0.48), (sx * 1.92, py, 0.92), armor, bevel=0.0)
        build_track_belt(hull_parts, f"track_{sx}", sx * 1.52, 0.58, -2.78, 2.82, 0.98, 0.05, 0.32, 0.34, shared["tracks"], shared["steel"])

    # Engine deck radiator grilles
    add_box(hull_parts, "eng_grill_l", (0.86, 1.15, 0.07), (0.52, 2.08, 1.42), shared["grating"], bevel=0.01)
    add_box(hull_parts, "eng_grill_r", (0.86, 1.15, 0.07), (-0.52, 2.08, 1.42), shared["grating"], bevel=0.01)
    add_box(hull_parts, "exhaust_side", (0.14, 1.05, 0.24), (1.82, 2.22, 1.24), shared["grating"], bevel=0.01)

    # Iconic T-90 TWIN external cylindrical rear fuel drums + unditching log!
    for sx in (-1, 1):
        add_cyl(hull_parts, f"fuel_drum_{sx}", 0.27, 0.27, 0.92, (sx * 0.64, 3.62, 1.22), armor, segs=12, rot=(0, math.pi / 2, 0), bevel=0.022)
        add_box(hull_parts, f"drum_strap_{sx}_a", (0.06, 0.60, 0.54), (sx * 0.42, 3.55, 1.20), shared["gunmetal"], bevel=0.0)
        add_box(hull_parts, f"drum_strap_{sx}_b", (0.06, 0.60, 0.54), (sx * 0.86, 3.55, 1.20), shared["gunmetal"], bevel=0.0)
    add_cyl(hull_parts, "unditch_log", 0.14, 0.14, 2.65, (0.0, 3.52, 0.84), shared["wood"], segs=8, rot=(0, math.pi / 2, 0), bevel=0.01)

    add_headlights_and_tail(hull_parts, "t90", 1.18, -3.12, 3.38, 1.26, 1.32, shared)
    # 6 spoked roadwheels per side (joined into Hull to avoid 36 extra draw calls)
    for side_label, sx in (("L", 1.0), ("R", -1.0)):
        for i in range(6):
            wy = -2.14 + i * 0.86
            build_roadwheel(
                f"Wheel_{side_label}{i}",
                sx * 1.52, wy, 0.40, 0.34, 0.54,
                armor, shared["rubber"], shared["steel"], parent=None, segs=12,
                collect_into=hull_parts,
            )

    hull = join_parts_into_node(hull_parts, "Hull", pivot_world=(0, 0, 0))

    # Low sleek T-90M turret with Relikt wedge ERA cheeks + Shtora IR eyes + rear slat bustle!
    turret_pivot = (0.0, -0.15, 1.40)
    turret_parts = []
    tur_plan = [
        (-1.12, -1.20), (1.12, -1.20),
        (1.38, -0.25), (1.28, 1.18),
        (0.86, 1.56), (-0.86, 1.56),
        (-1.28, 1.18), (-1.38, -0.25),
    ]
    add_profile_extrude_z(turret_parts, "tur_core", tur_plan, 1.40, 2.08, armor, bevel=0.04, top_scale=(0.86, 0.88), top_shift_y=0.04)

    # Relikt wedge ERA arrowhead cheek blocks wrapping front turret
    for sx in (-1, 1):
        for k in range(3):
            add_box(
                turret_parts, f"t_relikt_{sx}_{k}",
                (0.56, 0.36, 0.52),
                (sx * (0.58 + k * 0.36), -1.32 + k * 0.34, 1.74),
                armor, rot=(math.radians(18), 0, sx * math.radians(-38)), bevel=0.018
            )
        # Side turret ERA chevron skirts
        add_box(turret_parts, f"t_side_era_{sx}", (0.14, 1.40, 0.46), (sx * 1.42, 0.44, 1.74), armor, bevel=0.0)

    # Iconic Shtora-1 IR Dazzler "eyes" flanking gun mantlet!
    add_box(turret_parts, "mantlet", (0.58, 0.50, 0.54), (0.0, -1.32, 1.74), armor, bevel=0.025)
    for sx in (-1, 1):
        add_box(turret_parts, f"shtora_box_{sx}", (0.34, 0.32, 0.28), (sx * 0.54, -1.38, 1.76), shared["gunmetal"], bevel=0.015)
        add_cyl(turret_parts, f"shtora_eye_{sx}", 0.11, 0.11, 0.08, (sx * 0.54, -1.55, 1.76), shared["shtora"], segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)

    # Rear welded bustle + iconic horizontal slat/cage armor skirt!
    add_box(turret_parts, "t90_bustle", (1.68, 0.72, 0.46), (0.0, 1.78, 1.82), armor, bevel=0.02)
    for k in range(3):
        add_box(turret_parts, f"slat_r_{k}", (1.92, 0.04, 0.045), (0.0, 2.22, 1.62 + k * 0.14), shared["gunmetal"], bevel=0.0)
        for sx in (-1, 1):
            add_box(turret_parts, f"slat_s_{sx}_{k}", (0.04, 0.85, 0.045), (sx * 0.96, 1.80, 1.62 + k * 0.14), shared["gunmetal"], bevel=0.0)
    # Deep wading snorkel tube strapped behind bustle
    add_cyl(turret_parts, "snorkel", 0.095, 0.095, 1.65, (0.0, 2.08, 2.12), armor, segs=8, rot=(0, math.pi / 2, 0), bevel=0.0)

    # Smoke launchers tucked behind cheeks (2x6)
    for sx in (-1, 1):
        add_smoke_cluster(turret_parts, f"t90_smk_{sx}", (sx * 1.24, -0.35, 1.86), sx * math.radians(-26), 6, shared["gunmetal"], shared["rubber"])

    # Gunner Sosna-U thermal sight + Commander cupola + Kord 12.7mm heavy MG
    add_box(turret_parts, "sosna_box", (0.38, 0.42, 0.28), (0.48, -0.52, 2.18), armor, bevel=0.016)
    add_box(turret_parts, "sosna_lens", (0.26, 0.06, 0.16), (0.48, -0.73, 2.18), shared["optics"], bevel=0.0)
    add_cyl(turret_parts, "cmd_cupola", 0.34, 0.32, 0.18, (-0.48, 0.10, 2.15), armor, segs=10, bevel=0.0)
    add_roof_mg(turret_parts, "t90_kord", (-0.48, -0.05, 2.24), shared["gunmetal"], shared["crate_olive"])
    add_antenna(turret_parts, "t90_ant", (0.76, 1.38, 2.06), 1.55, shared["gunmetal"])

    turret = join_parts_into_node(turret_parts, "Turret", pivot_world=turret_pivot, parent=hull)

    # Barrel: 125mm 2A46M smoothbore + bore evacuator
    barrel_pivot = (0.0, -1.36, 1.74)
    barrel_parts = []
    add_cyl(barrel_parts, "b_base", 0.145, 0.130, 1.75, (0, -2.24, 1.74), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_cyl(barrel_parts, "b_evac", 0.192, 0.192, 0.70, (0, -3.45, 1.74), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.016)
    add_cyl(barrel_parts, "b_fwd", 0.118, 0.104, 2.22, (0, -4.88, 1.74), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_cyl(barrel_parts, "b_muzzle", 0.120, 0.114, 0.22, (0, -6.05, 1.74), shared["gunmetal"], segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_cyl(barrel_parts, "b_bore", 0.075, 0.075, 0.10, (0, -6.14, 1.74), shared["polymer_blk"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
    barrel = join_parts_into_node(barrel_parts, "Barrel", pivot_world=barrel_pivot, parent=turret)
    make_empty_node("Muzzle", (0.0, -6.20, 1.74), parent=barrel)

    out_path = os.path.join(MODELS_DIR, "t90.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_bmp3(tex: dict):
    """BMP-3 IFV (~7.14m long, ~3.2m wide, boat-like amphibious hull, twin 100mm+30mm guns)."""
    reset_scene()
    shared = make_batched_mats(tex)
    armor = make_pbr_material("Mat_BMP3_Armor", tex["bmp3_armor"], normal_strength=0.95)
    hull_parts = []

    # Sleek wedge boat-like amphibious hull
    hull_profile = [
        (-3.55, 1.05),  # sharp amphibious bow prow
        (-2.62, 0.44),  # lower bow hull
        (2.86, 0.44),   # flat belly
        (3.52, 0.86),   # transom bevel
        (3.52, 1.56),   # vertical stern
        (-1.45, 1.58),  # long sloped deck
        (-3.55, 1.05),
    ]
    add_profile_extrude_x(hull_parts, "hull_core", hull_profile[:-1], -1.16, 1.16, armor, bevel=0.032)

    # Folded bow wave-deflector trim vane
    add_box(hull_parts, "trim_vane", (2.60, 0.58, 0.08), (0.0, -3.12, 1.24), armor, rot=(math.radians(16), 0, 0), bevel=0.015)

    # Sloped upper amphibious sponsons, side skirts & tracks
    for sx in (-1, 1):
        add_box(hull_parts, f"sponson_{sx}", (0.48, 6.72, 0.24), (sx * 1.36, 0.04, 1.28), armor, bevel=0.022)
        add_box(hull_parts, f"skirt_{sx}", (0.10, 6.32, 0.52), (sx * 1.58, 0.08, 0.94), armor, bevel=0.0)
        # Iconic twin bow-mounted PKT machine gun fender blisters!
        add_cyl(hull_parts, f"bow_mg_dome_{sx}", 0.14, 0.10, 0.22, (sx * 1.14, -2.75, 1.36), armor, segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)
        add_cyl(hull_parts, f"bow_mg_bar_{sx}", 0.020, 0.018, 0.48, (sx * 1.14, -3.05, 1.36), shared["gunmetal"], segs=6, rot=(math.pi / 2, 0, 0), bevel=0.0)
        # Rear amphibious waterjet propulsion shrouds!
        add_cyl(hull_parts, f"waterjet_{sx}", 0.20, 0.18, 0.22, (sx * 0.72, 3.56, 1.02), shared["gunmetal"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.01)
        build_track_belt(hull_parts, f"track_{sx}", sx * 1.34, 0.42, -2.92, 2.92, 0.94, 0.05, 0.28, 0.30, shared["tracks"], shared["steel"])

    # Twin long rear troop hatches + engine cooling grille near stern transom
    for sx in (-1, 1):
        add_box(hull_parts, f"troop_hatch_{sx}", (0.64, 1.08, 0.08), (sx * 0.42, 2.30, 1.60), armor, bevel=0.0)
    add_box(hull_parts, "rear_grille", (1.68, 0.56, 0.07), (0.0, 3.16, 1.59), shared["grating"], bevel=0.01)
    # Center driver hatch + periscopes
    add_box(hull_parts, "drv_hatch", (0.58, 0.50, 0.08), (0.0, -2.02, 1.50), armor, bevel=0.0)
    for px in (-0.18, 0.0, 0.18):
        add_box(hull_parts, f"drv_peri_{px:.2f}", (0.09, 0.08, 0.08), (px, -2.32, 1.48), shared["optics"], bevel=0.0)
    # Exhaust pipe on right side deck
    add_box(hull_parts, "exhaust_port", (0.14, 0.62, 0.18), (-1.54, 1.98, 1.38), shared["grating"], bevel=0.01)

    add_headlights_and_tail(hull_parts, "bmp3", 0.96, -3.26, 3.50, 1.36, 1.42, shared)
    # 6 dual roadwheels per side (joined into Hull to avoid 36 extra draw calls)
    for side_label, sx in (("L", 1.0), ("R", -1.0)):
        for i in range(6):
            wy = -2.28 + i * 0.91
            build_roadwheel(
                f"Wheel_{side_label}{i}",
                sx * 1.34, wy, 0.36, 0.29, 0.38,
                armor, shared["rubber"], shared["steel"], parent=None, segs=12,
                collect_into=hull_parts,
            )

    hull = join_parts_into_node(hull_parts, "Hull", pivot_world=(0, 0, 0))

    # Low compact rounded conical BMP-3 turret
    turret_pivot = (0.0, -0.10, 1.58)
    turret_parts = []
    # Smooth 10-sided low truncated cone turret
    tur_pts = []
    for k in range(10):
        a = 2.0 * math.pi * k / 10.0 + math.pi / 10.0
        tur_pts.append((math.cos(a) * 1.06, -0.10 + math.sin(a) * 1.08))
    add_profile_extrude_z(turret_parts, "tur_cone", tur_pts, 1.58, 2.18, armor, bevel=0.032, top_scale=(0.76, 0.78), top_shift_y=0.04)

    # Mantlet housing for twin 100mm + 30mm guns
    add_box(turret_parts, "mantlet", (0.58, 0.44, 0.38), (0.0, -1.06, 1.88), armor, bevel=0.025)
    # Commander & gunner optics domes + IR spotlight
    add_box(turret_parts, "gunner_sight", (0.28, 0.30, 0.24), (-0.42, -0.32, 2.26), armor, bevel=0.0)
    add_box(turret_parts, "gunner_lens", (0.18, 0.05, 0.14), (-0.42, -0.47, 2.26), shared["optics"], bevel=0.0)
    add_cyl(turret_parts, "cmd_cupola", 0.28, 0.26, 0.14, (0.36, 0.04, 2.24), armor, segs=10, bevel=0.01)
    add_cyl(turret_parts, "ir_spot", 0.11, 0.11, 0.16, (0.48, -0.78, 1.98), shared["gunmetal"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_cyl(turret_parts, "ir_lens", 0.08, 0.08, 0.04, (0.48, -0.87, 1.98), shared["optics"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)

    # 2x3 smoke discharger clusters flanking turret cheeks
    for sx in (-1, 1):
        add_smoke_cluster(turret_parts, f"bmp_smk_{sx}", (sx * 0.96, -0.52, 1.88), sx * math.radians(-22), 3, shared["gunmetal"], shared["rubber"])
    add_antenna(turret_parts, "bmp_ant", (0.58, 0.56, 2.16), 1.48, shared["gunmetal"])

    turret = join_parts_into_node(turret_parts, "Turret", pivot_world=turret_pivot, parent=hull)

    # Twin coupled barrel assembly: thick 100mm 2A70 + slender longer 30mm 2A72 coaxial!
    barrel_pivot = (0.0, -1.08, 1.88)
    barrel_parts = []
    add_cyl(barrel_parts, "b_100mm", 0.088, 0.078, 2.25, (-0.04, -2.20, 1.88), armor, segs=12, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_cyl(barrel_parts, "b_100_bore", 0.058, 0.058, 0.08, (-0.04, -3.32, 1.88), shared["polymer_blk"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
    # Longer slender 30mm autocannon clamped right beside the 100mm!
    add_cyl(barrel_parts, "b_30mm", 0.036, 0.028, 2.86, (0.14, -2.50, 1.88), shared["gunmetal"], segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_cyl(barrel_parts, "b_30_flash", 0.044, 0.038, 0.16, (0.14, -3.98, 1.88), shared["steel"], segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)
    # Spacer clamping collar uniting the twin barrels!
    add_box(barrel_parts, "b_clamp", (0.24, 0.14, 0.12), (0.05, -2.35, 1.88), shared["gunmetal"], bevel=0.0)
    barrel = join_parts_into_node(barrel_parts, "Barrel", pivot_world=barrel_pivot, parent=turret)
    make_empty_node("Muzzle", (0.0, -3.40, 1.88), parent=barrel)

    out_path = os.path.join(MODELS_DIR, "bmp3.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_lorry(tex: dict):
    """6x6 Armored Military Supply Lorry (~7.4m long, ~2.55m wide, 6 wheels + Cargo_0..3)."""
    reset_scene()
    shared = make_batched_mats(tex)
    armor = make_pbr_material("Mat_Lorry_Armor", tex["lorry_armor"], normal_strength=0.90)
    wheel_atlas = make_pbr_material("Mat_Lorry_Wheel", tex["lorry_wheel_atlas"], normal_strength=0.85)
    hull_parts = []

    # Heavy ladder chassis frame rails + crossmembers + 3 axle housings
    for sx in (-1, 1):
        add_box(hull_parts, f"rail_{sx}", (0.14, 7.12, 0.28), (sx * 0.48, 0.0, 0.90), shared["gunmetal"], bevel=0.0)
    for ay in (-2.28, 1.05, 2.48):
        add_cyl(hull_parts, f"axle_{ay:.2f}", 0.11, 0.11, 2.08, (0, ay, 0.56), shared["gunmetal"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)
        add_cyl(hull_parts, f"diff_{ay:.2f}", 0.20, 0.20, 0.26, (0, ay, 0.56), shared["gunmetal"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.01)

    # Heavy steel front winch bumper + tow shackles + headlights
    add_box(hull_parts, "bumper_f", (2.52, 0.34, 0.40), (0, -3.52, 0.92), shared["gunmetal"], bevel=0.025)
    add_box(hull_parts, "winch", (0.58, 0.22, 0.24), (0, -3.62, 0.88), shared["steel"], bevel=0.0)
    add_headlights_and_tail(hull_parts, "lor", 0.98, -3.66, 3.58, 0.94, 1.06, shared)

    # Angular armored Rheinmetall HX / MAN KAT1-inspired forward-control cab
    add_box(hull_parts, "cab_low", (2.46, 2.22, 0.98), (0, -2.38, 1.56), armor, bevel=0.032)
    add_box(hull_parts, "cab_grille_back", (1.68, 0.10, 0.58), (0, -3.49, 1.54), shared["polymer_blk"], bevel=0.0)
    for gi in range(4):
        add_box(hull_parts, f"cab_grille_slat_{gi}", (1.64, 0.05, 0.05), (0, -3.54, 1.34 + gi * 0.13), shared["gunmetal"], bevel=0.0)
    # Upper cab with angled windshield frame
    cab_profile = [
        (-3.46, 1.98), (-3.22, 2.86), (-1.28, 2.86), (-1.28, 1.98),
    ]
    add_profile_extrude_x(hull_parts, "cab_upper", cab_profile, -1.20, 1.20, armor, bevel=0.03)
    # Twin recessed armored ballistic windshield panes + divider pillar
    for sx in (-1, 1):
        add_box(hull_parts, f"windsh_{sx}", (0.94, 0.08, 0.58), (sx * 0.54, -3.32, 2.40), shared["optics"], rot=(math.radians(-16), 0, 0), bevel=0.0)
        # Side door windows + armored frame + wing mirrors
        add_box(hull_parts, f"side_win_{sx}", (0.08, 0.82, 0.50), (sx * 1.19, -2.52, 2.42), shared["optics"], bevel=0.0)
        add_box(hull_parts, f"mirror_arm_{sx}", (0.28, 0.05, 0.05), (sx * 1.32, -3.14, 2.46), shared["gunmetal"], bevel=0.0)
        add_box(hull_parts, f"mirror_{sx}", (0.08, 0.12, 0.34), (sx * 1.44, -3.16, 2.42), shared["gunmetal"], bevel=0.0)
        # Mudguards over front & twin rear axles
        add_box(hull_parts, f"fend_f_{sx}", (0.58, 1.38, 0.08), (sx * 1.04, -2.28, 1.20), shared["gunmetal"], bevel=0.01)
        add_box(hull_parts, f"fend_r_{sx}", (0.58, 2.86, 0.08), (sx * 1.04, 1.76, 1.20), shared["gunmetal"], bevel=0.01)
        # Ladder entry steps
        add_box(hull_parts, f"step_{sx}", (0.22, 0.44, 0.06), (sx * 1.22, -1.62, 0.72), shared["steel"], bevel=0.0)
        # Underbody cylindrical fuel tanks
        add_cyl(hull_parts, f"tank_{sx}", 0.28, 0.28, 1.24, (sx * 0.86, -0.35, 0.86), shared["gunmetal"], segs=10, rot=(math.pi / 2, 0, 0), bevel=0.015)

    # Cab roof hatch & snorkel & vertical exhaust stack behind cab
    add_cyl(hull_parts, "cab_hatch", 0.34, 0.34, 0.09, (0.42, -2.06, 2.91), armor, segs=10, bevel=0.01)
    # Hollow tubular cab roof rack rails + grab handles + windshield wipers
    for ry in (-2.30, -1.42):
        add_cyl_between(hull_parts, f"rack_x_{ry:.2f}", (-0.98, ry, 2.93), (0.98, ry, 2.93), 0.026, shared["gunmetal"], segs=6)
    for rx in (-0.98, 0.98):
        add_cyl_between(hull_parts, f"rack_y_{rx:.2f}", (rx, -2.30, 2.93), (rx, -1.42, 2.93), 0.026, shared["gunmetal"], segs=6)
    for sx in (-1, 1):
        add_cyl_between(hull_parts, f"grab_{sx}", (sx * 1.24, -1.78, 1.56), (sx * 1.24, -1.78, 2.28), 0.022, shared["gunmetal"], segs=6)
        add_cyl_between(hull_parts, f"wiper_{sx}", (sx * 0.52, -3.40, 2.14), (sx * 0.34, -3.28, 2.52), 0.015, shared["gunmetal"], segs=5)
        add_box(hull_parts, f"mudf_lor_{sx}", (0.56, 0.06, 0.42), (sx * 1.04, 3.24, 0.72), shared["rubber"], bevel=0.0)
        # Side door seam trim + handle
        add_box(hull_parts, f"door_hdl_{sx}", (0.05, 0.16, 0.05), (sx * 1.24, -2.14, 1.88), shared["gunmetal"], bevel=0.0)
    add_cyl(hull_parts, "snorkel", 0.085, 0.085, 1.82, (-1.18, -1.16, 2.15), shared["gunmetal"], segs=8, bevel=0.0)
    add_cyl(hull_parts, "exhaust", 0.065, 0.065, 1.65, (1.16, -1.12, 2.08), shared["steel"], segs=8, bevel=0.0)
    add_cyl(hull_parts, "spare_tire_mount", 0.50, 0.50, 0.38, (-0.18, -0.82, 1.72), shared["rubber"], segs=16, rot=(0, math.pi / 2, 0), bevel=0.0)
    add_cyl(hull_parts, "spare_rim", 0.28, 0.28, 0.40, (-0.18, -0.82, 1.72), armor, segs=12, rot=(0, math.pi / 2, 0), bevel=0.0)
    add_cyl(hull_parts, "air_tank_1", 0.16, 0.16, 0.76, (0.0, 0.32, 0.72), shared["gunmetal"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)
    add_cyl(hull_parts, "air_tank_2", 0.14, 0.14, 0.68, (0.0, -0.92, 0.72), shared["gunmetal"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)
    add_box(hull_parts, "rear_hitch", (0.34, 0.24, 0.22), (0.0, 3.66, 0.88), shared["steel"], bevel=0.015)

    # Wooden plank flatbed with steel side rails, front headboard & hinged stakes!
    bed_top_z = 1.24
    add_box(hull_parts, "bed_frame", (2.52, 4.78, 0.14), (0, 1.20, 1.12), shared["gunmetal"], bevel=0.016)
    add_box(hull_parts, "bed_planks", (2.40, 4.66, 0.08), (0, 1.20, 1.20), shared["wood"], bevel=0.010, uv_scale=0.6)
    add_box(hull_parts, "headboard", (2.48, 0.10, 0.96), (0, -1.14, 1.72), armor, bevel=0.0)
    add_box(hull_parts, "tailgate", (2.48, 0.10, 0.56), (0, 3.55, 1.52), armor, bevel=0.0)
    for sx in (-1, 1):
        add_box(hull_parts, f"side_wall_{sx}", (0.09, 4.68, 0.52), (sx * 1.22, 1.20, 1.50), armor, bevel=0.0)
        for st in range(4):
            add_box(hull_parts, f"stake_{sx}_{st}", (0.07, 0.07, 0.88), (sx * 1.22, -0.60 + st * 1.20, 1.82), shared["gunmetal"], bevel=0.0)

    hull = join_parts_into_node(hull_parts, "Hull", pivot_world=(0, 0, 0))

    # 6 chunky military off-road tires (1 atlas prim each; origin at axle center z = 0.56, radius = 0.56 -> bottom at z = 0!)
    wheel_ys = (-2.28, 1.05, 2.48)
    for side_label, sx in (("L", 1.0), ("R", -1.0)):
        for i, wy in enumerate(wheel_ys):
            w_obj = build_wheel_tire(
                f"Wheel_{side_label}{i}",
                sx * 1.06, wy, 0.56, 0.56, 0.44,
                armor, shared["rubber"], shared["steel"], segs=18,
                wheel_atlas_mat=wheel_atlas,
            )
            w_obj.parent = hull
            w_obj.location = Vector((sx * 1.06, wy, 0.56))

    # 4 separate Cargo nodes seated cleanly on flatbed top (bed_top_z = 1.24), 1 Mat_MatteTrim prim each!
    cargo_strap = BatchedMat(shared["matte_mat"], (0.048, 0.052, 0.056, 1.0))

    # Cargo_0: front-left wooden ammo crates
    c0_parts = []
    add_box(c0_parts, "c0_a", (0.94, 1.38, 0.54), (0.56, 0.14, bed_top_z + 0.27), shared["wood"], bevel=0.016)
    add_box(c0_parts, "c0_b", (0.86, 1.12, 0.44), (0.56, 0.16, bed_top_z + 0.76), shared["crate_olive"], bevel=0.0)
    add_box(c0_parts, "c0_s1", (0.98, 0.07, 0.56), (0.56, -0.22, bed_top_z + 0.27), cargo_strap, bevel=0.0)
    add_box(c0_parts, "c0_s2", (0.98, 0.07, 0.56), (0.56, 0.48, bed_top_z + 0.27), cargo_strap, bevel=0.0)
    join_parts_into_node(c0_parts, "Cargo_0", pivot_world=(0.56, 0.14, bed_top_z), parent=hull)

    # Cargo_1: front-right banded supply pallet + twin olive oil drums
    c1_parts = []
    add_box(c1_parts, "c1_pal", (0.96, 1.36, 0.12), (-0.56, 0.14, bed_top_z + 0.06), shared["wood"], bevel=0.01)
    for dy in (-0.28, 0.44):
        add_cyl(c1_parts, f"c1_drm_{dy:.2f}", 0.29, 0.29, 0.86, (-0.56, dy, bed_top_z + 0.55), shared["jerrycan"], segs=12, bevel=0.018)
    join_parts_into_node(c1_parts, "Cargo_1", pivot_world=(-0.56, 0.14, bed_top_z), parent=hull)

    # Cargo_2: rear-left canvas-tarped cargo stack
    c2_parts = []
    add_box(c2_parts, "c2_base", (0.96, 1.62, 0.78), (0.56, 2.22, bed_top_z + 0.39), shared["canvas"], bevel=0.06)
    add_box(c2_parts, "c2_top", (0.84, 1.38, 0.32), (0.56, 2.22, bed_top_z + 0.90), shared["canvas"], bevel=0.05)
    for sy in (1.72, 2.72):
        add_box(c2_parts, f"c2_str_{sy:.2f}", (1.00, 0.06, 0.82), (0.56, sy, bed_top_z + 0.39), cargo_strap, bevel=0.0)
    join_parts_into_node(c2_parts, "Cargo_2", pivot_world=(0.56, 2.22, bed_top_z), parent=hull)

    # Cargo_3: rear-right stacked wooden crates + jerry cans
    c3_parts = []
    add_box(c3_parts, "c3_a", (0.92, 0.98, 0.62), (-0.56, 2.48, bed_top_z + 0.31), shared["wood"], bevel=0.018)
    add_jerrycan(c3_parts, "c3_j1", (-0.42, 1.66, bed_top_z + 0.22), shared["jerrycan"])
    add_jerrycan(c3_parts, "c3_j2", (-0.70, 1.66, bed_top_z + 0.22), shared["crate_olive"])
    add_box(c3_parts, "c3_b", (0.76, 0.76, 0.38), (-0.56, 2.50, bed_top_z + 0.81), shared["crate_olive"], bevel=0.0)
    join_parts_into_node(c3_parts, "Cargo_3", pivot_world=(-0.56, 2.22, bed_top_z), parent=hull)

    out_path = os.path.join(MODELS_DIR, "lorry.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_digger(tex: dict):
    """Armored Military Trench Excavator (~6.2m length, ~2.6m width, Hull/Turret/Boom/Stick/Bucket)."""
    reset_scene()
    shared = make_batched_mats(tex)
    armor = make_pbr_material("Mat_Digger_Armor", tex["digger_armor"], normal_strength=0.95)
    arm_atlas = make_pbr_material("Mat_Digger_ArmAtlas", tex["digger_arm_atlas"], normal_strength=0.88, use_vc=True)
    arm_armor = BatchedMat(arm_atlas, (1.0, 1.0, 1.0, 1.0), (0.0, 0.0, 0.50, 1.0))
    arm_gun = BatchedMat(arm_atlas, (0.052, 0.057, 0.064, 1.0), (0.50, 0.50, 1.0, 1.0))
    arm_steel = BatchedMat(arm_atlas, (0.24, 0.25, 0.27, 1.0), (0.50, 0.50, 1.0, 1.0))
    arm_rub = BatchedMat(arm_atlas, (1.0, 1.0, 1.0, 1.0), (0.50, 0.0, 1.0, 0.50))
    hull_parts = []

    # Heavy tracked undercarriage X-frame + dual track frames
    add_box(hull_parts, "carbody", (1.68, 1.80, 0.42), (0, 0.20, 0.56), shared["gunmetal"], bevel=0.025)
    add_cyl(hull_parts, "slew_ring", 0.64, 0.64, 0.24, (0, 0.20, 0.86), shared["steel"], segs=16, bevel=0.01)
    for sx in (-1, 1):
        add_box(hull_parts, f"tk_frame_{sx}", (0.46, 3.62, 0.50), (sx * 1.04, 0.20, 0.42), shared["gunmetal"], bevel=0.022)
        build_track_belt(hull_parts, f"track_{sx}", sx * 1.04, 0.52, -1.56, 1.96, 0.72, 0.05, 0.28, 0.28, shared["tracks"], shared["steel"])
        # Track bottom rollers
        for i in range(5):
            add_cyl(hull_parts, f"rol_{sx}_{i}", 0.14, 0.14, 0.46, (sx * 1.04, -1.04 + i * 0.62, 0.22), shared["gunmetal"], segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)

    # Front hydraulic dozer / trench backfilling blade!
    add_box(hull_parts, "blade_face", (2.58, 0.14, 0.58), (0, -2.18, 0.44), armor, rot=(math.radians(16), 0, 0), bevel=0.018)
    add_box(hull_parts, "blade_edge", (2.60, 0.10, 0.10), (0, -2.26, 0.16), shared["steel"], bevel=0.0)
    for sx in (-1, 1):
        add_box(hull_parts, f"blade_arm_{sx}", (0.14, 0.86, 0.14), (sx * 0.64, -1.72, 0.46), shared["gunmetal"], bevel=0.01)
        add_cyl_between(hull_parts, f"blade_ram_{sx}", (sx * 0.54, -1.32, 0.64), (sx * 0.54, -2.14, 0.52), 0.065, shared["steel"], segs=8)

    hull = join_parts_into_node(hull_parts, "Hull", pivot_world=(0, 0, 0))

    # Rotating upper house (Turret node)
    turret_pivot = (0.0, 0.20, 0.96)
    turret_parts = []
    # Main engine deck + rear counterweight with muted amber hazard trim
    add_box(turret_parts, "house_main", (2.34, 2.52, 0.98), (0, 0.72, 1.46), armor, bevel=0.036)
    add_box(turret_parts, "counterweight", (2.42, 0.68, 0.96), (0, 2.02, 1.45), armor, bevel=0.06)
    add_box(turret_parts, "hazard_trim", (2.45, 0.10, 0.24), (0, 2.34, 1.24), shared["hazard"], bevel=0.0)
    add_box(turret_parts, "eng_louver_r", (0.08, 1.28, 0.56), (-1.17, 0.92, 1.50), shared["polymer_blk"], bevel=0.0)
    for li in range(3):
        add_box(turret_parts, f"eng_slat_r_{li}", (0.05, 1.22, 0.05), (-1.21, 0.92, 1.32 + li * 0.17), shared["gunmetal"], bevel=0.0)
    add_box(turret_parts, "eng_louver_t", (1.28, 0.92, 0.06), (-0.36, 1.18, 1.97), shared["polymer_blk"], bevel=0.0)
    for li in range(3):
        add_box(turret_parts, f"eng_slat_t_{li}", (1.22, 0.06, 0.04), (-0.36, 0.88 + li * 0.30, 2.00), shared["gunmetal"], bevel=0.0)
    add_cyl(turret_parts, "exhaust", 0.065, 0.065, 0.78, (-0.82, 1.42, 2.28), shared["gunmetal"], segs=8, bevel=0.0)
    add_cyl(turret_parts, "beacon", 0.085, 0.068, 0.18, (0.72, 0.94, 3.06), shared["amber"], segs=10, bevel=0.0)

    # Armored enclosed operator cab (offset left +X) with armored windows & FOPS cage bars
    add_box(turret_parts, "cab_body", (1.02, 1.72, 1.94), (0.68, 0.20, 1.96), armor, bevel=0.034)
    add_box(turret_parts, "cab_win_f", (0.82, 0.08, 1.06), (0.68, -0.66, 2.18), shared["optics"], bevel=0.0)
    add_box(turret_parts, "cab_win_l", (0.08, 1.12, 0.88), (1.19, 0.08, 2.24), shared["optics"], bevel=0.0)
    # Protective FOPS windshield guard cage + roof handrail + mirror + rear grab bar
    for i in range(4):
        add_box(turret_parts, f"fops_bar_{i}", (0.88, 0.035, 0.035), (0.68, -0.72, 1.78 + i * 0.26), shared["gunmetal"], bevel=0.0)
    for sx in (0.28, 1.08):
        add_box(turret_parts, f"fops_v_{sx:.2f}", (0.04, 0.04, 1.12), (sx, -0.72, 2.18), shared["gunmetal"], bevel=0.0)
    add_cyl_between(turret_parts, "cab_rail_1", (1.22, -0.58, 2.86), (1.22, 0.90, 2.86), 0.025, shared["gunmetal"], segs=6)
    add_cyl_between(turret_parts, "deck_rail", (-1.12, 0.22, 2.28), (-1.12, 1.56, 2.28), 0.025, shared["gunmetal"], segs=6)
    add_box(turret_parts, "cab_mirror", (0.08, 0.12, 0.26), (1.30, -0.60, 2.40), shared["gunmetal"], bevel=0.0)
    # Roof work headlights & boom bracket mount
    for sx in (0.36, 0.96):
        add_box(turret_parts, f"work_hl_{sx:.2f}", (0.14, 0.10, 0.12), (sx, -0.66, 2.86), shared["headlight"], bevel=0.0)
    add_box(turret_parts, "boom_mount_l", (0.12, 0.62, 0.62), (0.10, -0.26, 1.66), shared["gunmetal"], bevel=0.0)
    add_box(turret_parts, "boom_mount_r", (0.12, 0.62, 0.62), (-0.42, -0.26, 1.66), shared["gunmetal"], bevel=0.0)

    turret = join_parts_into_node(turret_parts, "Turret", pivot_world=turret_pivot, parent=hull)

    # Boom node (pivoted at cab joint (-0.16, -0.28, 1.66)) — single atlas prim!
    boom_pivot = (-0.16, -0.28, 1.66)
    elbow = Vector((-0.16, -2.18, 3.04))
    boom_parts = []
    # Iconic arched dogleg excavator boom!
    mid_pt = Vector((-0.16, -1.04, 2.86))
    for p0, p1, w, h, tag in (
        (Vector(boom_pivot), mid_pt, 0.34, 0.44, "lo"),
        (mid_pt, elbow, 0.30, 0.36, "hi"),
    ):
        dv = p1 - p0
        length = dv.length
        center = (p0 + p1) * 0.5
        pitch = math.atan2(dv.z, -dv.y)
        add_box(boom_parts, f"boom_{tag}", (w, length + 0.18, h), tuple(center), arm_armor, rot=(-pitch, 0, 0), bevel=0.022)
    # Twin hydraulic lift cylinders + shiny chrome piston rods connected EXACTLY pin-to-pin!
    for sx in (-0.26, 0.26):
        p_base = (boom_pivot[0] + sx, -0.52, 1.38)
        p_mid  = (boom_pivot[0] + sx, -0.82, 2.08)
        p_top  = (boom_pivot[0] + sx, -1.04, 2.58)
        add_cyl_between(boom_parts, f"lift_cyl_{sx:.2f}", p_base, p_mid, 0.078, arm_gun, segs=10)
        add_cyl_between(boom_parts, f"lift_rod_{sx:.2f}", p_mid, p_top, 0.044, arm_steel, segs=10)
        # Side hydraulic hardline along boom spine
        add_tube_along_points(boom_parts, f"hose_{sx:.2f}", [
            (boom_pivot[0] + sx * 0.72, -0.34, 1.72),
            (boom_pivot[0] + sx * 0.72, -1.04, 3.04),
            (boom_pivot[0] + sx * 0.72, -2.06, 3.20),
        ], 0.022, arm_rub, sides=6)
    # Top cylinder driving Stick (connected EXACTLY from boom crown lug to stick elbow horn!)
    add_cyl_between(boom_parts, "stk_cyl", (-0.16, -1.10, 3.04), (-0.16, -1.80, 3.32), 0.074, arm_gun, segs=10)
    add_cyl_between(boom_parts, "stk_rod", (-0.16, -1.80, 3.32), (-0.16, -2.26, 3.36), 0.042, arm_steel, segs=10)
    # Gusset collar at dogleg knee
    add_box(boom_parts, "boom_knee_gusset", (0.38, 0.42, 0.34), tuple(mid_pt), arm_armor, bevel=0.018)
    # Pivot pin cylinder at base & elbow
    add_cyl(boom_parts, "pin_base", 0.095, 0.095, 0.66, boom_pivot, arm_steel, segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)
    add_cyl(boom_parts, "pin_elbow", 0.088, 0.088, 0.46, tuple(elbow), arm_steel, segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)
    boom = join_parts_into_node(boom_parts, "Boom", pivot_world=boom_pivot, parent=turret)

    # Stick node (child of Boom, pivoted at elbow) — single atlas prim!
    wrist = Vector((-0.16, -2.62, 1.32))
    stick_parts = []
    dv = wrist - elbow
    pitch = math.atan2(dv.z, -dv.y)
    center = (elbow + wrist) * 0.5
    add_box(stick_parts, "stick_arm", (0.24, dv.length + 0.16, 0.30), tuple(center), arm_armor, rot=(-pitch, 0, 0), bevel=0.018)
    # Stick horn lug for top cylinder + bucket curl cylinder connected EXACTLY pin-to-pin!
    add_box(stick_parts, "stick_horn", (0.22, 0.24, 0.36), (-0.16, -2.24, 3.22), arm_gun, bevel=0.015)
    add_cyl_between(stick_parts, "bkt_cyl", (-0.16, -2.42, 2.94), (-0.16, -2.66, 2.18), 0.068, arm_gun, segs=10)
    add_cyl_between(stick_parts, "bkt_rod", (-0.16, -2.66, 2.18), (-0.16, -2.78, 1.56), 0.038, arm_steel, segs=10)
    add_cyl_between(stick_parts, "bkt_link_a", (-0.16, -2.78, 1.56), (-0.16, -2.56, 1.38), 0.036, arm_gun, segs=6)
    add_cyl(stick_parts, "pin_wrist", 0.080, 0.080, 0.38, tuple(wrist), arm_steel, segs=10, rot=(0, math.pi / 2, 0), bevel=0.0)
    stick = join_parts_into_node(stick_parts, "Stick", pivot_world=tuple(elbow), parent=boom)

    # Bucket node (child of Stick, pivoted at wrist, curved shell + 5 hardened steel teeth!)
    bucket_parts = []
    bx, by, bz = wrist.x, wrist.y, wrist.z
    # Curved C-shell profile extruded across bucket width (0.94m)
    bkt_profile = [
        (by + 0.18, bz + 0.02),
        (by + 0.34, bz - 0.34),
        (by + 0.16, bz - 0.68),
        (by - 0.34, bz - 0.72),
        (by - 0.60, bz - 0.54),
        (by - 0.44, bz - 0.44),
        (by - 0.24, bz - 0.56),
        (by + 0.08, bz - 0.54),
        (by + 0.18, bz - 0.26),
        (by + 0.06, bz + 0.02),
    ]
    add_profile_extrude_x(bucket_parts, "bkt_shell", bkt_profile, bx - 0.47, bx + 0.47, shared["gunmetal"], bevel=0.0)
    for sx in (-1, 1):
        add_box(bucket_parts, f"bkt_side_{sx}", (0.06, 0.76, 0.62), (bx + sx * 0.47, by - 0.14, bz - 0.34), shared["gunmetal"], bevel=0.01)
    # 5 sharp digging teeth!
    for i in range(5):
        tx = bx - 0.38 + i * 0.19
        add_cyl(bucket_parts, f"tooth_{i}", 0.045, 0.012, 0.22, (tx, by - 0.66, bz - 0.50), shared["steel"], segs=4, rot=(math.radians(68), 0, 0), bevel=0.0)
    join_parts_into_node(bucket_parts, "Bucket", pivot_world=tuple(wrist), parent=stick)

    out_path = os.path.join(MODELS_DIR, "digger.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


# ---------------------------------------------------------------------------
# 4. 3 Clean Beveled Tactical Prop GLBs (< 1,200 tris each!)
# ---------------------------------------------------------------------------

def build_sandbag_wall(tex: dict):
    """~2.4m wide curved stacked burlap sandbags + timber retaining stakes."""
    reset_scene()
    shared = make_shared_mats(tex)
    parts = []
    rng = random.Random(42)

    # 4 staggered curved running-bond courses of pinched pillow burlap bags
    num_rows = 4
    radius = 3.2
    for row in range(num_rows):
        n_bags = 5 if row % 2 == 0 else 4
        span = 0.66 if row % 2 == 0 else 0.54
        bz = 0.105 + row * 0.19
        for i in range(n_bags):
            t = (i / max(1, n_bags - 1)) - 0.5
            ang = t * span
            bx = math.sin(ang) * radius
            by = (math.cos(ang) - 1.0) * radius + rng.uniform(-0.02, 0.02)
            # Low-poly pinched burlap sack using scaled beveled box
            bm = _new_part_bm()
            mat_t = (
                Matrix.Translation(Vector((bx, by, bz)))
                @ Euler((rng.uniform(-0.04, 0.04), rng.uniform(-0.05, 0.05), -ang + rng.uniform(-0.06, 0.06)), 'XYZ').to_matrix().to_4x4()
                @ Matrix.Diagonal((0.49, 0.34, 0.21, 1.0))
            )
            bmesh.ops.create_cube(bm, size=1.0, matrix=mat_t)
            # Slight pillow pinch at ends via bevel
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.065, segments=1, affect='EDGES', clamp_overlap=True)
            _assign_box_uvs(bm, uv_scale=1.6)
            bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method='BEAUTY', ngon_method='EAR_CLIP')
            for f in bm.faces:
                f.smooth = True
            mesh = bpy.data.meshes.new(f"sb_{row}_{i}")
            bm.to_mesh(mesh)
            bm.free()
            mesh.use_auto_smooth = True
            mesh.auto_smooth_angle = math.radians(52)
            mesh.materials.append(shared["burlap"])
            obj = bpy.data.objects.new(f"sb_{row}_{i}", mesh)
            bpy.context.collection.objects.link(obj)
            parts.append(obj)

    # 4 vertical timber retaining stakes on rear/front ends
    for sx in (-1.0, 1.0):
        for sy_off in (-0.19, 0.19):
            add_cyl(parts, f"stake_{sx}_{sy_off}", 0.042, 0.036, 0.96, (sx * 1.18, -0.22 + sy_off, 0.48), shared["wood"], segs=6, bevel=0.0)

    node = join_parts_into_node(parts, "SandbagWall", pivot_world=(0, 0, 0))
    # Clamp exact bottom to z = 0
    min_z = min(v.co.z for v in node.data.vertices)
    for v in node.data.vertices:
        v.co.z -= min_z
    node.data.update()

    out_path = os.path.join(MODELS_DIR, "sandbag_wall.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_barbed_wire_coil(tex: dict):
    """~2.6m wide overlapping helical concertina razor wire coils strapped to timber X-frames."""
    reset_scene()
    shared = make_shared_mats(tex)
    parts = []

    # 2 timber X-frame crossed stakes + horizontal brace bar
    for sx in (-1.05, 1.05):
        add_box(parts, f"xframe_a_{sx}", (0.075, 0.075, 1.24), (sx, 0.0, 0.50), shared["wood"], rot=(math.radians(34), 0, 0), bevel=0.0)
        add_box(parts, f"xframe_b_{sx}", (0.075, 0.075, 1.24), (sx, 0.0, 0.50), shared["wood"], rot=(math.radians(-34), 0, 0), bevel=0.0)
    add_box(parts, "xbrace_mid", (2.35, 0.06, 0.06), (0.0, 0.0, 0.52), shared["wood"], bevel=0.0)

    # 2 overlapping helical concertina coils (4-sided diamond steel ribbon -> low tris, razor sharp!)
    for coil_idx, (r_y, r_z, z_c, turns, phase) in enumerate((
        (0.38, 0.42, 0.45, 8, 0.0),
        (0.31, 0.34, 0.42, 7, 1.2),
    )):
        pts = []
        steps = turns * 10
        for i in range(steps + 1):
            t = i / steps
            x = -1.16 + t * 2.32
            ang = t * turns * 2.0 * math.pi + phase
            pts.append((x, math.cos(ang) * r_y, max(0.03, z_c + math.sin(ang) * r_z)))
        add_tube_along_points(parts, f"coil_{coil_idx}", pts, 0.015, shared["steel"], sides=3, closed=False)

    node = join_parts_into_node(parts, "BarbedWireCoil", pivot_world=(0, 0, 0))
    min_z = min(v.co.z for v in node.data.vertices)
    for v in node.data.vertices:
        v.co.z -= min_z
    node.data.update()

    out_path = os.path.join(MODELS_DIR, "barbed_wire_coil.glb")
    export_glb(out_path)
    print(f"[GLB] Exported {out_path}")


def build_soldier_rifle_kit(tex: dict | None = None, shared: dict | None = None, include_scope: bool = False, export_path: str | None = None):
    """~0.88m modern tactical assault rifle (HK416/M4 silhouette), muzzle facing -Y (glTF +Z)."""
    if export_path is None:
        reset_scene()
        rifle_mat = make_pbr_material("Mat_Rifle_Unified", tex["rifle_neutral"], normal_strength=0.65, use_vc=True)
        gm = BatchedMat(rifle_mat, (0.080, 0.086, 0.095, 1.0))
        pol = BatchedMat(rifle_mat, (0.024, 0.026, 0.030, 1.0))
        st = BatchedMat(rifle_mat, (0.34, 0.35, 0.38, 1.0))
        opt = BatchedMat(rifle_mat, (0.04, 0.14, 0.19, 1.0))
    else:
        if shared is None:
            shared = make_shared_mats(tex)
        gm = shared["gunmetal"]
        pol = shared["polymer_blk"]
        st = shared["steel"]
        opt = shared["optics"]
    parts = []

    # Collapsible multi-position buttstock (+Y rear) & buffer tube
    add_box(parts, "stock_pad", (0.042, 0.025, 0.128), (0, 0.41, 0.12), pol, bevel=0.0)
    add_box(parts, "stock_body", (0.038, 0.13, 0.095), (0, 0.34, 0.135), pol, rot=(math.radians(-6), 0, 0), bevel=0.0)
    add_cyl(parts, "buffer_tube", 0.018, 0.018, 0.16, (0, 0.24, 0.155), gm, segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)

    # Upper & lower receivers + top Picatinny rail
    add_box(parts, "upper_rec", (0.044, 0.20, 0.056), (0, 0.06, 0.165), gm, bevel=0.0)
    add_box(parts, "lower_rec", (0.042, 0.15, 0.044), (0, 0.07, 0.122), gm, bevel=0.0)
    add_box(parts, "top_rail", (0.026, 0.42, 0.012), (0, -0.05, 0.198), gm, bevel=0.0)
    add_box(parts, "charging_hdl", (0.048, 0.032, 0.014), (0, 0.155, 0.192), st, bevel=0.0)
    add_box(parts, "dust_cover", (0.010, 0.085, 0.028), (0.026, 0.05, 0.165), st, bevel=0.0)
    add_box(parts, "buis_rear", (0.028, 0.028, 0.028), (0, 0.145, 0.214), gm, bevel=0.0)
    add_box(parts, "buis_front", (0.022, 0.024, 0.032), (0, -0.265, 0.216), gm, bevel=0.0)
    add_cyl(parts, "barrel_shroud", 0.018, 0.018, 0.05, (0, -0.43, 0.165), st, segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)

    # Pistol grip & trigger guard
    add_box(parts, "grip", (0.032, 0.046, 0.105), (0, 0.13, 0.072), pol, rot=(math.radians(-22), 0, 0), bevel=0.0)
    add_box(parts, "trig_guard", (0.020, 0.065, 0.012), (0, 0.07, 0.088), gm, bevel=0.0)

    # Curved 30-rd polymer magazine (PMAG)
    add_box(parts, "mag_top", (0.030, 0.062, 0.088), (0, 0.00, 0.072), pol, rot=(math.radians(8), 0, 0), bevel=0.0)
    add_box(parts, "mag_bot", (0.030, 0.064, 0.095), (0, -0.018, -0.004), pol, rot=(math.radians(18), 0, 0), bevel=0.0)

    # Ventilated M-LOK handguard + vertical foregrip + side laser box
    add_box(parts, "handguard", (0.046, 0.24, 0.054), (0, -0.16, 0.165), gm, bevel=0.0)
    add_box(parts, "vfg", (0.028, 0.032, 0.085), (0, -0.19, 0.102), pol, bevel=0.0)
    add_box(parts, "peq15", (0.040, 0.085, 0.028), (0.0, -0.22, 0.215), pol, bevel=0.0)

    # Holographic EOTech optic (or long sniper scope for Recon portrait)
    if include_scope:
        add_cyl(parts, "scope_tube", 0.022, 0.024, 0.24, (0, 0.04, 0.236), gm, segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
        add_cyl(parts, "scope_obj", 0.032, 0.024, 0.08, (0, -0.10, 0.236), gm, segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
        add_cyl(parts, "scope_lens", 0.026, 0.026, 0.012, (0, -0.142, 0.236), opt, segs=10, rot=(math.pi / 2, 0, 0), bevel=0.0)
    else:
        add_box(parts, "holo_hood", (0.046, 0.095, 0.048), (0, 0.04, 0.226), pol, bevel=0.0)
        add_box(parts, "holo_glass", (0.034, 0.014, 0.034), (0, -0.002, 0.226), opt, bevel=0.0)

    # Free-floated barrel, gas block & birdcage flash hider (~0.88m total length!)
    add_cyl(parts, "barrel", 0.012, 0.010, 0.24, (0, -0.35, 0.165), gm, segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)
    add_box(parts, "gas_blk", (0.024, 0.032, 0.038), (0, -0.31, 0.172), st, bevel=0.0)
    add_cyl(parts, "flash_hider", 0.015, 0.014, 0.056, (0, -0.46, 0.165), gm, segs=8, rot=(math.pi / 2, 0, 0), bevel=0.0)

    node = join_parts_into_node(parts, "SoldierRifleKit", pivot_world=(0, 0, 0))
    if export_path is None:
        min_z = min(v.co.z for v in node.data.vertices)
        for v in node.data.vertices:
            v.co.z -= min_z
        node.data.update()
        out_path = os.path.join(MODELS_DIR, "soldier_rifle_kit.glb")
        export_glb(out_path)
        print(f"[GLB] Exported {out_path}")
    return node


# ---------------------------------------------------------------------------
# 5. Cycles CPU Studio Renderer (Portraits, Contact Sheets, Mac App Icon)
# ---------------------------------------------------------------------------

def _setup_studio_world(top_color=(0.06, 0.075, 0.068, 1.0), horizon_color=(0.16, 0.18, 0.14, 1.0), strength=1.0):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.view_settings.view_transform = 'AgX' if 'AgX' in [i.identifier for i in scene.view_settings.bl_rna.properties['view_transform'].enum_items] else 'Filmic'
    scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0.25

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = horizon_color
    ramp.color_ramp.elements[1].position = 0.45
    ramp.color_ramp.elements[1].color = top_color
    nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def _add_area_light(name: str, loc: tuple, target: tuple, energy: float, color: tuple, size: float = 3.0):
    ld = bpy.data.lights.new(name=name, type='AREA')
    ld.energy = energy
    ld.color = color
    ld.size = size
    obj = bpy.data.objects.new(name, ld)
    bpy.context.collection.objects.link(obj)
    obj.location = Vector(loc)
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    return obj


def _add_camera(loc: tuple, target: tuple, lens: float = 48.0):
    cd = bpy.data.cameras.new("Cam")
    cd.lens = lens
    cd.clip_start = 0.05
    cd.clip_end = 200.0
    obj = bpy.data.objects.new("Cam", cd)
    bpy.context.collection.objects.link(obj)
    obj.location = Vector(loc)
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.camera = obj
    return obj


def _png_to_webp(png_path: str, webp_path: str, size: int = 256, quality: int = 88, vignette: bool = True):
    img = Image.open(png_path).convert("RGB")
    if img.size != (size, size):
        img = img.resize((size, size), Image.Resampling.LANCZOS)
    if vignette:
        arr = np.asarray(img, dtype=np.float32)
        yy, xx = np.mgrid[0:size, 0:size]
        nx = (xx / (size - 1.0)) * 2.0 - 1.0
        ny = (yy / (size - 1.0)) * 2.0 - 1.0
        r = np.sqrt(nx * nx + ny * ny)
        vig = np.clip(1.0 - (r - 0.52) * 0.62, 0.42, 1.0)
        arr *= vig[:, :, None]
        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB")
    img.save(webp_path, format="WEBP", quality=quality, method=6)


def _scene_bounds():
    bpy.context.view_layer.update()
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for obj in bpy.context.scene.objects:
        if obj.type == 'MESH' and obj.visible_get():
            for corner in obj.bound_box:
                wc = obj.matrix_world @ Vector(corner)
                mn.x, mn.y, mn.z = min(mn.x, wc.x), min(mn.y, wc.y), min(mn.z, wc.z)
                mx.x, mx.y, mx.z = max(mx.x, wc.x), max(mx.y, wc.y), max(mx.z, wc.z)
    return mn, mx


def render_vehicle_studio(glb_path: str, png_path: str, res: int = 512, samples: int = 24, cam_angle_deg: float = 34.0, elev_deg: float = 20.0):
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=glb_path)
    _setup_studio_world(top_color=(0.045, 0.055, 0.058, 1.0), horizon_color=(0.14, 0.145, 0.115, 1.0), strength=1.15)

    # Dark olive-slate curved floor disc catching subtle contact shadow
    bpy.ops.mesh.primitive_circle_add(vertices=48, radius=18.0, fill_type='NGON', location=(0, 0, 0))
    flr = bpy.context.active_object
    fmat = make_pbr_material("StudioFloor", base_color=(0.075, 0.082, 0.072, 1.0), metallic=0.0, roughness=0.88)
    flr.data.materials.append(fmat)

    mn, mx = Vector((1e9, 1e9, 1e9)), Vector((-1e9, -1e9, -1e9))
    for obj in bpy.context.scene.objects:
        if obj.type == 'MESH' and obj != flr:
            for c in obj.bound_box:
                wc = obj.matrix_world @ Vector(c)
                mn.x, mn.y, mn.z = min(mn.x, wc.x), min(mn.y, wc.y), min(mn.z, wc.z)
                mx.x, mx.y, mx.z = max(mx.x, wc.x), max(mx.y, wc.y), max(mx.z, wc.z)
    center = (mn + mx) * 0.5
    size = mx - mn
    span = max(size.x * 1.1, size.y * 0.92, size.z * 1.45, 1.2)
    dist = span * 1.78

    # Note: imported glTF models in Blender face -Y! So hero front 3/4 view is at (-Y, +X, +Z)
    rad = math.radians(cam_angle_deg)
    el = math.radians(elev_deg)
    cam_pos = (
        center.x + math.sin(rad) * math.cos(el) * dist,
        center.y - math.cos(rad) * math.cos(el) * dist,
        center.z + math.sin(el) * dist + size.z * 0.12,
    )
    _add_camera(cam_pos, (center.x, center.y, center.z * 0.92), lens=50.0)

    # Late-afternoon dramatic studio 3-point lighting
    _add_area_light("KeyWarm", (center.x + dist * 0.9, center.y - dist * 0.7, center.z + dist * 0.75), tuple(center), energy=dist * dist * 28.0, color=(1.0, 0.88, 0.70), size=dist * 0.9)
    _add_area_light("RimCool", (center.x - dist * 0.85, center.y + dist * 0.95, center.z + dist * 0.55), tuple(center), energy=dist * dist * 18.0, color=(0.72, 0.84, 1.0), size=dist * 0.7)
    _add_area_light("FillSoft", (center.x - dist * 0.9, center.y - dist * 0.6, center.z + dist * 0.25), tuple(center), energy=dist * dist * 6.0, color=(0.82, 0.88, 0.84), size=dist * 1.3)

    scene = bpy.context.scene
    scene.render.resolution_x = res
    scene.render.resolution_y = res
    scene.cycles.samples = samples
    scene.render.filepath = png_path
    bpy.ops.render.render(write_still=True)


def render_infantry_portrait(role: str, tex: dict, png_path: str, res: int = 256, samples: int = 28):
    """Import soldier_west.glb read-only, pose & outfit per role, render crisp heroic 3/4 bust portrait."""
    reset_scene()
    shared = make_shared_mats(tex)
    bpy.ops.import_scene.gltf(filepath=os.path.join(MODELS_DIR, "soldier_west.glb"))
    arm = bpy.data.objects.get("Armature")
    mesh_obj = bpy.data.objects.get("Mesh_0")
    ico = bpy.data.objects.get("Icosphere")
    if ico:
        bpy.data.objects.remove(ico, do_unlink=True)

    # Use Idle_Armature so shoulders & head face forward naturally (no awkward side twist!)
    if arm and arm.animation_data:
        act = bpy.data.actions.get("Idle_Armature")
        if act:
            arm.animation_data.action = act
            bpy.context.scene.frame_set(1)
    if arm:
        bpy.context.view_layer.update()
        pb = arm.pose.bones
        if "mixamorig:Head" in pb:
            pb["mixamorig:Head"].rotation_mode = 'XYZ'
            pb["mixamorig:Head"].rotation_euler = (math.radians(-3), math.radians(-8), math.radians(6))
        if "mixamorig:Spine2" in pb:
            pb["mixamorig:Spine2"].rotation_mode = 'XYZ'
            pb["mixamorig:Spine2"].rotation_euler = (0, 0, math.radians(-4))
        bpy.context.view_layer.update()

    # Role-distinct lighting & subtle uniform tint (soldier_west.glb untouched on disk!)
    role_tints = {
        "rifle":    ((0.94, 1.00, 0.88), (1.00, 0.84, 0.62), (0.64, 0.80, 0.98)),
        "mg":       ((0.90, 0.88, 0.78), (1.00, 0.76, 0.50), (0.72, 0.80, 0.96)),
        "at":       ((1.00, 0.94, 0.80), (1.00, 0.74, 0.44), (0.64, 0.78, 0.96)),
        "recon":    ((0.80, 0.88, 0.86), (0.82, 0.90, 1.00), (0.50, 0.74, 1.00)),
        "engineer": ((1.02, 0.94, 0.76), (1.00, 0.82, 0.46), (0.72, 0.82, 0.94)),
        "medic":    ((0.98, 1.02, 0.98), (0.98, 0.96, 0.92), (0.68, 0.86, 1.00)),
    }
    tint, key_col, rim_col = role_tints[role]
    if mesh_obj and mesh_obj.data.materials:
        m = mesh_obj.data.materials[0]
        if m and m.use_nodes:
            bsdf = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf and bsdf.inputs["Base Color"].is_linked:
                src = bsdf.inputs["Base Color"].links[0].from_socket
                mix = m.node_tree.nodes.new("ShaderNodeMix")
                mix.data_type = 'RGBA'
                mix.blend_type = 'MULTIPLY'
                mix.inputs["Factor"].default_value = 0.58
                mix.inputs["B"].default_value = (*tint, 1.0)
                m.node_tree.links.new(src, mix.inputs["A"])
                m.node_tree.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])

    head_pos = Vector((0.0, 0.0, 1.56))
    if arm and "mixamorig:Head" in arm.pose.bones:
        head_pos = arm.matrix_world @ arm.pose.bones["mixamorig:Head"].head
        head_pos.z += 0.06

    props = []
    white_mat = make_pbr_material("Mat_MedicWhite", base_color=(0.76, 0.77, 0.74, 1.0), metallic=0.0, roughness=0.78)
    red_mat = make_pbr_material("Mat_MedicRed", base_color=(0.56, 0.05, 0.04, 1.0), metallic=0.0, roughness=0.62)
    brass_mat = make_pbr_material("Mat_Brass", base_color=(0.74, 0.54, 0.18, 1.0), metallic=0.88, roughness=0.34)
    olive_mat = make_pbr_material("Mat_OliveProp", base_color=(0.065, 0.088, 0.048, 1.0), metallic=0.10, roughness=0.76)

    if role in ("rifle", "recon"):
        r_node = build_soldier_rifle_kit(tex=tex, shared=shared, include_scope=(role == "recon"), export_path="INLINE")
        # Hold rifle cleanly LOW across chest (well below chin/face!)
        r_node.location = (head_pos.x + 0.02, head_pos.y - 0.24, head_pos.z - 0.44)
        r_node.rotation_euler = (math.radians(14), math.radians(-16), math.radians(-68))
        r_node.scale = (0.78, 0.78, 0.78)
        if role == "recon":
            add_cyl(props, "recon_scarf", 0.12, 0.135, 0.085, (head_pos.x, head_pos.y, head_pos.z - 0.15), olive_mat, segs=12, bevel=0.0)
    elif role == "mg":
        # Crisp draped brass ammo belt lower across torso + dark gunmetal barrel edge
        for i in range(10):
            t = i / 9.0
            bx = head_pos.x - 0.14 + t * 0.28
            bz = head_pos.z - 0.22 - t * 0.20
            add_cyl(props, f"brass_{i}", 0.011, 0.009, 0.068, (bx, head_pos.y - 0.155, bz), brass_mat, segs=6, rot=(math.radians(10), math.radians(52), 0), bevel=0.0)
        add_cyl(props, "mg_bar", 0.018, 0.016, 0.65, (head_pos.x - 0.04, head_pos.y - 0.26, head_pos.z - 0.36), shared["gunmetal"], segs=8, rot=(math.radians(80), math.radians(10), math.radians(-58)), bevel=0.0)
    elif role == "at":
        # Launcher tube slung diagonally BEHIND right shoulder (silhouetted beside helmet, never over face!)
        add_cyl(props, "at_tube", 0.042, 0.042, 0.88, (head_pos.x - 0.20, head_pos.y + 0.12, head_pos.z + 0.04), olive_mat, segs=12, rot=(math.radians(26), math.radians(-16), 0), bevel=0.0)
        add_cyl(props, "at_flange", 0.056, 0.048, 0.08, (head_pos.x - 0.31, head_pos.y - 0.06, head_pos.z + 0.42), shared["gunmetal"], segs=12, rot=(math.radians(26), math.radians(-16), 0), bevel=0.0)
        add_cyl(props, "at_band", 0.045, 0.045, 0.06, (head_pos.x - 0.27, head_pos.y + 0.01, head_pos.z + 0.28), shared["hazard"], segs=10, rot=(math.radians(26), math.radians(-16), 0), bevel=0.0)
    elif role == "engineer":
        # Tactical field pack peeking behind shoulder + wrench tucked on chest strap + compact headlamp band
        add_box(props, "eng_pack", (0.34, 0.16, 0.38), (head_pos.x + 0.02, head_pos.y + 0.19, head_pos.z - 0.22), olive_mat, bevel=0.02)
        add_cyl(props, "eng_antenna", 0.008, 0.005, 0.45, (head_pos.x - 0.16, head_pos.y + 0.20, head_pos.z + 0.14), shared["gunmetal"], segs=6, bevel=0.0)
        add_box(props, "eng_lamp", (0.048, 0.026, 0.026), (head_pos.x, head_pos.y - 0.132, head_pos.z + 0.072), shared["amber"], bevel=0.0)
        add_box(props, "eng_wrench", (0.030, 0.018, 0.30), (head_pos.x + 0.12, head_pos.y - 0.165, head_pos.z - 0.32), shared["steel"], rot=(0, math.radians(24), 0), bevel=0.0)
    elif role == "medic":
        # Clean subtle flush white chest red-cross trauma pouch & shoulder band (NO forehead billboard!)
        add_box(props, "med_bag", (0.14, 0.065, 0.115), (head_pos.x + 0.02, head_pos.y - 0.165, head_pos.z - 0.30), white_mat, bevel=0.01)
        add_box(props, "med_bag_cv", (0.018, 0.016, 0.066), (head_pos.x + 0.02, head_pos.y - 0.196, head_pos.z - 0.30), red_mat, bevel=0.0)
        add_box(props, "med_bag_ch", (0.066, 0.016, 0.018), (head_pos.x + 0.02, head_pos.y - 0.196, head_pos.z - 0.30), red_mat, bevel=0.0)
        # Subtle white/red helmet side tab on right side
        add_box(props, "med_side_w", (0.016, 0.065, 0.065), (head_pos.x + 0.125, head_pos.y - 0.01, head_pos.z + 0.06), white_mat, bevel=0.0)
        add_box(props, "med_side_v", (0.018, 0.016, 0.044), (head_pos.x + 0.128, head_pos.y - 0.01, head_pos.z + 0.06), red_mat, bevel=0.0)
        add_box(props, "med_side_h", (0.018, 0.044, 0.016), (head_pos.x + 0.128, head_pos.y - 0.01, head_pos.z + 0.06), red_mat, bevel=0.0)

    _setup_studio_world(top_color=(0.040, 0.050, 0.054, 1.0), horizon_color=(0.14, 0.145, 0.105, 1.0), strength=1.2)
    target = (head_pos.x, head_pos.y, head_pos.z - 0.14)
    cam_pos = (head_pos.x + 0.42, head_pos.y - 1.24, head_pos.z - 0.02)
    _add_camera(cam_pos, target, lens=56.0)
    _add_area_light("Key", (head_pos.x + 1.15, head_pos.y - 1.25, head_pos.z + 0.65), target, energy=56.0, color=key_col, size=1.15)
    _add_area_light("Rim", (head_pos.x - 1.05, head_pos.y + 0.85, head_pos.z + 0.50), target, energy=48.0, color=rim_col, size=0.8)
    _add_area_light("Fill", (head_pos.x - 0.90, head_pos.y - 0.95, head_pos.z - 0.10), target, energy=16.0, color=(0.78, 0.84, 0.82), size=1.35)

    scene = bpy.context.scene
    scene.render.resolution_x = res
    scene.render.resolution_y = res
    scene.cycles.samples = samples
    scene.render.filepath = png_path
    bpy.ops.render.render(write_still=True)


def render_app_icon(out_path: str, res: int = 1024, samples: int = 44):
    """Heroic macOS app icon: close 3/4 Leopard 2A7V silhouette cresting a warm amber/slate ridge."""
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=os.path.join(MODELS_DIR, "leopard.glb"))

    # Subtle sculpted ridge crest right beneath the tank tracks
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=28, y_segments=28, size=14.0)
    for v in bm.verts:
        # Crest slopes downward forward/left/right behind silhouette
        dist_r = math.sqrt((v.co.x * 0.28) ** 2 + (v.co.y * 0.22) ** 2)
        v.co.z = -dist_r * dist_r * 0.36 + 0.04 * math.sin(v.co.x * 1.4) * math.cos(v.co.y * 1.1)
    mesh = bpy.data.meshes.new("Ridge")
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    ridge = bpy.data.objects.new("Ridge", mesh)
    bpy.context.collection.objects.link(ridge)
    rmat = make_pbr_material("RidgeSoil", base_color=(0.08, 0.085, 0.055, 1.0), metallic=0.0, roughness=0.95)
    ridge.data.materials.append(rmat)

    # Rich late-afternoon amber horizon -> deep slate-blue zenith sky!
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 4
    scene.render.resolution_x = res
    scene.render.resolution_y = res
    scene.cycles.samples = samples
    scene.view_settings.view_transform = 'AgX' if 'AgX' in [i.identifier for i in scene.view_settings.bl_rna.properties['view_transform'].enum_items] else 'Filmic'
    scene.view_settings.exposure = 0.35

    world = bpy.data.worlds.new("IconSky")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 2.0
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    elems = ramp.color_ramp.elements
    elems[0].position = 0.00
    elems[0].color = (0.95, 0.44, 0.10, 1.0)
    e_mid = elems.new(0.07)
    e_mid.color = (0.86, 0.56, 0.24, 1.0)
    e_hi = elems.new(0.18)
    e_hi.color = (0.12, 0.20, 0.30, 1.0)
    elems[1].position = 0.32
    elems[1].color = (0.03, 0.055, 0.105, 1.0)
    nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # Slight turret turn & pulled-back heroic framing so ENTIRE L/55 muzzle fits inside macOS icon!
    tur = bpy.data.objects.get("Turret")
    if tur:
        tur.rotation_euler = (0, 0, math.radians(10))

    target = (-0.15, -1.45, 1.65)
    _add_camera((9.0, -11.6, 2.55), target, lens=42.0)
    _add_area_light("SunAmberBack", (-9.5, 11.0, 3.8), target, energy=4200.0, color=(1.0, 0.62, 0.28), size=5.5)
    _add_area_light("KeyLateSun", (8.0, -6.5, 5.2), target, energy=1400.0, color=(1.0, 0.80, 0.54), size=4.2)
    _add_area_light("CoolSkyFill", (-5.0, -8.0, 7.5), target, energy=420.0, color=(0.56, 0.72, 0.96), size=6.0)

    tmp_png = "/tmp/icon_raw.png"
    scene.render.filepath = tmp_png
    bpy.ops.render.render(write_still=True)

    # Subtle radial vignette + clean macOS squircle-safe composition
    img = Image.open(tmp_png).convert("RGB")
    arr = np.asarray(img, dtype=np.float32)
    yy, xx = np.mgrid[0:res, 0:res]
    nx = (xx / (res - 1.0)) * 2.0 - 1.0
    ny = (yy / (res - 1.0)) * 2.0 - 1.0
    r = np.sqrt(nx * nx + ny * ny)
    vig = np.clip(1.0 - (r - 0.58) * 0.55, 0.52, 1.0)
    arr *= vig[:, :, None]
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGB").save(out_path, format="PNG", optimize=True)
    print(f"[ICON] Saved {out_path}")


def _load_font(size: int = 18):
    for fp in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ):
        if os.path.exists(fp):
            return ImageFont.truetype(fp, size)
    return ImageFont.load_default()


def build_contact_sheets(vehicle_stats: dict[str, tuple[int, int]]):
    font_lg = _load_font(20)
    font_sm = _load_font(15)

    # 1. Vehicles 3x2 contact sheet (/tmp/vehicles_contact.png)
    veh_names = ["leopard", "bradley", "t90", "bmp3", "lorry", "digger"]
    cell = 512
    sheet = Image.new("RGB", (cell * 3, cell * 2 + 44), (16, 19, 17))
    draw = ImageDraw.Draw(sheet)
    draw.text((20, 11), "SCARPLINE AAA HARD-SURFACE VEHICLES  (Blender 4.0 -> glTF +Z Forward, Y-up, Lossless PBR)", fill=(225, 220, 200), font=font_lg)
    for idx, name in enumerate(veh_names):
        p = os.path.join(RENDER_TMP, f"veh_{name}.png")
        if not os.path.exists(p):
            continue
        im = Image.open(p).convert("RGB").resize((cell, cell), Image.Resampling.LANCZOS)
        gx = (idx % 3) * cell
        gy = 44 + (idx // 3) * cell
        sheet.paste(im, (gx, gy))
        tris, kb = vehicle_stats.get(name, (0, 0))
        draw.rectangle([gx + 8, gy + 8, gx + 290, gy + 36], fill=(12, 14, 12))
        draw.text((gx + 14, gy + 13), f"{name.upper()}  |  {tris:,} tris  |  {kb} KB", fill=(238, 224, 172), font=font_sm)
    sheet.save("/tmp/vehicles_contact.png")
    print("[QA] Wrote /tmp/vehicles_contact.png")

    # 2. Portraits + Props contact sheet (/tmp/portraits_contact.png)
    p_names = ["rifle", "mg", "at", "recon", "engineer", "medic", "leopard", "bradley", "t90", "bmp3"]
    prop_names = ["sandbag_wall", "barbed_wire_coil", "soldier_rifle_kit"]
    pcell = 220
    psheet = Image.new("RGB", (pcell * 5, 44 + pcell * 2 + 40 + 280), (16, 19, 17))
    pdraw = ImageDraw.Draw(psheet)
    pdraw.text((16, 11), "UNIT PORTRAITS (256x256 WebP)  +  TACTICAL PROPS", fill=(225, 220, 200), font=font_lg)
    for idx, name in enumerate(p_names):
        wp = os.path.join(PORTRAITS_DIR, f"{name}.webp")
        if not os.path.exists(wp):
            continue
        im = Image.open(wp).convert("RGB").resize((pcell, pcell), Image.Resampling.LANCZOS)
        gx = (idx % 5) * pcell
        gy = 44 + (idx // 5) * pcell
        psheet.paste(im, (gx, gy))
        pdraw.rectangle([gx + 6, gy + 6, gx + 122, gy + 28], fill=(10, 12, 10))
        pdraw.text((gx + 11, gy + 9), f"{name.upper()}", fill=(238, 224, 172), font=font_sm)
    y_props = 44 + pcell * 2 + 12
    pdraw.text((16, y_props), "NEW TACTICAL PROP GLBs (<1,200 tris each)", fill=(205, 210, 185), font=font_sm)
    pw = (pcell * 5) // 3
    for idx, pname in enumerate(prop_names):
        rp = os.path.join(RENDER_TMP, f"prop_{pname}.png")
        if not os.path.exists(rp):
            continue
        im = Image.open(rp).convert("RGB").resize((260, 260), Image.Resampling.LANCZOS)
        gx = idx * pw + (pw - 260) // 2
        psheet.paste(im, (gx, y_props + 28))
        tris, kb = vehicle_stats.get(pname, (0, 0))
        pdraw.rectangle([gx + 6, y_props + 34, gx + 250, y_props + 56], fill=(10, 12, 10))
        pdraw.text((gx + 10, y_props + 37), f"{pname} | {tris} tris", fill=(238, 224, 172), font=font_sm)
    psheet.save("/tmp/portraits_contact.png")
    print("[QA] Wrote /tmp/portraits_contact.png")


def _count_glb_tris(glb_path: str) -> tuple[int, int]:
    """Quick standalone tri/size count using pygltflib."""
    try:
        import pygltflib
        g = pygltflib.GLTF2().load(glb_path)
        total = 0
        for mesh in g.meshes:
            for prim in mesh.primitives:
                if prim.indices is not None:
                    total += g.accessors[prim.indices].count // 3
                elif prim.attributes.POSITION is not None:
                    total += g.accessors[prim.attributes.POSITION].count // 3
        return total, os.path.getsize(glb_path) // 1024
    except Exception:
        return 0, os.path.getsize(glb_path) // 1024


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    only = None
    for a in args:
        if a.startswith("--only="):
            only = set(a.split("=", 1)[1].split(","))

    def want(step: str) -> bool:
        return only is None or step in only

    tex = generate_all_pbr_textures(force_regen=("--regen-tex" in args))
    if "--models-only" in args:
        build_leopard(tex)
        build_bradley(tex)
        build_t90(tex)
        build_bmp3(tex)
        build_lorry(tex)
        build_digger(tex)
        build_soldier_rifle_kit(tex=tex)
        print("[DONE] build_vehicles_blender.py --models-only finished cleanly.")
        return

    if want("vehicles"):
        build_leopard(tex)
        build_bradley(tex)
        build_t90(tex)
        build_bmp3(tex)
        build_lorry(tex)
        build_digger(tex)

    if want("props"):
        build_sandbag_wall(tex)
        build_barbed_wire_coil(tex)
        build_soldier_rifle_kit(tex=tex)

    if want("portraits"):
        # Vehicle portraits directly from new GLBs
        for vname, ang, elev in (
            ("leopard", 35, 18),
            ("bradley", 36, 18),
            ("t90", 35, 18),
            ("bmp3", 36, 19),
        ):
            png = os.path.join(RENDER_TMP, f"port_{vname}.png")
            render_vehicle_studio(
                os.path.join(MODELS_DIR, f"{vname}.glb"), png, res=256, samples=26, cam_angle_deg=ang, elev_deg=elev
            )
            _png_to_webp(png, os.path.join(PORTRAITS_DIR, f"{vname}.webp"), size=256, quality=88)

        # Infantry portraits from soldier_west.glb (read-only!)
        for role in ("rifle", "mg", "at", "recon", "engineer", "medic"):
            png = os.path.join(RENDER_TMP, f"port_{role}.png")
            render_infantry_portrait(role, tex, png, res=256, samples=28)
            _png_to_webp(png, os.path.join(PORTRAITS_DIR, f"{role}.webp"), size=256, quality=88)

    if want("icon"):
        render_app_icon(os.path.join(BUILD_DIR, "icon.png"), res=1024, samples=44)

    if want("renders"):
        stats = {}
        for vname in ("leopard", "bradley", "t90", "bmp3", "lorry", "digger"):
            gp = os.path.join(MODELS_DIR, f"{vname}.glb")
            if os.path.exists(gp):
                render_vehicle_studio(gp, os.path.join(RENDER_TMP, f"veh_{vname}.png"), res=512, samples=22, cam_angle_deg=36, elev_deg=22)
                stats[vname] = _count_glb_tris(gp)
        for pname in ("sandbag_wall", "barbed_wire_coil", "soldier_rifle_kit"):
            gp = os.path.join(MODELS_DIR, f"{pname}.glb")
            if os.path.exists(gp):
                render_vehicle_studio(gp, os.path.join(RENDER_TMP, f"prop_{pname}.png"), res=384, samples=20, cam_angle_deg=34, elev_deg=22)
                stats[pname] = _count_glb_tris(gp)
        if "--no-sheets" not in args:
            try:
                build_contact_sheets(stats)
            except Exception as exc:
                print(f"[QA] Skipped internal contact sheets ({exc}); run external python3 compositor.")

    print("[DONE] build_vehicles_blender.py finished cleanly.")


if __name__ == "__main__":
    main()
