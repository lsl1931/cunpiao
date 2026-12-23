#!/usr/bin/env python3
"""Turn the uploaded character artwork into site-ready nocturnal assets.

Original uploads are never modified:
- art-incoming/butterfly-character.png: chibi full-body illustration (hero/main).
- art-incoming/cuowen-avatar-source.jpg: portrait used for round avatars.

Runtime images:
- butterfly-main.webp/png: trimmed full-body illustration for hero sections.
- butterfly-avatar.webp/png: circular crop of the portrait with crimson/gold rings.
- public/favicon.png: the same circle at browser-icon sizes.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
MAIN_SOURCE = ROOT / "art-incoming" / "butterfly-character.png"
AVATAR_SOURCE = ROOT / "art-incoming" / "cuowen-avatar-source.jpg"
OUTPUT = ROOT / "sites" / "cuowen" / "public" / "assets" / "stickers"
FAVICON = ROOT / "sites" / "cuowen" / "public" / "favicon.png"


def clean_alpha(image: Image.Image) -> Image.Image:
    """Remove faint alpha dust while preserving the character's real edges."""
    array = np.array(image.convert("RGBA"))
    dust = array[:, :, 3] <= 4
    array[dust] = 0
    return Image.fromarray(array, "RGBA")


def build_main(clean: Image.Image) -> None:
    box = clean.getchannel("A").getbbox()
    if box is None:
        raise RuntimeError("角色主图没有可见内容")
    left, top, right, bottom = box
    padding = 22
    crop = (
        max(0, left - padding),
        max(0, top - padding),
        min(clean.width, right + padding),
        min(clean.height, bottom + padding),
    )
    main = clean.crop(crop)
    main.save(OUTPUT / "butterfly-main.webp", "WEBP", quality=95, method=6, alpha_quality=100)
    main.save(OUTPUT / "butterfly-main.png", "PNG", optimize=True)
    print(f"角色主视觉: {main.size[0]}×{main.size[1]} → {OUTPUT / 'butterfly-main.webp'}")


def build_avatar() -> None:
    """Circular crop of the uploaded face portrait with crimson/gold rings."""
    size = 512
    ss = 2
    big = size * ss

    # Focus on the face and purple eye; keep the collar and tassels visible.
    portrait = Image.open(AVATAR_SOURCE).convert("RGB").crop((170, 90, 1370, 1290))
    portrait = portrait.resize((big, big), Image.Resampling.LANCZOS).convert("RGBA")
    clip = Image.new("L", (big, big), 0)
    ImageDraw.Draw(clip).ellipse((8 * ss, 8 * ss, big - 9 * ss, big - 9 * ss), fill=255)
    portrait.putalpha(clip)

    draw = ImageDraw.Draw(portrait)
    draw.ellipse((8 * ss, 8 * ss, big - 9 * ss, big - 9 * ss), outline=(220, 38, 82, 255), width=7 * ss)
    draw.ellipse((20 * ss, 20 * ss, big - 21 * ss, big - 21 * ss), outline=(225, 179, 104, 205), width=1 * ss)

    avatar = portrait.resize((size, size), Image.Resampling.LANCZOS)
    avatar.save(OUTPUT / "butterfly-avatar.webp", "WEBP", quality=94, method=6, alpha_quality=100)
    avatar.save(OUTPUT / "butterfly-avatar.png", "PNG", optimize=True)
    favicon = avatar.resize((192, 192), Image.Resampling.LANCZOS)
    favicon.save(FAVICON, "PNG", optimize=True)
    print(f"圆形头像: {avatar.size[0]}×{avatar.size[1]}；favicon: {favicon.size[0]}×{favicon.size[1]}")


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    clean = clean_alpha(Image.open(MAIN_SOURCE))
    build_main(clean)
    build_avatar()


if __name__ == "__main__":
    main()
