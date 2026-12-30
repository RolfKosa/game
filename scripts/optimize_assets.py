#!/usr/bin/env python3
"""
Optimizes fal.ai raw images & GLB 3D models into compact, offline/file://-ready assets:
- Makes 5 terrain/architecture textures perfectly seamless 512x512 JPEGs (half-shift radial blend)
- Resizes 8 unit portraits to crisp 128x128 JPEGs
- Re-packs GLB binary chunks with embedded textures downscaled to 512x512 JPEG (q=76)
"""
import io
import json
import os
import struct
import sys
import math
from pathlib import Path
from PIL import Image, ImageChops, ImageFilter, ImageStat

ROOT = str(Path(__file__).resolve().parent.parent)
RAW_TEX = os.path.join(ROOT, "scripts/_raw/textures")
RAW_PORT = os.path.join(ROOT, "scripts/_raw/portraits")
RAW_MOD = os.path.join(ROOT, "scripts/_raw/models")

OUT_TEX = os.path.join(ROOT, "src/assets/textures")
OUT_PORT = os.path.join(ROOT, "src/assets/portraits")
OUT_MOD = os.path.join(ROOT, "src/assets/models")

for d in (OUT_TEX, OUT_PORT, OUT_MOD):
    os.makedirs(d, exist_ok=True)


def equalize_illumination(img: Image.Image, strength: float = 0.72, radius: int = 48) -> Image.Image:
    """High-pass illumination flattening so macro shadows/bright spots don't betray tiling."""
    blurred = img.filter(ImageFilter.GaussianBlur(radius=radius))
    mean = ImageStat.Stat(img).mean
    src_px = img.load()
    blr_px = blurred.load()
    out = Image.new("RGB", img.size)
    out_px = out.load()
    w, h = img.size
    m0, m1, m2 = mean[0], mean[1], mean[2]
    for y in range(h):
        for x in range(w):
            sr, sg, sb = src_px[x, y]
            br, bg, bb = blr_px[x, y]
            r = int(max(0, min(255, sr - strength * (br - m0))))
            g = int(max(0, min(255, sg - strength * (bg - m1))))
            b = int(max(0, min(255, sb - strength * (bb - m2))))
            out_px[x, y] = (r, g, b)
    return out


