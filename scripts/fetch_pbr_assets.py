#!/usr/bin/env python3
"""
Fetches real CC0 Poly Haven PBR texture sets (1K/2K -> calibrated 1024x1024 seamless),
2K European late-afternoon HDRI sky, and procedurally authors:
- Seamless cloud shadow mask (512x512 WebP)
- Dense mip-padded botanical foliage atlases (oak, birch, spruce, grass tuft; RGBA WebP)
- 8x8 animated VFX flipbooks (smoke, fire, dust; 1024x1024 RGBA WebP)
- 2x2 battlefield decal atlas (tank track, tire rut, HE scorch, crater; 1024x1024 RGBA WebP)

Format invariants:
- Albedo: WebP q=88 (sRGB)
- Normal (OpenGL +Y tangent space): lossless PNG (ZERO JPEG!)
- Packed ORM (R=AO, G=Roughness, B=Metalness): lossless PNG (ZERO JPEG!)
- Foliage / VFX / Decals: WebP with exact=True so mip-padded transparent RGB is preserved
"""

from __future__ import annotations

import io
import json
import math
import os
import shutil
import sys
import urllib.request
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT_TEX = ROOT / "src" / "assets" / "textures"
CACHE_DIR = Path("/tmp/scarpline_pbr_cache")
USER_AGENT = "ScarplineAssetPipeline/1.0 (https://github.com/RolfKosa/game)"

# Poly Haven CC0 selections calibrated to real-world meters.
# Poly Haven dimensions are stored in mm. Setting repeat_tiles > 1 downloads 2k
# source (when available) so tiling remains razor sharp after downsampling to 1024x1024.
PBR_SPECS: List[Dict] = [
    # Terrain
    {
        "key": "ground_grass_mud",
        "polyhaven_id": "grass_ground",  # native 2.51m -> 2x2 = ~5.0m meadow tile
        "repeat_tiles": 2,
        "target_meters": 5.0,
        "fetch_res": "2k",
        "flatten_strength": 0.48,
        "albedo_sat": 1.08,
        "albedo_val": 1.00,
        "albedo_tint": (0.96, 1.04, 0.88),  # rich natural European olive-green
        "roughness_scale": 0.88,
        "roughness_min": 0.68,
        "roughness_max": 0.94,
    },
    {
        "key": "ground_field",
        "polyhaven_id": "farm_soil",  # native 2.00m -> 2x2 = 4.00m exact plowed loam
        "repeat_tiles": 2,
        "target_meters": 4.0,
        "fetch_res": "2k",
        "flatten_strength": 0.62,
        "albedo_sat": 0.72,
        "albedo_val": 0.94,  # rich dark damp European loam (less bright orange-brown)
        "albedo_tint": (0.98, 0.96, 0.94),
        "roughness_scale": 0.84,
        "roughness_min": 0.62,
        "roughness_max": 0.92,
    },
    {
        "key": "ground_forest",
        "polyhaven_id": "forest_ground_04",  # native 3.15m -> 1x1 = 3.15m fine humus/twigs
        "repeat_tiles": 1,
        "target_meters": 3.15,
        "fetch_res": "1k",
        "flatten_strength": 0.50,
        "albedo_sat": 1.06,
        "albedo_val": 0.76,  # dark damp pine-needle humus contrasting starkly against meadow/gravel
        "albedo_tint": (0.88, 0.94, 0.78),
        "roughness_scale": 0.88,
        "roughness_min": 0.66,
        "roughness_max": 0.94,
    },
    {
        "key": "ground_gravel",
        "polyhaven_id": "grass_path_3",  # native 1.00m -> 3x3 = 3.00m exact packed dirt/gravel track
        "repeat_tiles": 3,
        "target_meters": 3.0,
        "fetch_res": "2k",
        "flatten_strength": 0.72,  # kill 3x3 blotch repetition while keeping gravel grit crisp
        "albedo_sat": 0.48,  # cooler neutral grey-taupe packed stone/dirt track
        "albedo_val": 1.04,
        "albedo_tint": (0.99, 0.99, 1.00),
        "roughness_scale": 0.86,
        "roughness_min": 0.64,
        "roughness_max": 0.93,
    },
    {
        "key": "road_asphalt",
        "polyhaven_id": "asphalt_01",  # native 2.08m -> 2x2 = 4.16m neutral dark charcoal asphalt
        "repeat_tiles": 2,
        "target_meters": 4.16,
        "fetch_res": "2k",
        "flatten_strength": 0.55,
        "albedo_sat": 0.25,  # neutral dark charcoal-grey European asphalt
        "albedo_val": 0.80,
        "albedo_tint": (0.98, 0.99, 1.02),
        "roughness_scale": 0.92,
        "roughness_min": 0.52,
        "roughness_max": 0.86,
    },
    {
        "key": "cobblestone",
        "polyhaven_id": "cobblestone_floor_03",  # native 2.40m -> 1x1 = 2.40m village granite cobbles
        "repeat_tiles": 1,
        "target_meters": 2.4,
        "fetch_res": "1k",
        "flatten_strength": 0.42,
        "albedo_sat": 0.85,
        "albedo_val": 1.00,
        "albedo_tint": (1.00, 0.99, 0.99),
        "roughness_scale": 0.80,  # let granite stone tops catch crisp specular glints!
        "roughness_min": 0.48,
        "roughness_max": 0.92,
    },
    # Architecture
    {
        "key": "wall_brick",
        "polyhaven_id": "red_bricks_04",  # native 2.50m -> 1x1 = 2.50m true-scale ~24x7cm bricks
        "repeat_tiles": 1,
        "target_meters": 2.5,
        "fetch_res": "1k",
        "flatten_strength": 0.35,
        "albedo_sat": 0.92,
        "albedo_val": 1.04,
        "albedo_tint": (1.02, 0.98, 0.95),
        "roughness_scale": 0.92,
        "roughness_min": 0.68,
        "roughness_max": 0.95,
    },
    {
        "key": "wall_eastern",
        "polyhaven_id": "yellow_plaster",  # native 2.00m -> warm aged cracked European plaster/stucco
        "repeat_tiles": 2,
        "target_meters": 4.0,
        "fetch_res": "2k",
        "flatten_strength": 0.45,
        "albedo_sat": 0.42,  # shift bright yellow to authentic warm aged cream/ochre plaster
        "albedo_val": 1.24,
        "albedo_tint": (1.04, 1.01, 0.94),
        "roughness_scale": 0.86,
        "roughness_min": 0.72,
        "roughness_max": 0.94,
        "normal_gain": 1.90,  # genuine subtle stucco plaster relief visible under raking sun
    },
    {
        "key": "wall_timber",
        "polyhaven_id": "old_planks_02",  # native 2.00m -> aged weathered timber planks
        "repeat_tiles": 1,
        "target_meters": 2.0,
        "fetch_res": "1k",
        "flatten_strength": 0.35,
        "albedo_sat": 0.92,
        "albedo_val": 1.02,
        "albedo_tint": (1.02, 0.99, 0.95),
        "roughness_scale": 0.94,
        "roughness_min": 0.68,
        "roughness_max": 0.94,
    },
    {
        "key": "roof_tiles",
        "polyhaven_id": "clay_roof_tiles_02",  # native 2.50m -> classic European clay roof tiles
        "repeat_tiles": 1,
        "target_meters": 2.5,
        "fetch_res": "1k",
        "flatten_strength": 0.35,
        "albedo_sat": 0.80,  # slightly weathered terracotta, less neon orange
        "albedo_val": 0.94,
        "albedo_tint": (1.02, 0.96, 0.93),
        "roughness_scale": 0.86,
        "roughness_min": 0.56,
        "roughness_max": 0.92,
    },
    {
        "key": "concrete_weathered",
        "polyhaven_id": "concrete_floor_02",  # native 2.00m -> mottled weathered military concrete
        "repeat_tiles": 2,
        "target_meters": 4.0,
        "fetch_res": "2k",
        "flatten_strength": 0.72,  # remove 2x2 blotch repeat while keeping concrete grain
        "albedo_sat": 0.55,
        "albedo_val": 0.98,
        "albedo_tint": (0.99, 1.00, 0.99),
        "roughness_scale": 0.92,
        "roughness_min": 0.56,
        "roughness_max": 0.90,
    },
]

HDRI_ID = "evening_road_01_puresky"
HDRI_RES = "2k"


# ---------------------------------------------------------------------------
# Networking & caching helpers
# ---------------------------------------------------------------------------

def fetch_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def fetch_json(url: str) -> dict:
    return json.loads(fetch_bytes(url).decode("utf-8"))


def download_cached(url: str, cache_name: str) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    target = CACHE_DIR / cache_name
    if target.exists() and target.stat().st_size > 1024:
        return target
    data = fetch_bytes(url)
    target.write_bytes(data)
    return target


# ---------------------------------------------------------------------------
# Periodic noise & image helpers
# ---------------------------------------------------------------------------

