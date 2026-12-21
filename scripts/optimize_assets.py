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
from pathlib import Path
from PIL import Image, ImageChops

ROOT = str(Path(__file__).resolve().parent.parent)
RAW_TEX = os.path.join(ROOT, "scripts/_raw/textures")
RAW_PORT = os.path.join(ROOT, "scripts/_raw/portraits")
RAW_MOD = os.path.join(ROOT, "scripts/_raw/models")

OUT_TEX = os.path.join(ROOT, "src/assets/textures")
OUT_PORT = os.path.join(ROOT, "src/assets/portraits")
OUT_MOD = os.path.join(ROOT, "src/assets/models")

for d in (OUT_TEX, OUT_PORT, OUT_MOD):
    os.makedirs(d, exist_ok=True)


def make_seamless_512(src_path: str, dst_path: str) -> None:
    img = Image.open(src_path).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
    # Offset by half width/height so original seams sit at the center, then feather-blend with original
    shifted = ImageChops.offset(img, 256, 256)
    mask = Image.new("L", (512, 512), 0)
    mp = mask.load()
    for y in range(512):
        dy = abs(y - 256) / 256.0  # 0 at center, 1 at edge
        wy = max(0.0, min(1.0, (1.0 - dy) * 3.0))
        for x in range(512):
            dx = abs(x - 256) / 256.0
            wx = max(0.0, min(1.0, (1.0 - dx) * 3.0))
            w = wx * wy
            # Smoothstep
            w = w * w * (3.0 - 2.0 * w)
            mp[x, y] = int(w * 255)
    seamless = Image.composite(img, shifted, mask)
    seamless.save(dst_path, "JPEG", quality=80, optimize=True)
    print(f"[TEX]  {os.path.basename(dst_path)}: {os.path.getsize(dst_path) // 1024} KB")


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


def optimize_glb(src_path: str, dst_path: str, max_tex: int = 512, jpeg_q: int = 74) -> None:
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
    buffer_views = json_chunk.get("bufferViews", [])
    image_bv_indices = {im["bufferView"] for im in images if "bufferView" in im}

    # Rebuild BIN buffer replacing embedded image bytes with downscaled JPEG while preserving every other view
    new_bin = bytearray()
    bv_remap = {}
    for i, bv in enumerate(buffer_views):
        bv_off = bv.get("byteOffset", 0)
        bv_len = bv.get("byteLength", 0)
        raw_bytes = bin_chunk[bv_off : bv_off + bv_len]

        if i in image_bv_indices:
            # Find referencing image object(s)
            matching_imgs = [im for im in images if im.get("bufferView") == i]
            try:
                im = Image.open(io.BytesIO(raw_bytes))
                has_alpha = im.mode in ("RGBA", "LA") or ("transparency" in im.info)
                im.thumbnail((max_tex, max_tex), Image.Resampling.LANCZOS)
                buf = io.BytesIO()
                if has_alpha:
                    im_rgba = im.convert("RGBA")
                    # Check if actually transparent
                    extrema = im_rgba.getextrema()
                    if extrema[3][0] < 245:
                        im_rgba.save(buf, "PNG", optimize=True)
                        mime = "image/png"
                    else:
                        im_rgba.convert("RGB").save(buf, "JPEG", quality=jpeg_q, optimize=True)
                        mime = "image/jpeg"
                else:
                    im.convert("RGB").save(buf, "JPEG", quality=jpeg_q, optimize=True)
                    mime = "image/jpeg"
                new_bytes = buf.getvalue()
                if len(new_bytes) < len(raw_bytes):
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
    if os.path.isdir(RAW_TEX):
        for fn in sorted(os.listdir(RAW_TEX)):
            if fn.endswith((".jpg", ".jpeg", ".png")):
                base = os.path.splitext(fn)[0]
                make_seamless_512(os.path.join(RAW_TEX, fn), os.path.join(OUT_TEX, f"{base}.jpg"))

    if os.path.isdir(RAW_PORT):
        for fn in sorted(os.listdir(RAW_PORT)):
            if fn.endswith((".jpg", ".jpeg", ".png")):
                base = os.path.splitext(fn)[0]
                optimize_portrait(os.path.join(RAW_PORT, fn), os.path.join(OUT_PORT, f"{base}.jpg"))

    if os.path.isdir(RAW_MOD):
        for fn in sorted(os.listdir(RAW_MOD)):
            if fn.endswith(".glb"):
                optimize_glb(os.path.join(RAW_MOD, fn), os.path.join(OUT_MOD, fn), max_tex=512, jpeg_q=72)


if __name__ == "__main__":
    main()