def _blend_axis_vp(img: Image.Image, axis: str, band_inner: float = 0.25, band_outer: float = 0.45) -> Image.Image:
    """Exact 1D seamless wrap along 'x' or 'y' with variance-preserving contrast in the blend band.
    The original edge sits at index 0/N (mask=0 -> pure shifted), and the shifted seam sits at N/2
    (mask=1 -> pure original), so zero hard seams can ever remain anywhere on the tile."""
    w, h = img.size
    shifted = ImageChops.offset(img, w // 2 if axis == "x" else 0, h // 2 if axis == "y" else 0)
    mean = ImageStat.Stat(img).mean
    m0, m1, m2 = mean[0], mean[1], mean[2]
    src_px = img.load()
    sh_px = shifted.load()
    out = Image.new("RGB", (w, h))
    out_px = out.load()

    n = w if axis == "x" else h
    half = n * 0.5
    weights = []
    inv_norms = []
    for i in range(n):
        d = abs(i - half) / half  # 0 at center, 1 at edge
        if d <= band_inner:
            wt = 1.0
        elif d >= band_outer:
            wt = 0.0
        else:
            t = (d - band_inner) / (band_outer - band_inner)
            wt = 0.5 + 0.5 * math.cos(math.pi * t)
        weights.append(wt)
        inv_norms.append(1.0 / math.sqrt(wt * wt + (1.0 - wt) * (1.0 - wt)))

    for y in range(h):
        for x in range(w):
            idx = x if axis == "x" else y
            wt = weights[idx]
            if wt >= 0.9999:
                out_px[x, y] = src_px[x, y]
            elif wt <= 0.0001:
                out_px[x, y] = sh_px[x, y]
            else:
                ar, ag, ab = src_px[x, y]
                br, bg, bb = sh_px[x, y]
                inv = inv_norms[idx]
                ow = 1.0 - wt
                r = int(max(0, min(255, round(((ar - m0) * wt + (br - m0) * ow) * inv + m0))))
                g = int(max(0, min(255, round(((ag - m1) * wt + (bg - m1) * ow) * inv + m1))))
                b = int(max(0, min(255, round(((ab - m2) * wt + (bb - m2) * ow) * inv + m2))))
                out_px[x, y] = (r, g, b)
    return out


def make_seamless_512(src_path: str, dst_path: str) -> None:
    base_name = os.path.basename(dst_path)
    raw = Image.open(src_path).convert("RGB")
    rw, rh = raw.size
    is_roof = "roof" in base_name

    # Crop central region to discard any AI-generated frame vignettes/edge stains
    crop_frac = 0.88 if is_roof else 0.78
    cw = int(rw * crop_frac)
    ch = int(rh * crop_frac)
    left = (rw - cw) // 2
    top = (rh - ch) // 2
    img = raw.crop((left, top, left + cw, top + ch)).resize((512, 512), Image.Resampling.LANCZOS)

    # Flatten low-frequency illumination gradients across the tile
    img = equalize_illumination(img, strength=0.62 if is_roof else 0.82, radius=44)

    # Two-pass exact wrap: X first, then Y (zero exposed cross seams!)
    if is_roof:
        tile_x = _blend_axis_vp(img, "x", band_inner=0.62, band_outer=0.92)
        seamless = _blend_axis_vp(tile_x, "y", band_inner=0.76, band_outer=0.95)
    else:
        tile_x = _blend_axis_vp(img, "x", band_inner=0.22, band_outer=0.78)
        seamless = _blend_axis_vp(tile_x, "y", band_inner=0.22, band_outer=0.78)

    seamless.save(dst_path, "JPEG", quality=84, optimize=True)
    print(f"[TEX]  {base_name}: {os.path.getsize(dst_path) // 1024} KB")


def optimize_portrait(src_path: str, dst_path: str) -> None:
    img = Image.open(src_path).convert("RGB")
    w, h = img.size
    m = min(w, h)
    left = (w - m) // 2
    top = (h - m) // 2
    img = img.crop((left, top, left + m, top + m)).resize((128, 128), Image.Resampling.LANCZOS)
    img.save(dst_path, "JPEG", quality=82, optimize=True)
    print(f"[PORT] {os.path.basename(dst_path)}: {os.path.getsize(dst_path) // 1024} KB")


def align4(b: bytes, pad: bytes = b"\x00") -> bytes:
    rem = len(b) % 4
    return b if rem == 0 else b + pad * (4 - rem)


def optimize_glb(src_path: str, dst_path: str, max_tex: int = 1024, jpeg_q: int = 90) -> None:
    with open(src_path, "rb") as f:
        data = f.read()

    if len(data) < 20 or data[:4] != b"glTF":
        print(f"[SKIP] Invalid GLB magic: {src_path}")
        return

    magic, version, total_len = struct.unpack_from("<4sII", data, 0)
    off = 12
    json_chunk = None
    bin_chunk = b""

    while off < len(data):
        chunk_len, chunk_type = struct.unpack_from("<I4s", data, off)
        off += 8
        chunk_data = data[off : off + chunk_len]
        off += chunk_len
        if chunk_type == b"JSON":
            json_chunk = json.loads(chunk_data.decode("utf-8"))
        elif chunk_type == b"BIN\x00":
            bin_chunk = chunk_data

    if json_chunk is None or not bin_chunk:
        with open(dst_path, "wb") as f:
            f.write(data)
        print(f"[GLB]  copied raw {os.path.basename(dst_path)}: {len(data) // 1024} KB")
        return

    images = json_chunk.get("images", [])
    textures = json_chunk.get("textures", [])
    materials = json_chunk.get("materials", [])
    buffer_views = json_chunk.get("bufferViews", [])
    image_bv_indices = {im["bufferView"] for im in images if "bufferView" in im}

    def _tex_source(tex_info) -> int | None:
        if not isinstance(tex_info, dict) or "index" not in tex_info:
            return None
        ti = tex_info["index"]
        if 0 <= ti < len(textures):
            return textures[ti].get("source")
        return None

    # Classify non-color linear data images (MUST remain lossless PNG — NEVER JPEG!)
    normal_img_indices = set()
    data_img_indices = set()
    for mat in materials:
        n_src = _tex_source(mat.get("normalTexture"))
        if n_src is not None:
            normal_img_indices.add(n_src)
            data_img_indices.add(n_src)
        occ_src = _tex_source(mat.get("occlusionTexture"))
        if occ_src is not None:
            data_img_indices.add(occ_src)
        pbr = mat.get("pbrMetallicRoughness") or {}
        mr_src = _tex_source(pbr.get("metallicRoughnessTexture"))
        if mr_src is not None:
            data_img_indices.add(mr_src)

    # Rebuild BIN buffer preserving lossless PNG for normal/ORM/occlusion maps
    new_bin = bytearray()
    bv_remap = {}
    color_q = max(90, jpeg_q)
    for i, bv in enumerate(buffer_views):
        bv_off = bv.get("byteOffset", 0)
        bv_len = bv.get("byteLength", 0)
        raw_bytes = bin_chunk[bv_off : bv_off + bv_len]

        if i in image_bv_indices:
            matching_img_indices = [idx for idx, im in enumerate(images) if im.get("bufferView") == i]
            matching_imgs = [images[idx] for idx in matching_img_indices]
            is_normal = any(idx in normal_img_indices for idx in matching_img_indices)
            is_data = any(idx in data_img_indices for idx in matching_img_indices)
            try:
                im = Image.open(io.BytesIO(raw_bytes))
                w, h = im.size
                needs_resize = w > max_tex or h > max_tex
                has_alpha = im.mode in ("RGBA", "LA") or ("transparency" in im.info)
                buf = io.BytesIO()

                if is_data:
                    # STRICT RULE: normal / metallicRoughness / occlusion MUST stay lossless PNG
                    if needs_resize:
                        im = im.convert("RGB")
                        im.thumbnail((max_tex, max_tex), Image.Resampling.LANCZOS)
                        if is_normal:
                            import numpy as np
                            arr = (np.asarray(im, dtype=np.float32) / 255.0) * 2.0 - 1.0
                            arr[..., 2] = np.maximum(arr[..., 2], 0.05)
                            norm = np.linalg.norm(arr, axis=-1, keepdims=True)
                            arr = np.clip(((arr / np.maximum(norm, 1e-6)) * 0.5 + 0.5) * 255.0, 0.0, 255.0)
                            im = Image.fromarray(arr.astype(np.uint8), mode="RGB")
                    elif im.mode not in ("RGB", "RGBA", "L"):
                        im = im.convert("RGB")
                    im.save(buf, "PNG", optimize=True, compress_level=9)
                    mime = "image/png"
                    new_bytes = buf.getvalue()
                    orig_mime = matching_imgs[0].get("mimeType", "") if matching_imgs else ""
                    # Always replace if resizing, converting away from JPEG/non-PNG, or smaller PNG
                    if needs_resize or orig_mime != "image/png" or len(new_bytes) < len(raw_bytes):
                        raw_bytes = new_bytes
                        for m_im in matching_imgs:
                            m_im["mimeType"] = mime
                else:
                    if needs_resize:
                        im.thumbnail((max_tex, max_tex), Image.Resampling.LANCZOS)
                    if has_alpha:
                        im_rgba = im.convert("RGBA")
                        extrema = im_rgba.getextrema()
                        if extrema[3][0] < 245:
                            im_rgba.save(buf, "PNG", optimize=True)
                            mime = "image/png"
                        else:
                            im_rgba.convert("RGB").save(buf, "JPEG", quality=color_q, optimize=True)
                            mime = "image/jpeg"
                    else:
                        im.convert("RGB").save(buf, "JPEG", quality=color_q, optimize=True)
                        mime = "image/jpeg"
                    new_bytes = buf.getvalue()
                    if needs_resize or len(new_bytes) < len(raw_bytes):
                        raw_bytes = new_bytes
                        for m_im in matching_imgs:
                            m_im["mimeType"] = mime
            except Exception as e:
                print(f"  warn image bv {i} in {os.path.basename(src_path)}: {e}")

        # 4-byte align each bufferView inside BIN
        while len(new_bin) % 4 != 0:
            new_bin.append(0)
        bv_remap[i] = (len(new_bin), len(raw_bytes))
        new_bin.extend(raw_bytes)

    for i, bv in enumerate(buffer_views):
        new_off, new_len = bv_remap[i]
        bv["byteOffset"] = new_off
        bv["byteLength"] = new_len

    new_bin_bytes = align4(bytes(new_bin), b"\x00")
    if json_chunk.get("buffers"):
        json_chunk["buffers"][0]["byteLength"] = len(new_bin_bytes)

    json_bytes = align4(json.dumps(json_chunk, separators=(",", ":")).encode("utf-8"), b" ")
    new_total = 12 + 8 + len(json_bytes) + 8 + len(new_bin_bytes)

    out = bytearray()
    out.extend(struct.pack("<4sII", b"glTF", 2, new_total))
    out.extend(struct.pack("<I4s", len(json_bytes), b"JSON"))
    out.extend(json_bytes)
    out.extend(struct.pack("<I4s", len(new_bin_bytes), b"BIN\x00"))
    out.extend(new_bin_bytes)

    with open(dst_path, "wb") as f:
        f.write(out)

    before_kb = len(data) // 1024
    after_kb = len(out) // 1024
    print(f"[GLB]  {os.path.basename(dst_path)}: {before_kb} KB -> {after_kb} KB")


def main() -> None:
    args = sys.argv[1:]
    textures_only = "--textures-only" in args
    props_only = "--props-only" in args
    prop_names = {"wrecked_car.glb", "field_generator.glb", "farm_tractor.glb"}

    if not props_only and os.path.isdir(RAW_TEX):
        for fn in sorted(os.listdir(RAW_TEX)):
            if fn.endswith((".jpg", ".jpeg", ".png")):
                base = os.path.splitext(fn)[0]
                make_seamless_512(os.path.join(RAW_TEX, fn), os.path.join(OUT_TEX, f"{base}.jpg"))

    if textures_only:
        return

    if not props_only and os.path.isdir(RAW_PORT):
        for fn in sorted(os.listdir(RAW_PORT)):
            if fn.endswith((".jpg", ".jpeg", ".png")):
                base = os.path.splitext(fn)[0]
                optimize_portrait(os.path.join(RAW_PORT, fn), os.path.join(OUT_PORT, f"{base}.jpg"))

    if os.path.isdir(RAW_MOD):
        for fn in sorted(os.listdir(RAW_MOD)):
            if not fn.endswith(".glb"):
                continue
            if props_only and fn not in prop_names:
                continue
            optimize_glb(os.path.join(RAW_MOD, fn), os.path.join(OUT_MOD, fn), max_tex=1024, jpeg_q=90)


if __name__ == "__main__":
    main()