def periodic_value_noise(h: int, w: int, freq_y: int, freq_x: int, rng: np.random.Generator) -> np.ndarray:
    """Seamless periodic value noise in [0, 1] using cosine-smooth interpolation."""
    grid = rng.random((freq_y, freq_x), dtype=np.float32)
    yy = (np.arange(h, dtype=np.float32) / h) * freq_y
    xx = (np.arange(w, dtype=np.float32) / w) * freq_x
    iy = np.floor(yy).astype(np.int32)
    ix = np.floor(xx).astype(np.int32)
    fy = yy - iy
    fx = xx - ix
    # Quintic smoothstep for C2 continuity
    sy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)
    sx = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)

    iy0 = iy % freq_y
    iy1 = (iy + 1) % freq_y
    ix0 = ix % freq_x
    ix1 = (ix + 1) % freq_x

    c00 = grid[iy0[:, None], ix0[None, :]]
    c10 = grid[iy0[:, None], ix1[None, :]]
    c01 = grid[iy1[:, None], ix0[None, :]]
    c11 = grid[iy1[:, None], ix1[None, :]]

    top = c00 + (c10 - c00) * sx[None, :]
    bot = c01 + (c11 - c01) * sx[None, :]
    return top + (bot - top) * sy[:, None]


def periodic_fbm(
    h: int,
    w: int,
    base_freq: int,
    octaves: int,
    seed: int,
    gain: float = 0.5,
) -> np.ndarray:
    rng = np.random.default_rng(seed)
    acc = np.zeros((h, w), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    for o in range(octaves):
        f = base_freq * (2 ** o)
        acc += periodic_value_noise(h, w, f, f, rng) * amp
        norm += amp
        amp *= gain
    return acc / max(norm, 1e-6)


def periodic_fbm_3d_slice(
    h: int,
    w: int,
    depth: int,
    base_freq: int,
    octaves: int,
    seed: int,
    gain: float = 0.5,
) -> np.ndarray:
    """Periodic 3D value noise volume (depth, h, w) for smooth looping VFX flipbooks."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((depth, h, w), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    yy = np.arange(h, dtype=np.float32) / h
    xx = np.arange(w, dtype=np.float32) / w
    zz = np.arange(depth, dtype=np.float32) / depth

    for o in range(octaves):
        f = base_freq * (2 ** o)
        fz = max(2, base_freq * (2 ** max(0, o - 1)))
        fz = min(fz, depth)
        grid = rng.random((fz, f, f), dtype=np.float32)

        gy = yy * f
        gx = xx * f
        iy = np.floor(gy).astype(np.int32)
        ix = np.floor(gx).astype(np.int32)
        fy = gy - iy
        fx = gx - ix
        sy = (fy * fy * (3.0 - 2.0 * fy))[:, None]
        sx = (fx * fx * (3.0 - 2.0 * fx))[None, :]
        iy0, iy1 = iy % f, (iy + 1) % f
        ix0, ix1 = ix % f, (ix + 1) % f

        for k in range(depth):
            gz = zz[k] * fz
            iz = int(math.floor(gz))
            fw = gz - iz
            sw = fw * fw * (3.0 - 2.0 * fw)
            g0 = grid[iz % fz]
            g1 = grid[(iz + 1) % fz]
            s0 = (
                (g0[iy0[:, None], ix0[None, :]] * (1.0 - sx) + g0[iy0[:, None], ix1[None, :]] * sx) * (1.0 - sy)
                + (g0[iy1[:, None], ix0[None, :]] * (1.0 - sx) + g0[iy1[:, None], ix1[None, :]] * sx) * sy
            )
            s1 = (
                (g1[iy0[:, None], ix0[None, :]] * (1.0 - sx) + g1[iy0[:, None], ix1[None, :]] * sx) * (1.0 - sy)
                + (g1[iy1[:, None], ix0[None, :]] * (1.0 - sx) + g1[iy1[:, None], ix1[None, :]] * sx) * sy
            )
            acc[k] += (s0 * (1.0 - sw) + s1 * sw) * amp
        norm += amp
        amp *= gain

    return acc / max(norm, 1e-6)


def tile_array(arr: np.ndarray, repeat: int, out_size: int = 1024, is_normal: bool = False) -> np.ndarray:
    """Tiles a seamless texture `repeat x repeat` and resizes cleanly to `out_size x out_size`."""
    if repeat > 1:
        tiled = np.tile(arr, (repeat, repeat, 1)) if arr.ndim == 3 else np.tile(arr, (repeat, repeat))
    else:
        tiled = arr

    if tiled.shape[0] != out_size or tiled.shape[1] != out_size:
        mode = "RGB" if tiled.ndim == 3 else "L"
        im = Image.fromarray(np.clip(tiled, 0, 255).astype(np.uint8), mode=mode)
        im = im.resize((out_size, out_size), Image.Resampling.LANCZOS)
        out = np.asarray(im, dtype=np.float32)
    else:
        out = tiled.astype(np.float32)

    if is_normal:
        out = normalize_normal_map(out)
    return out


def normalize_normal_map(arr: np.ndarray, gain: float = 1.0) -> np.ndarray:
    """Re-normalizes an OpenGL (+Y) tangent-space normal map encoded in [0, 255]."""
    n = (arr / 255.0) * 2.0 - 1.0
    n[..., 0] *= gain
    n[..., 1] *= gain
    # Guarantee outward +Z orientation
    n[..., 2] = np.maximum(n[..., 2], 0.05)
    length = np.linalg.norm(n, axis=-1, keepdims=True)
    n = n / np.maximum(length, 1e-6)
    return np.clip((n * 0.5 + 0.5) * 255.0, 0.0, 255.0)


def calibrate_albedo(
    arr: np.ndarray,
    sat: float = 1.0,
    val: float = 1.0,
    tint: Tuple[float, float, float] = (1.0, 1.0, 1.0),
    flatten_strength: float = 0.35,
) -> np.ndarray:
    """Subtle European palette calibration & gentle macro shadow equalization in sRGB."""
    rgb = arr.astype(np.float32) / 255.0

    # Periodic high-pass illumination flattening (removes macro tiling blotches
    # while keeping authentic micro-shadow detail inside mortar/crevices).
    pad = 96
    h, w = rgb.shape[:2]
    padded = np.pad(rgb, ((pad, pad), (pad, pad), (0, 0)), mode="wrap")
    blur_img = Image.fromarray(np.clip(padded * 255.0, 0, 255).astype(np.uint8), mode="RGB")
    blur_img = blur_img.filter(ImageFilter.GaussianBlur(radius=48))
    blur = np.asarray(blur_img, dtype=np.float32)[pad : pad + h, pad : pad + w] / 255.0
    mean_col = rgb.mean(axis=(0, 1), keepdims=True)
    rgb = rgb - flatten_strength * (blur - mean_col)

    # Luminance-preserving saturation adjustment
    luma = (0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2])[..., None]
    rgb = luma + (rgb - luma) * sat

    # Apply subtle tint & exposure calibration
    rgb[..., 0] *= tint[0] * val
    rgb[..., 1] *= tint[1] * val
    rgb[..., 2] *= tint[2] * val
    return np.clip(rgb * 255.0, 0.0, 255.0).astype(np.uint8)


def dilate_rgb_into_transparent(rgba: np.ndarray, iterations: int = 18) -> np.ndarray:
    """
    Propagates valid foreground RGB values into alpha==0 pixels (mip-padding) so linear
    mip filtering on grass/leaves/VFX never produces black or magenta halos.
    """
    out = rgba.astype(np.float32).copy()
    valid = out[..., 3] > 20.0
    rgb = out[..., :3]
    for _ in range(iterations):
        if valid.all():
            break
        v_f = valid.astype(np.float32)
        sum_rgb = np.zeros_like(rgb)
        sum_w = np.zeros(valid.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                nv = np.roll(np.roll(v_f, dy, axis=0), dx, axis=1)
                nr = np.roll(np.roll(rgb, dy, axis=0), dx, axis=1)
                sum_rgb += nr * nv[..., None]
                sum_w += nv
        fill_mask = (~valid) & (sum_w > 0.0)
        if not fill_mask.any():
            break
        rgb[fill_mask] = sum_rgb[fill_mask] / sum_w[fill_mask, None]
        valid[fill_mask] = True
    out[..., :3] = np.clip(rgb, 0.0, 255.0)
    return out.astype(np.uint8)


def save_webp_rgba(arr_rgba: np.ndarray, path: Path, quality: int = 90) -> None:
    """Saves RGBA WebP preserving exact RGB in transparent pixels for mip safety."""
    im = Image.fromarray(arr_rgba, mode="RGBA")
    im.save(path, "WEBP", quality=quality, method=6, exact=True)


def save_webp_rgb(arr_rgb: np.ndarray, path: Path, quality: int = 88) -> None:
    im = Image.fromarray(arr_rgb, mode="RGB")
    im.save(path, "WEBP", quality=quality, method=6)


# ---------------------------------------------------------------------------
# 1. Poly Haven PBR texture sets & HDRI
# ---------------------------------------------------------------------------

def pick_ph_file_url(files_json: dict, map_name: str, prefer_res: str) -> Tuple[str, str]:
    """Returns (url, resolved_res) for a Poly Haven PNG map, falling back cleanly."""
    if map_name not in files_json:
        raise KeyError(f"Map {map_name} missing")
    block = files_json[map_name]
    for res in (prefer_res, "1k", "2k"):
        if res in block and "png" in block[res]:
            return block[res]["png"]["url"], res
    raise KeyError(f"No PNG URL for {map_name}")


def fetch_pbr_sets() -> List[Dict]:
    manifest_info = []
    print("=== Fetching 11 CC0 Poly Haven PBR Sets ===")
    for spec in PBR_SPECS:
        key = spec["key"]
        ph_id = spec["polyhaven_id"]
        repeat = spec["repeat_tiles"]
        fetch_res = spec["fetch_res"]

        meta_path = download_cached(
            f"https://api.polyhaven.com/files/{ph_id}",
            f"{ph_id}_files.json",
        )
        files_json = json.loads(meta_path.read_text(encoding="utf-8"))

        diff_url, res_used = pick_ph_file_url(files_json, "Diffuse", fetch_res)
        nor_url, _ = pick_ph_file_url(files_json, "nor_gl", fetch_res)

        diff_p = download_cached(diff_url, f"{ph_id}_{res_used}_diffuse.png")
        nor_p = download_cached(nor_url, f"{ph_id}_{res_used}_nor_gl.png")

        # Albedo (Diffuse)
        diff_arr = np.asarray(Image.open(diff_p).convert("RGB"), dtype=np.float32)
        # Apply subtle tiling + seamless calibration
        if repeat > 1:
            diff_arr = tile_array(diff_arr, repeat, out_size=1024, is_normal=False)
        else:
            diff_arr = tile_array(diff_arr, 1, out_size=1024, is_normal=False)
        # Slight high-frequency detail sharpening when downsampled? Keep natural scan look.
        albedo_u8 = calibrate_albedo(
            diff_arr,
            sat=spec.get("albedo_sat", 1.0),
            val=spec.get("albedo_val", 1.0),
            tint=spec.get("albedo_tint", (1.0, 1.0, 1.0)),
            flatten_strength=spec.get("flatten_strength", 0.35),
        )
        albedo_out = OUT_TEX / f"{key}_albedo.webp"
        save_webp_rgb(albedo_u8, albedo_out, quality=88)

        # Normal (OpenGL +Y tangent space) — LOSSLESS PNG
        nor_arr = np.asarray(Image.open(nor_p).convert("RGB"), dtype=np.float32)
        nor_tiled = tile_array(nor_arr, repeat, out_size=1024, is_normal=True)
        nor_norm = normalize_normal_map(nor_tiled, gain=spec.get("normal_gain", 1.0))
        normal_out = OUT_TEX / f"{key}_normal.png"
        Image.fromarray(nor_norm.astype(np.uint8), mode="RGB").save(
            normal_out, "PNG", optimize=True, compress_level=9
        )

        # Packed ORM (R=AO, G=Roughness, B=Metalness) — LOSSLESS PNG
        if "arm" in files_json:
            arm_url, _ = pick_ph_file_url(files_json, "arm", fetch_res)
            arm_p = download_cached(arm_url, f"{ph_id}_{res_used}_arm.png")
            arm_arr = np.asarray(Image.open(arm_p).convert("RGB"), dtype=np.float32)
            orm_tiled = tile_array(arm_arr, repeat, out_size=1024, is_normal=False)
        else:
            # Compose manually from separate ao / Rough / Metal maps
            ao = np.full((1024, 1024), 255.0, dtype=np.float32)
            rough = np.full((1024, 1024), 210.0, dtype=np.float32)
            metal = np.zeros((1024, 1024), dtype=np.float32)
            if "ao" in files_json:
                u, _ = pick_ph_file_url(files_json, "ao", fetch_res)
                p = download_cached(u, f"{ph_id}_{res_used}_ao.png")
                ao = tile_array(np.asarray(Image.open(p).convert("L"), dtype=np.float32), repeat, 1024)
            if "Rough" in files_json:
                u, _ = pick_ph_file_url(files_json, "Rough", fetch_res)
                p = download_cached(u, f"{ph_id}_{res_used}_rough.png")
                rough = tile_array(np.asarray(Image.open(p).convert("L"), dtype=np.float32), repeat, 1024)
            if "Metal" in files_json:
                u, _ = pick_ph_file_url(files_json, "Metal", fetch_res)
                p = download_cached(u, f"{ph_id}_{res_used}_metal.png")
                metal = tile_array(np.asarray(Image.open(p).convert("L"), dtype=np.float32), repeat, 1024)
            orm_tiled = np.stack([ao, rough, metal], axis=-1)

        # Preserve relative specular roughness variation without pinning flat to 0.99
        r_scale = spec.get("roughness_scale", 0.90)
        r_min = spec.get("roughness_min", 0.52) * 255.0
        r_max = spec.get("roughness_max", 0.94) * 255.0
        orm_tiled[..., 0] = np.clip(orm_tiled[..., 0], 40.0, 255.0)
        orm_tiled[..., 1] = np.clip(orm_tiled[..., 1] * r_scale, r_min, r_max)
        # Non-metallic terrain/masonry: keep clean zero metalness to avoid spurious sheen & improve PNG compression
        orm_tiled[..., 2] = np.where(orm_tiled[..., 2] < 16.0, 0.0, orm_tiled[..., 2])
        orm_out = OUT_TEX / f"{key}_orm.png"
        Image.fromarray(orm_tiled.astype(np.uint8), mode="RGB").save(
            orm_out, "PNG", optimize=True, compress_level=9
        )

        # Verify normal/ORM sizes & print summary
        a_kb = albedo_out.stat().st_size // 1024
        n_kb = normal_out.stat().st_size // 1024
        o_kb = orm_out.stat().st_size // 1024
        print(
            f"  [PBR] {key:18s} <- {ph_id:22s} ({res_used}, {repeat}x={spec['target_meters']:.2f}m) "
            f"| albedo={a_kb:3d}KB normal={n_kb:4d}KB orm={o_kb:4d}KB"
        )
        manifest_info.append(
            {
                "key": key,
                "source": f"polyhaven:{ph_id}",
                "tile_meters": spec["target_meters"],
                "albedo_kb": a_kb,
                "normal_kb": n_kb,
                "orm_kb": o_kb,
            }
        )
    return manifest_info


def fetch_hdri() -> None:
    print(f"=== Fetching CC0 Poly Haven HDRI ({HDRI_ID} {HDRI_RES}) ===")
    meta_path = download_cached(
        f"https://api.polyhaven.com/files/{HDRI_ID}",
        f"{HDRI_ID}_files.json",
    )
    files_json = json.loads(meta_path.read_text(encoding="utf-8"))
    url = files_json["hdri"][HDRI_RES]["hdr"]["url"]
    cached = download_cached(url, f"{HDRI_ID}_{HDRI_RES}.hdr")
    dst = OUT_TEX / "sky_afternoon.hdr"
    shutil.copy2(cached, dst)
    print(f"  [HDRI] sky_afternoon.hdr <- {HDRI_ID} ({dst.stat().st_size // 1024} KB)")


# ---------------------------------------------------------------------------
# 2. Cloud Shadow Mask (512x512 seamless periodic FBM)
# ---------------------------------------------------------------------------

def generate_cloud_shadow_mask() -> None:
    size = 512
    n1 = periodic_fbm(size, size, base_freq=2, octaves=5, seed=1041, gain=0.52)
    n2 = periodic_fbm(size, size, base_freq=4, octaves=3, seed=2087, gain=0.45)
    clouds = n1 * 0.72 + n2 * 0.28
    # Soft cumulus puffs -> darker patches in [0.55, 1.0]
    t = np.clip((clouds - 0.34) / 0.38, 0.0, 1.0)
    t = t * t * (3.0 - 2.0 * t)
    mask = 1.0 - t * 0.45  # range ~0.55..1.0
    rgb = np.repeat((mask * 255.0).astype(np.uint8)[..., None], 3, axis=-1)
    dst = OUT_TEX / "cloud_shadow_mask.webp"
    save_webp_rgb(rgb, dst, quality=90)
    print(f"  [MASK] cloud_shadow_mask.webp ({dst.stat().st_size // 1024} KB) range=[{mask.min():.2f}, {mask.max():.2f}]")


# ---------------------------------------------------------------------------
# 3. Botanical Foliage (2x supersampled + RGB mip-padding + exact WebP)
# ---------------------------------------------------------------------------

def _draw_tapered_branch(
    draw: ImageDraw.ImageDraw,
    pts: List[Tuple[float, float]],
    w_start: float,
    w_end: float,
    col: Tuple[int, int, int, int],
) -> None:
    n = len(pts) - 1
    for i in range(n):
        t0 = i / max(n, 1)
        t1 = (i + 1) / max(n, 1)
        w = max(1, int(round(w_start * (1.0 - 0.5 * (t0 + t1)) + w_end * (0.5 * (t0 + t1)))))
        draw.line([pts[i], pts[i + 1]], fill=col, width=w)
        r = w * 0.48
        cx, cy = pts[i + 1]
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=col)


def _rotate_pt(lx: float, ly: float, cx: float, cy: float, angle: float) -> Tuple[float, float]:
    ca, sa = math.cos(angle), math.sin(angle)
    return (cx + lx * ca - ly * sa, cy + lx * sa + ly * ca)


def _draw_oak_leaf(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    length: float,
    width: float,
    angle: float,
    base_rgb: Tuple[int, int, int],
    shade: float,
    rng: np.random.Generator,
) -> None:
    """Draws a botanically lobed European oak leaf (Quercus robur) with midrib and side veins."""
    pts_left = []
    pts_right = []
    steps = 28
    lobe_freq = rng.uniform(3.4, 4.2)
    lobe_amp = rng.uniform(0.24, 0.36)
    for i in range(steps + 1):
        u = i / steps  # 0 at stem base, 1 at rounded apex
        # Classic oak silhouette: narrower near base, widest around u=0.62, rounded tip
        envelope = math.sin(math.pi * (u ** 0.72)) * (0.55 + 0.55 * (u ** 0.55))
        lobe = 1.0 + lobe_amp * math.sin(u * math.pi * lobe_freq * 2.0 - 0.9) * math.sin(math.pi * u)
        hw = max(0.0, width * 0.5 * envelope * lobe)
        ly = -u * length
        pts_right.append(_rotate_pt(hw, ly, cx, cy, angle))
        pts_left.append(_rotate_pt(-hw, ly, cx, cy, angle))
    poly = pts_right + pts_left[::-1]

    r = int(np.clip(base_rgb[0] * shade, 14, 240))
    g = int(np.clip(base_rgb[1] * shade, 18, 240))
    b = int(np.clip(base_rgb[2] * shade, 10, 200))
    edge_col = (max(8, int(r * 0.72)), max(10, int(g * 0.74)), max(6, int(b * 0.68)), 255)
    draw.polygon(poly, fill=(r, g, b, 255), outline=edge_col)

    # Lighter inner sunlit lamina patch
    inner = [
        _rotate_pt((p[0] - cx) * 0.58 * math.cos(-angle) - (p[1] - cy) * 0.58 * math.sin(-angle),
                   (p[0] - cx) * 0.58 * math.sin(-angle) + (p[1] - cy) * 0.58 * math.cos(-angle) - length * 0.14,
                   cx, cy, angle)
        for p in poly[::2]
    ]
    hi = (min(250, int(r * 1.15)), min(250, int(g * 1.16)), min(220, int(b * 1.06)), 110)
    draw.polygon(inner, fill=hi)

    # Midrib + secondary lateral veins
    vein_col = (min(245, int(r * 1.24 + 14)), min(245, int(g * 1.22 + 12)), min(200, int(b * 1.05 + 6)), 215)
    draw.line([_rotate_pt(0, 2, cx, cy, angle), _rotate_pt(0, -length * 0.90, cx, cy, angle)], fill=vein_col, width=3)
    for k in range(1, 5):
        u = 0.18 + k * 0.165
        sy = -u * length
        span = width * 0.34 * math.sin(math.pi * (u ** 0.75))
        draw.line([_rotate_pt(0, sy, cx, cy, angle), _rotate_pt(span, sy - length * 0.08, cx, cy, angle)], fill=vein_col, width=2)
        draw.line([_rotate_pt(0, sy, cx, cy, angle), _rotate_pt(-span, sy - length * 0.08, cx, cy, angle)], fill=vein_col, width=2)


def generate_leaf_oak() -> None:
    ss = 1024
    img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img, "RGBA")
    rng = np.random.default_rng(4101)

    # Woody twig skeleton
    twig_col = (68, 56, 40, 255)
    branches = [
        [(512, 995), (506, 820), (492, 620), (508, 410), (500, 210)],
        [(504, 780), (380, 680), (260, 560), (175, 445)],
        [(500, 740), (635, 645), (755, 520), (840, 410)],
        [(496, 560), (355, 450), (245, 325)],
        [(504, 520), (665, 405), (765, 290)],
        [(504, 370), (395, 250), (325, 145)],
        [(505, 360), (620, 240), (695, 150)],
    ]
    for bi, bpts in enumerate(branches):
        _draw_tapered_branch(draw, bpts, 16 if bi == 0 else 10, 4, twig_col)

    # Gather anchor points along branches + outer cluster dome
    anchors: List[Tuple[float, float, float, float]] = []  # x, y, preferred_angle, layer_shade
    for _ in range(255):
        br = branches[rng.integers(0, len(branches))]
        idx = rng.integers(0, len(br) - 1)
        t = rng.random()
        ax = br[idx][0] * (1 - t) + br[idx + 1][0] * t + rng.normal(0, 82)
        ay = br[idx][1] * (1 - t) + br[idx + 1][1] * t + rng.normal(0, 82)
        # Keep inside circular margin so edges stay clean
        dx, dy = ax - 512, ay - 495
        if math.hypot(dx, dy) > 395:
            scale = 395.0 / math.hypot(dx, dy)
            ax, ay = 512 + dx * scale, 495 + dy * scale
        ang = math.atan2(dx, -dy) + rng.normal(0, 0.72)
        anchors.append((ax, ay, ang, float(rng.uniform(0.62, 1.0))))

    # Draw dark interior back leaves first, sunlit outer leaves last
    anchors.sort(key=lambda a: a[3])
    palette = [
        (68, 92, 42),
        (78, 102, 46),
        (62, 84, 38),
        (88, 108, 48),
        (98, 106, 46),  # subtle late-summer warm olive leaf
        (58, 82, 39),
    ]
    for ax, ay, ang, sh in anchors:
        # Radial ambient brightness (outer top leaves warmer/brighter)
        sun_bias = 0.85 + 0.25 * (1.0 - ay / ss)
        base = palette[int(rng.integers(0, len(palette)))]
        l_len = float(rng.uniform(128, 198))
        l_wid = l_len * float(rng.uniform(0.56, 0.72))
        _draw_oak_leaf(draw, ax, ay, l_len, l_wid, ang, base, sh * sun_bias, rng)

    out = img.resize((512, 512), Image.Resampling.LANCZOS)
    arr = dilate_rgb_into_transparent(np.asarray(out, dtype=np.uint8))
    fill = float((arr[..., 3] > 128).mean())
    dst = OUT_TEX / "leaf_oak.webp"
    save_webp_rgba(arr, dst, quality=92)
    print(f"  [LEAF] leaf_oak.webp ({dst.stat().st_size // 1024} KB) alpha_fill={fill*100:.1f}%")


def _draw_birch_leaf(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    length: float,
    width: float,
    angle: float,
    base_rgb: Tuple[int, int, int],
    shade: float,
) -> None:
    """Serrated diamond/deltoid European silver birch leaf (Betula pendula)."""
    pts_r = []
    pts_l = []
    steps = 22
    for i in range(steps + 1):
        u = i / steps
        # Deltoid shape: broad near u=0.30, sharply acuminate tapered tip
        if u < 0.30:
            env = (u / 0.30) ** 0.75
        else:
            env = ((1.0 - u) / 0.70) ** 1.18
        tooth = 1.0 + (0.11 if (i % 2 == 1 and 0.12 < u < 0.88) else 0.0)
        hw = max(0.0, width * 0.5 * env * tooth)
        ly = -u * length
        pts_r.append(_rotate_pt(hw, ly, cx, cy, angle))
        pts_l.append(_rotate_pt(-hw, ly, cx, cy, angle))
    poly = pts_r + pts_l[::-1]

    r = int(np.clip(base_rgb[0] * shade, 18, 245))
    g = int(np.clip(base_rgb[1] * shade, 22, 245))
    b = int(np.clip(base_rgb[2] * shade, 12, 200))
    edge_col = (max(10, int(r * 0.76)), max(12, int(g * 0.76)), max(8, int(b * 0.70)), 255)
    draw.polygon(poly, fill=(r, g, b, 255), outline=edge_col)

    vein_col = (min(250, int(r * 1.2 + 12)), min(250, int(g * 1.18 + 10)), min(210, int(b * 1.08 + 6)), 210)
    draw.line([_rotate_pt(0, 1, cx, cy, angle), _rotate_pt(0, -length * 0.88, cx, cy, angle)], fill=vein_col, width=2)
    for k in range(1, 5):
        u = 0.16 + k * 0.16
        sy = -u * length
        sp = width * 0.32 * (1.0 - u)
        draw.line([_rotate_pt(0, sy, cx, cy, angle), _rotate_pt(sp, sy - length * 0.10, cx, cy, angle)], fill=vein_col, width=1)
        draw.line([_rotate_pt(0, sy, cx, cy, angle), _rotate_pt(-sp, sy - length * 0.10, cx, cy, angle)], fill=vein_col, width=1)


def generate_leaf_birch() -> None:
    ss = 1024
    img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img, "RGBA")
    rng = np.random.default_rng(4207)

    twig_col = (74, 62, 50, 255)
    branches = [
        [(512, 995), (518, 810), (496, 610), (506, 405), (498, 210)],
        [(514, 820), (385, 710), (265, 595), (185, 480)],
        [(508, 765), (645, 665), (760, 550), (835, 435)],
        [(498, 600), (345, 475), (225, 345)],
        [(504, 560), (665, 445), (785, 315)],
        [(504, 395), (375, 270), (290, 165)],
        [(504, 385), (635, 260), (725, 160)],
        [(360, 680), (310, 560), (260, 440)],
        [(665, 645), (710, 520), (745, 390)],
    ]
    for bi, bpts in enumerate(branches):
        _draw_tapered_branch(draw, bpts, 12 if bi == 0 else 7, 3, twig_col)

    anchors = []
    for _ in range(265):
        br = branches[rng.integers(0, len(branches))]
        idx = rng.integers(0, len(br) - 1)
        t = rng.random()
        ax = br[idx][0] * (1 - t) + br[idx + 1][0] * t + rng.normal(0, 76)
        ay = br[idx][1] * (1 - t) + br[idx + 1][1] * t + rng.normal(0, 76)
        dx, dy = ax - 512, ay - 500
        if math.hypot(dx, dy) > 408:
            scale = 408.0 / math.hypot(dx, dy)
            ax, ay = 512 + dx * scale, 500 + dy * scale
        ang = math.atan2(dx, -dy) + rng.normal(0, 0.85)
        anchors.append((ax, ay, ang, float(rng.uniform(0.62, 1.0))))

    anchors.sort(key=lambda a: a[3])
    palette = [
        (106, 124, 58),
        (118, 132, 62),
        (96, 118, 56),
        (132, 138, 66),  # bright sage-olive birch leaf
        (146, 138, 62),  # subtle late-summer golden birch accent
        (88, 110, 52),
    ]
    for ax, ay, ang, sh in anchors:
        sun_bias = 0.84 + 0.24 * (1.0 - ay / ss)
        base = palette[int(rng.integers(0, len(palette)))]
        l_len = float(rng.uniform(86, 138))
        l_wid = l_len * float(rng.uniform(0.68, 0.86))
        _draw_birch_leaf(draw, ax, ay, l_len, l_wid, ang, base, sh * sun_bias)

    out = img.resize((512, 512), Image.Resampling.LANCZOS)
    arr = dilate_rgb_into_transparent(np.asarray(out, dtype=np.uint8))
    fill = float((arr[..., 3] > 128).mean())
    dst = OUT_TEX / "leaf_birch.webp"
    save_webp_rgba(arr, dst, quality=92)
    print(f"  [LEAF] leaf_birch.webp ({dst.stat().st_size // 1024} KB) alpha_fill={fill*100:.1f}%")


def _draw_spruce_branchlet(
    draw: ImageDraw.ImageDraw,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    needle_len: float,
    rng: np.random.Generator,
    shade: float,
) -> None:
    dx, dy = x1 - x0, y1 - y0
    blen = math.hypot(dx, dy)
    if blen < 10:
        return
    ang = math.atan2(dy, dx)
    nx, ny = -math.sin(ang), math.cos(ang)

    # Dark reddish-brown Norway spruce twig
    stem_col = (int(78 * shade), int(54 * shade), int(38 * shade), 255)
    draw.line([(x0, y0), (x1, y1)], fill=stem_col, width=max(4, int(10 * shade)))

    # Dense radial needles angled forward toward twig tip
    n_pairs = int(blen / 6.0)
    for i in range(n_pairs):
        t = i / max(n_pairs - 1, 1)
        px = x0 + dx * t
        py = y0 + dy * t
        taper = 0.62 + 0.50 * math.sin(math.pi * (0.12 + 0.82 * t))
        for side in (-1.0, 1.0):
            # Two needles per side (lower darker + upper brighter)
            for layer in (0, 1):
                nl = needle_len * 1.18 * taper * float(rng.uniform(0.86, 1.18)) * (0.96 if layer == 0 else 0.84)
                n_ang = ang + side * float(rng.uniform(0.52, 1.08))
                ex = px + math.cos(n_ang) * nl
                ey = py + math.sin(n_ang) * nl
                base_g = float(rng.uniform(62, 86)) if layer == 0 else float(rng.uniform(76, 102))
                col = (
                    int(np.clip((base_g * 0.50 + rng.uniform(-5, 6)) * shade, 12, 160)),
                    int(np.clip((base_g + rng.uniform(-6, 8)) * shade, 18, 178)),
                    int(np.clip((base_g * 0.44 + rng.uniform(-4, 6)) * shade, 10, 120)),
                    255,
                )
                w = 8 if layer == 0 else 6
                draw.line([(px + nx * side * 2, py + ny * side * 2), (ex, ey)], fill=col, width=w)
                # Subtle waxy tip highlight
                if layer == 1 and rng.random() < 0.55:
                    tx = px + (ex - px) * 0.72
                    ty = py + (ey - py) * 0.72
                    tip = (min(175, col[0] + 18), min(195, col[1] + 22), min(135, col[2] + 12), 255)
                    draw.line([(tx, ty), (ex, ey)], fill=tip, width=4)


def generate_leaf_spruce() -> None:
    ss = 1024
    img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img, "RGBA")
    rng = np.random.default_rng(4309)

    # Central woody axis
    _draw_tapered_branch(draw, [(512, 990), (512, 740), (512, 460), (512, 150)], 20, 6, (72, 48, 34, 255))

    # Back darker layer of lateral spruce boughlets
    laterals = [
        (512, 870, 150, 740, 66, 0.72),
        (512, 870, 874, 740, 66, 0.72),
        (512, 760, 130, 580, 70, 0.78),
        (512, 760, 894, 580, 70, 0.78),
        (512, 640, 165, 445, 68, 0.85),
        (512, 640, 859, 445, 68, 0.85),
        (512, 520, 215, 325, 64, 0.90),
        (512, 520, 809, 325, 64, 0.90),
        (512, 405, 275, 215, 58, 0.96),
        (512, 405, 749, 215, 58, 0.96),
        (512, 305, 345, 130, 50, 1.00),
        (512, 305, 679, 130, 50, 1.00),
    ]
    for x0, y0, x1, y1, nlen, sh in laterals:
        _draw_spruce_branchlet(draw, x0, y0, x1, y1, nlen, rng, sh)
        # Sub-twigs sprouting off each main lateral for rich dense silhouette
        for f in (0.35, 0.65):
            sx = x0 + (x1 - x0) * f
            sy = y0 + (y1 - y0) * f
            ang = math.atan2(y1 - y0, x1 - x0)
            side = -1.0 if x1 < x0 else 1.0
            for sgn in (0.55, -0.50):
                sa = ang + sgn * side
                sl = math.hypot(x1 - x0, y1 - y0) * (0.44 - 0.12 * f)
                _draw_spruce_branchlet(
                    draw, sx, sy, sx + math.cos(sa) * sl, sy + math.sin(sa) * sl, nlen * 0.78, rng, sh * 1.04
                )

    # Central sunlit leader shoot
    _draw_spruce_branchlet(draw, 512, 920, 512, 95, 68, rng, 1.02)

    out = img.resize((512, 512), Image.Resampling.LANCZOS)
    arr = dilate_rgb_into_transparent(np.asarray(out, dtype=np.uint8))
    fill = float((arr[..., 3] > 128).mean())
    dst = OUT_TEX / "leaf_spruce.webp"
    save_webp_rgba(arr, dst, quality=92)
    print(f"  [LEAF] leaf_spruce.webp ({dst.stat().st_size // 1024} KB) alpha_fill={fill*100:.1f}%")


def generate_grass_tuft() -> None:
    ss = 512
    img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img, "RGBA")
    rng = np.random.default_rng(4411)

    n_blades = 132
    blades = []
    for i in range(n_blades):
        bx = float(rng.uniform(52, ss - 52))
        spread = (bx - ss * 0.5) / (ss * 0.5)
        height = float(rng.uniform(190, 445)) * (1.0 - 0.25 * abs(spread))
        lean = spread * float(rng.uniform(55, 130)) + float(rng.normal(0, 45))
        bw = float(rng.uniform(8, 17))
        dry = rng.random() < 0.16
        depth = float(rng.uniform(0.58, 1.06))
        blades.append((depth, bx, height, lean, bw, dry))

    blades.sort(key=lambda b: b[0])
    for depth, bx, h, lean, bw, dry in blades:
        segs = 14
        for s in range(segs):
            t0 = s / segs
            t1 = (s + 1) / segs
            tm = 0.5 * (t0 + t1)
            x0 = bx + lean * (t0 * t0)
            y0 = (ss - 2) - h * t0
            x1 = bx + lean * (t1 * t1)
            y1 = (ss - 2) - h * t1
            w0 = bw * (1.0 - t0) ** 0.92
            w1 = bw * (1.0 - t1) ** 0.92

            if dry:
                cr = int(np.clip((88 + 94 * tm) * depth, 20, 235))
                cg = int(np.clip((76 + 80 * tm) * depth, 20, 215))
                cb = int(np.clip((40 + 40 * tm) * depth, 14, 140))
            else:
                # Warm earthy shadow roots -> olive meadow mid -> sunlit sage tip
                cr = int(np.clip((48 + 74 * tm) * depth, 14, 210))
                cg = int(np.clip((56 + 84 * tm) * depth, 18, 225))
                cb = int(np.clip((26 + 34 * tm) * depth, 10, 140))

            poly = [
                (x0 - w0 * 0.5, y0),
                (x0 + w0 * 0.5, y0),
                (x1 + w1 * 0.5, y1),
                (x1 - w1 * 0.5, y1),
            ]
            draw.polygon(poly, fill=(cr, cg, cb, 255))

    out = img.resize((256, 256), Image.Resampling.LANCZOS)
    arr = dilate_rgb_into_transparent(np.asarray(out, dtype=np.uint8))
    fill = float((arr[..., 3] > 128).mean())
    dst = OUT_TEX / "grass_tuft.webp"
    save_webp_rgba(arr, dst, quality=92)
    print(f"  [LEAF] grass_tuft.webp ({dst.stat().st_size // 1024} KB) alpha_fill={fill*100:.1f}%")


# ---------------------------------------------------------------------------
# 4. Authored 8x8 Animated VFX Flipbooks (1024x1024, 128x128 cells)
# ---------------------------------------------------------------------------

def _cell_border_window(cell: int = 128, pad: float = 0.09) -> np.ndarray:
    """Zero outside [pad, 1-pad] so linear sampling never bleeds across 8x8 cells."""
    u = np.linspace(-1.0, 1.0, cell, dtype=np.float32)
    xx, yy = np.meshgrid(u, u)
    r = np.sqrt(xx * xx + yy * yy)
    rad_fade = np.clip((0.94 - r) / 0.24, 0.0, 1.0)
    rad_fade = rad_fade * rad_fade * (3.0 - 2.0 * rad_fade)
    edge = np.maximum(np.abs(xx), np.abs(yy))
    sq_fade = np.clip((1.0 - pad * 2.0 - edge) / 0.14, 0.0, 1.0)
    sq_fade = sq_fade * sq_fade * (3.0 - 2.0 * sq_fade)
    return rad_fade * sq_fade, xx, yy, r


def generate_vfx_smoke() -> None:
    cell, grid = 128, 8
    frames = grid * grid
    win, xx, yy, r = _cell_border_window(cell, pad=0.07)
    n_vol = periodic_fbm_3d_slice(cell, cell, frames, base_freq=3, octaves=5, seed=5101, gain=0.52)
    w_vol = periodic_fbm_3d_slice(cell, cell, frames, base_freq=2, octaves=3, seed=5199, gain=0.5)

    atlas = np.zeros((cell * grid, cell * grid, 4), dtype=np.uint8)
    for f in range(frames):
        t = f / (frames - 1)
        # Birth -> rapid billow -> slow drift -> dissipate
        radius = 0.24 + 0.56 * (t ** 0.55)
        cy = 0.18 - 0.30 * t
        # Domain-warped organic cauliflower billowing
        wx = xx + (w_vol[f] - 0.5) * (0.28 + 0.20 * t)
        wy = (yy - cy) + (np.roll(w_vol[f], 23, axis=0) - 0.5) * (0.28 + 0.20 * t)
        dist = np.sqrt(wx * wx + wy * wy)

        # Upward scrolling billow sampling
        shift_y = int(round(t * 28.0))
        fbm = np.roll(n_vol[f], -shift_y, axis=0)

        env = np.clip(1.0 - dist / radius, 0.0, 1.0)
        env = env ** 0.72
        # Punchy billowing cauliflower cloud with sharp sunlit lobes & clean eroding breakup
        threshold = 0.22 + 0.42 * (t ** 1.30)
        billow = np.clip((fbm - 0.24) / 0.52, 0.0, 1.0)
        raw_d = env * (0.42 + 1.15 * billow) - threshold * 0.48
        alpha = np.clip(raw_d * (3.6 - 1.1 * t), 0.0, 1.0)
        # Gentle fade-in and full fade-out at lifecycle ends
        life_fade = min(1.0, (t + 0.03) / 0.08) * np.clip((1.0 - t) / 0.20, 0.0, 1.0)
        alpha = alpha * life_fade * win

        # Volumetric top-warm / bottom-cool directional self-shadowing from density gradient
        dy_grad = np.roll(raw_d, 3, axis=0) - np.roll(raw_d, -3, axis=0)
        dx_grad = np.roll(raw_d, 3, axis=1) - np.roll(raw_d, -3, axis=1)
        top_bias = np.clip(0.50 - (yy - cy) * 0.65 + dy_grad * 2.2 - dx_grad * 0.9 + (billow - 0.5) * 0.35, 0.0, 1.0)

        # Late-afternoon sunlit cream-grey top, slate shadowed underside
        col_dark = np.array([46.0, 50.0, 58.0], dtype=np.float32)
        col_mid = np.array([132.0, 128.0, 122.0], dtype=np.float32)
        col_hi = np.array([236.0, 224.0, 206.0], dtype=np.float32)

        shade = top_bias * (1.0 - 0.20 * np.clip(alpha, 0.0, 1.0))
        rgb = np.where(
            shade[..., None] < 0.5,
            col_dark + (col_mid - col_dark) * (shade[..., None] * 2.0),
            col_mid + (col_hi - col_mid) * ((shade[..., None] - 0.5) * 2.0),
        )
        # Slight warm inner flash soot tint during first few birth frames
        if t < 0.16:
            flash = (1.0 - t / 0.16) * np.clip(1.0 - dist / (radius * 0.7), 0.0, 1.0)
            rgb += np.array([105.0, 56.0, 18.0], dtype=np.float32) * flash[..., None]

        rr, cc = divmod(f, grid)
        tile = np.zeros((cell, cell, 4), dtype=np.uint8)
        tile[..., :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
        tile[..., 3] = np.clip(alpha * 255.0, 0.0, 255.0).astype(np.uint8)
        atlas[rr * cell : (rr + 1) * cell, cc * cell : (cc + 1) * cell] = tile

    atlas = dilate_rgb_into_transparent(atlas, iterations=6)
    dst = OUT_TEX / "vfx_smoke_8x8.webp"
    save_webp_rgba(atlas, dst, quality=88)
    print(f"  [VFX]  vfx_smoke_8x8.webp ({dst.stat().st_size // 1024} KB)")


def generate_vfx_fire() -> None:
    cell, grid = 128, 8
    frames = grid * grid
    win, xx, yy, r = _cell_border_window(cell, pad=0.07)
    n_vol = periodic_fbm_3d_slice(cell, cell, frames, base_freq=4, octaves=5, seed=5203, gain=0.55)
    w_vol = periodic_fbm_3d_slice(cell, cell, frames, base_freq=2, octaves=3, seed=5297, gain=0.5)

    atlas = np.zeros((cell * grid, cell * grid, 4), dtype=np.uint8)
    for f in range(frames):
        t = f / (frames - 1)
        radius = 0.24 + 0.56 * (t ** 0.44)
        cy = 0.20 - 0.34 * t
        # Stretch slightly upward as flames rise
        wy_scale = 0.85 + 0.22 * t
        wx = xx + (w_vol[f] - 0.5) * (0.30 + 0.30 * t)
        wy = (yy - cy) * wy_scale + (np.roll(w_vol[f], 31, axis=1) - 0.5) * (0.24 + 0.26 * t)
        dist = np.sqrt(wx * wx + wy * wy)

        shift_y = int(round(t * 44.0))
        fbm = np.roll(n_vol[f], -shift_y, axis=0)
        tongues = np.clip((fbm - 0.22) / 0.56, 0.0, 1.0)

        env = np.clip(1.0 - dist / radius, 0.0, 1.0)
        density = env * (0.45 + 1.25 * tongues) - (0.16 + 0.36 * (t ** 1.22))
        alpha = np.clip(density * 3.8, 0.0, 1.0)
        life_fade = min(1.0, (t + 0.03) / 0.06) * np.clip((1.0 - t) / 0.20, 0.0, 1.0)
        alpha = alpha * life_fade * win

        # Physical heat field: blistering center core cooling rapidly into soot-wrapped orange tongues
        heat = np.clip(env * (1.36 - 1.12 * t) * (0.50 + 1.02 * tongues) - 0.12 * t, 0.0, 1.0)
        # Blackbody ramp: soot (0.0) -> dark crimson (0.24) -> fiery orange (0.58) -> bright yellow (0.82) -> white-hot (1.0)
        rgb = np.zeros((cell, cell, 3), dtype=np.float32)
        stops = [
            (0.00, np.array([28.0, 24.0, 23.0])),
            (0.28, np.array([58.0, 24.0, 16.0])),
            (0.46, np.array([212.0, 52.0, 12.0])),
            (0.66, np.array([255.0, 146.0, 20.0])),
            (0.84, np.array([255.0, 228.0, 96.0])),
            (1.00, np.array([255.0, 253.0, 232.0])),
        ]
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            m = (heat >= t0) & (heat <= t1)
            k = np.clip((heat - t0) / max(t1 - t0, 1e-6), 0.0, 1.0)
            rgb[m] = c0 + (c1 - c0) * k[m, None]

        rr, cc = divmod(f, grid)
        tile = np.zeros((cell, cell, 4), dtype=np.uint8)
        tile[..., :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
        tile[..., 3] = np.clip(alpha * 255.0, 0.0, 255.0).astype(np.uint8)
        atlas[rr * cell : (rr + 1) * cell, cc * cell : (cc + 1) * cell] = tile

    atlas = dilate_rgb_into_transparent(atlas, iterations=6)
    dst = OUT_TEX / "vfx_fire_8x8.webp"
    save_webp_rgba(atlas, dst, quality=90)
    print(f"  [VFX]  vfx_fire_8x8.webp ({dst.stat().st_size // 1024} KB)")


def generate_vfx_dust() -> None:
    cell, grid = 128, 8
    frames = grid * grid
    win, xx, yy, r = _cell_border_window(cell, pad=0.07)
    n_vol = periodic_fbm_3d_slice(cell, cell, frames, base_freq=3, octaves=5, seed=5309, gain=0.55)
    w_vol = periodic_fbm_3d_slice(cell, cell, frames, base_freq=2, octaves=3, seed=5381, gain=0.5)

    atlas = np.zeros((cell * grid, cell * grid, 4), dtype=np.uint8)
    for f in range(frames):
        t = f / (frames - 1)
        # Wide low-hugging ground splash puff that spreads outward & thins smoothly
        rx = 0.30 + 0.56 * (t ** 0.50)
        ry = 0.22 + 0.44 * (t ** 0.62)
        cy = 0.24 - 0.18 * t
        wx = xx + (w_vol[f] - 0.5) * (0.28 + 0.24 * t)
        wy = (yy - cy) + (np.roll(w_vol[f], 19, axis=0) - 0.5) * (0.20 + 0.18 * t)
        dist = np.sqrt((wx / rx) ** 2 + (wy / ry) ** 2)

        fbm = np.roll(n_vol[f], -int(round(t * 22)), axis=0)
        billow = np.clip((fbm - 0.24) / 0.52, 0.0, 1.0)
        env = np.clip(1.0 - dist, 0.0, 1.0) ** 0.78
        raw_d = env * (0.45 + 1.15 * billow) - 0.20 - 0.26 * t
        alpha = np.clip(raw_d * (3.0 - 0.9 * t), 0.0, 1.0)
        life_fade = min(1.0, (t + 0.02) / 0.10) * np.clip((1.0 - t) / 0.24, 0.0, 1.0)
        alpha = alpha * life_fade * win * 0.92

        dy_grad = np.roll(raw_d, 3, axis=0) - np.roll(raw_d, -3, axis=0)
        top_bias = np.clip(0.50 - (yy - cy) * 0.75 + dy_grad * 2.0 + (billow - 0.5) * 0.30, 0.0, 1.0)
        col_dark = np.array([86.0, 72.0, 54.0], dtype=np.float32)
        col_hi = np.array([214.0, 192.0, 154.0], dtype=np.float32)
        rgb = col_dark + (col_hi - col_dark) * top_bias[..., None]

        rr, cc = divmod(f, grid)
        tile = np.zeros((cell, cell, 4), dtype=np.uint8)
        tile[..., :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
        tile[..., 3] = np.clip(alpha * 255.0, 0.0, 255.0).astype(np.uint8)
        atlas[rr * cell : (rr + 1) * cell, cc * cell : (cc + 1) * cell] = tile

    atlas = dilate_rgb_into_transparent(atlas, iterations=6)
    dst = OUT_TEX / "vfx_dust_8x8.webp"
    save_webp_rgba(atlas, dst, quality=88)
    print(f"  [VFX]  vfx_dust_8x8.webp ({dst.stat().st_size // 1024} KB)")


# ---------------------------------------------------------------------------
# 5. 2x2 Battlefield Decal Atlas (1024x1024 RGBA, 512x512 per quadrant)
# ---------------------------------------------------------------------------

def _feather_ends(size: int = 512) -> np.ndarray:
    v = np.linspace(0.0, 1.0, size, dtype=np.float32)
    f = np.clip(np.minimum(v / 0.14, (1.0 - v) / 0.14), 0.0, 1.0)
    return (f * f * (3.0 - 2.0 * f))[:, None]


def _make_tank_track_decal(sz: int = 512) -> np.ndarray:
    """Top-left: tracked tank chevron rubber-pad tread mark with pressed mud edges."""
    img = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img, "RGBA")
    noise = periodic_fbm(sz, sz, base_freq=8, octaves=4, seed=6101)
    y_fade = _feather_ends(sz)

    # Outer pressed mud berms along both track shoulders
    arr = np.zeros((sz, sz, 4), dtype=np.float32)
    xx = np.linspace(-1.0, 1.0, sz, dtype=np.float32)[None, :]
    ax = np.abs(xx)

    # Subtle compressed dark mud base beneath tread strip
    band = np.clip((0.64 - ax) / 0.08, 0.0, 1.0)
    berm = np.exp(-((ax - 0.62) / 0.08) ** 2) * (0.55 + 0.45 * noise)
    arr[..., 0] = 48.0 * band + 72.0 * berm
    arr[..., 1] = 39.0 * band + 58.0 * berm
    arr[..., 2] = 28.0 * band + 42.0 * berm
    arr[..., 3] = np.clip(band * 115.0 + berm * 125.0, 0.0, 220.0)
    img = Image.fromarray(arr.astype(np.uint8), mode="RGBA")
    draw = ImageDraw.Draw(img, "RGBA")

    # Crisp dual chevron rubber track pads (12 links down the quadrant)
    links = 10
    pitch = sz / links
    cx = sz * 0.5
    for i in range(-1, links + 2):
        yc = i * pitch + pitch * 0.5
        # Steel link groove recess
        draw.rectangle((cx - 148, yc - 22, cx + 148, yc + 22), fill=(30, 24, 18, 95))
        # Left & right rubber chevron blocks angled forward
        for s in (-1, 1):
            poly = [
                (cx + s * 16, yc - 13),
                (cx + s * 134, yc + 6),
                (cx + s * 134, yc + 23),
                (cx + s * 16, yc + 4),
            ]
            draw.polygon(poly, fill=(26, 22, 18, 228))
            # Subtle sunlit rear pressed rim inside the mud imprint
            rim = [
                (cx + s * 16, yc - 18),
                (cx + s * 134, yc + 1),
                (cx + s * 134, yc + 5),
                (cx + s * 16, yc - 14),
            ]
            draw.polygon(rim, fill=(84, 68, 48, 130))

    # Slight center guide horn tooth slot impressions
    for i in range(-1, links + 2):
        yc = i * pitch + pitch * 0.5
        draw.rectangle((cx - 9, yc - 10, cx + 9, yc + 10), fill=(18, 14, 10, 200))

    out = np.asarray(img, dtype=np.float32)
    # Natural dirt breakup & feathered top/bottom ends
    out[..., 3] *= y_fade * (0.78 + 0.28 * noise)
    out[..., 3] = np.clip(out[..., 3], 0.0, 235.0)
    return dilate_rgb_into_transparent(out.astype(np.uint8), iterations=6)


def _make_tire_rut_decal(sz: int = 512) -> np.ndarray:
    """Top-right: wheeled military off-road lugged tire rut tread pattern."""
    noise = periodic_fbm(sz, sz, base_freq=8, octaves=4, seed=6203)
    y_fade = _feather_ends(sz)
    xx = np.linspace(-1.0, 1.0, sz, dtype=np.float32)[None, :]
    ax = np.abs(xx)

    arr = np.zeros((sz, sz, 4), dtype=np.float32)
    band = np.clip((0.46 - ax) / 0.10, 0.0, 1.0)
    berm = np.exp(-((ax - 0.45) / 0.08) ** 2) * (0.60 + 0.40 * noise)
    arr[..., 0] = 52.0 * band + 78.0 * berm
    arr[..., 1] = 42.0 * band + 62.0 * berm
    arr[..., 2] = 30.0 * band + 44.0 * berm
    arr[..., 3] = np.clip(band * 115.0 + berm * 120.0, 0.0, 215.0)
    img = Image.fromarray(arr.astype(np.uint8), mode="RGBA")
    draw = ImageDraw.Draw(img, "RGBA")

    cx = sz * 0.5
    # Alternating military off-road chevron lugs (staggered L/R)
    lugs = 14
    pitch = sz / lugs
    for i in range(-1, lugs + 2):
        yc = i * pitch
        # Left lug
        p_l = [
            (cx - 10, yc + 2),
            (cx - 104, yc - 14),
            (cx - 104, yc + 2),
            (cx - 10, yc + 18),
        ]
        draw.polygon(p_l, fill=(28, 22, 16, 222))
        # Right staggered lug
        yr = yc + pitch * 0.5
        p_r = [
            (cx + 10, yr + 2),
            (cx + 104, yr - 14),
            (cx + 104, yr + 2),
            (cx + 10, yr + 18),
        ]
        draw.polygon(p_r, fill=(28, 22, 16, 222))
        # Outer shoulder block ticks
        draw.rectangle((cx - 118, yc - 10, cx - 102, yc + 8), fill=(36, 29, 21, 185))
        draw.rectangle((cx + 102, yr - 10, cx + 118, yr + 8), fill=(36, 29, 21, 185))

    out = np.asarray(img, dtype=np.float32)
    out[..., 3] *= y_fade * (0.76 + 0.30 * noise)
    out[..., 3] = np.clip(out[..., 3], 0.0, 230.0)
    return dilate_rgb_into_transparent(out.astype(np.uint8), iterations=6)


def _make_scorch_decal(sz: int = 512) -> np.ndarray:
    """Bottom-left: autocannon / HE blast scorch star with radial soot streaks."""
    u = np.linspace(-1.0, 1.0, sz, dtype=np.float32)
    xx, yy = np.meshgrid(u, u)
    r = np.sqrt(xx * xx + yy * yy) + 1e-6
    ang = np.arctan2(yy, xx)
    noise = periodic_fbm(sz, sz, base_freq=6, octaves=5, seed=6307)
    fine = periodic_fbm(sz, sz, base_freq=20, octaves=3, seed=6319)

    # Angular ray streaks (multi-frequency radial soot starburst)
    rays = (
        0.50
        + 0.25 * np.sin(ang * 13.0 + noise * 3.5)
        + 0.15 * np.sin(ang * 29.0 - fine * 4.2)
        + 0.12 * np.cos(ang * 7.0 + 1.4)
    )
    rays = np.clip(rays, 0.0, 1.0)
    reach = 0.42 + 0.48 * rays * (0.65 + 0.45 * noise)
    star = np.clip((reach - r) / 0.34, 0.0, 1.0)
    core = np.clip((0.36 - r) / 0.24, 0.0, 1.0)
    # Hard feathered circular safety rim
    safety = np.clip((0.92 - r) / 0.18, 0.0, 1.0)

    alpha = np.clip((star * 0.85 + core * 0.55) * (0.72 + 0.40 * fine) * safety, 0.0, 0.96)
    # Warm ash/rust tint near pitted center -> pure charcoal soot streaks
    rgb = np.zeros((sz, sz, 3), dtype=np.float32)
    ash = np.clip((0.28 - r) / 0.22, 0.0, 1.0) * fine
    rgb[..., 0] = 22.0 + 42.0 * ash + 18.0 * (1.0 - star) * noise
    rgb[..., 1] = 20.0 + 30.0 * ash + 14.0 * (1.0 - star) * noise
    rgb[..., 2] = 19.0 + 20.0 * ash + 10.0 * (1.0 - star) * noise

    out = np.zeros((sz, sz, 4), dtype=np.uint8)
    out[..., :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
    out[..., 3] = np.clip(alpha * 255.0, 0.0, 255.0).astype(np.uint8)
    return dilate_rgb_into_transparent(out, iterations=6)


def _make_crater_decal(sz: int = 512) -> np.ndarray:
    """Bottom-right: heavy artillery crater with charred pit, ejecta rays, and rim shading."""
    u = np.linspace(-1.0, 1.0, sz, dtype=np.float32)
    xx, yy = np.meshgrid(u, u)
    r = np.sqrt(xx * xx + yy * yy) + 1e-6
    ang = np.arctan2(yy, xx)
    noise = periodic_fbm(sz, sz, base_freq=5, octaves=5, seed=6401)
    fine = periodic_fbm(sz, sz, base_freq=18, octaves=3, seed=6421)

    # Organic wobble on crater bowl radius
    r_wob = r + (noise - 0.5) * 0.14
    bowl_r = 0.42
    rim_r = 0.52

    # Height profile of crater (negative inside bowl, positive raised dirt lip at rim_r)
    bowl_h = -np.clip((bowl_r - r_wob) / bowl_r, 0.0, 1.0) ** 1.35 * 0.85
    rim_h = np.exp(-((r_wob - rim_r) / 0.11) ** 2) * (0.48 + 0.35 * fine)
    ejecta_rays = np.clip(0.42 + 0.36 * np.sin(ang * 11.0 + noise * 4.0) + 0.28 * np.sin(ang * 23.0 - fine * 3.0), 0.0, 1.0)
    ejecta = np.clip((0.88 - r_wob) / 0.42, 0.0, 1.0) * ejecta_rays * np.clip((r_wob - 0.36) / 0.14, 0.0, 1.0)
    height = bowl_h + rim_h + ejecta * 0.12

    # Bake directional late-afternoon shading from upper-left sun (-0.65, -0.65)
    hx = np.roll(height, 2, axis=1) - np.roll(height, -2, axis=1)
    hy = np.roll(height, 2, axis=0) - np.roll(height, -2, axis=0)
    nx, ny, nz = -hx * 9.0, -hy * 9.0, np.ones_like(height)
    nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
    ndotl = np.clip((nx * -0.62 + ny * -0.58 + nz * 0.53) / nlen, 0.0, 1.0)

    # Color zones: charred bottom -> exposed wet dark loam -> dry tan thrown rim -> feathered dirt ejecta
    char_m = np.clip((0.28 - r_wob) / 0.22, 0.0, 1.0)
    soil_col = np.stack([
        86.0 + 46.0 * fine,
        68.0 + 34.0 * fine,
        46.0 + 22.0 * fine,
    ], axis=-1)
    rim_col = np.stack([
        118.0 + 42.0 * fine,
        94.0 + 32.0 * fine,
        64.0 + 22.0 * fine,
    ], axis=-1)
    char_col = np.stack([
        26.0 + 18.0 * fine,
        23.0 + 14.0 * fine,
        20.0 + 12.0 * fine,
    ], axis=-1)

    rgb = soil_col * (1.0 - np.clip(rim_h * 1.3, 0.0, 1.0))[..., None] + rim_col * np.clip(rim_h * 1.3, 0.0, 1.0)[..., None]
    rgb = rgb * (1.0 - char_m[..., None] * 0.85) + char_col * (char_m[..., None] * 0.85)
    # Apply subtle baked directional rim highlight/inner shadow
    shade = 0.58 + 0.72 * ndotl
    rgb *= shade[..., None]

    # Alpha covers full bowl + rim + irregular radial ejecta splats, feathered before cell border
    safety = np.clip((0.94 - r) / 0.14, 0.0, 1.0)
    core_a = np.clip((0.60 - r_wob) / 0.16, 0.0, 1.0)
    alpha = np.clip((core_a + ejecta * 0.82 * (0.65 + 0.45 * fine)) * safety, 0.0, 0.98)

    out = np.zeros((sz, sz, 4), dtype=np.uint8)
    out[..., :3] = np.clip(rgb, 0.0, 255.0).astype(np.uint8)
    out[..., 3] = np.clip(alpha * 255.0, 0.0, 255.0).astype(np.uint8)
    return dilate_rgb_into_transparent(out, iterations=6)


def generate_decal_atlas() -> None:
    atlas = np.zeros((1024, 1024, 4), dtype=np.uint8)
    atlas[0:512, 0:512] = _make_tank_track_decal(512)
    atlas[0:512, 512:1024] = _make_tire_rut_decal(512)
    atlas[512:1024, 0:512] = _make_scorch_decal(512)
    atlas[512:1024, 512:1024] = _make_crater_decal(512)
    dst = OUT_TEX / "decals_battlefield.webp"
    save_webp_rgba(atlas, dst, quality=90)
    print(f"  [DECAL] decals_battlefield.webp ({dst.stat().st_size // 1024} KB)")


def cleanup_legacy_textures() -> None:
    """Removes superseded AI-generated .jpg/.png textures once all replacements exist."""
    legacy = [
        "ground_grass_mud.jpg",
        "ground_field.jpg",
        "ground_forest.jpg",
        "ground_gravel.jpg",
        "road_asphalt.jpg",
        "cobblestone.jpg",
        "wall_brick.jpg",
        "wall_eastern.jpg",
        "wall_timber.jpg",
        "roof_tiles.jpg",
        "leaf_oak.png",
        "leaf_birch.png",
        "leaf_spruce.png",
        "grass_tuft.png",
    ]
    removed = 0
    for fn in legacy:
        p = OUT_TEX / fn
        if p.exists():
            p.unlink()
            removed += 1
    print(f"=== Cleaned {removed} legacy AI textures ===")


def main() -> None:
    OUT_TEX.mkdir(parents=True, exist_ok=True)
    fetch_pbr_sets()
    fetch_hdri()
    print("=== Generating Sky Cloud Shadow Mask, Foliage, VFX Flipbooks & Decals ===")
    generate_cloud_shadow_mask()
    generate_leaf_oak()
    generate_leaf_birch()
    generate_leaf_spruce()
    generate_grass_tuft()
    generate_vfx_smoke()
    generate_vfx_fire()
    generate_vfx_dust()
    generate_decal_atlas()
    cleanup_legacy_textures()

    total_bytes = sum(p.stat().st_size for p in OUT_TEX.iterdir() if p.is_file())
    print(f"=== DONE! Total src/assets/textures/ size: {total_bytes / (1024 * 1024):.2f} MB ===")


if __name__ == "__main__":
    main()
