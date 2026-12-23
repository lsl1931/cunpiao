#!/usr/bin/env python3
"""Turn the user's 1024px transparent mascot into lightweight site assets.

The original file in art-incoming/ is never modified. Runtime images live in
public/assets/stickers/ and are used everywhere for the brand and mascot.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "art-incoming" / "mascot-main.png"
OUTPUT = ROOT / "sites" / "lin-haoming" / "public" / "assets" / "stickers"
FAVICON = ROOT / "sites" / "lin-haoming" / "public" / "favicon.png"


def remove_alpha_dust(image: Image.Image) -> Image.Image:
    """Drop invisible compression dust in the transparent canvas."""
    array = np.array(image.convert("RGBA"))
    alpha = array[:, :, 3]
    dust = alpha <= 4
    array[dust] = 0
    return Image.fromarray(array, "RGBA")


def build_main(clean: Image.Image) -> None:
    # Trim empty canvas but leave a comfortable transparent margin around the
    # sticker so it looks balanced as a hero image and at different sizes.
    box = clean.getchannel("A").getbbox()
    if box is None:
        raise RuntimeError("主图没有可见内容")
    padding = 18
    left, top, right, bottom = box
    crop = (
        max(0, left - padding),
        max(0, top - padding),
        min(clean.width, right + padding),
        min(clean.height, bottom + padding),
    )
    main = clean.crop(crop)
    main.save(OUTPUT / "xiaoba-main.webp", "WEBP", quality=95, method=6, alpha_quality=100)
    main.save(OUTPUT / "xiaoba-main.png", "PNG", optimize=True)
    print(f"主视觉: {main.size[0]}×{main.size[1]}，{OUTPUT / 'xiaoba-main.webp'}")


def build_avatar(clean: Image.Image) -> None:
    """Make a round, warm-cream brand badge with Hachiware's face."""
    size = 512
    supersample = 3
    big = size * supersample

    # Soft cream gradient disc.
    gradient = np.zeros((big, big, 4), dtype=np.uint8)
    for y in range(big):
        t = y / (big - 1)
        gradient[y, :, 0] = round(255 * (1 - t) + 255 * t)
        gradient[y, :, 1] = round(253 * (1 - t) + 239 * t)
        gradient[y, :, 2] = round(246 * (1 - t) + 218 * t)
        gradient[y, :, 3] = 255
    disc = Image.fromarray(gradient, "RGBA")
    mask = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse((4 * supersample, 4 * supersample, big - 4 * supersample, big - 4 * supersample), fill=255)
    disc.putalpha(mask)

    # Face crop from the uploaded master; round mask keeps the bust inside.
    face = clean.crop((160, 45, 860, 655)).convert("RGBA")
    target_width, target_height = 484 * supersample, 422 * supersample
    face = face.resize((target_width, target_height), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    canvas.alpha_composite(face, (14 * supersample, 43 * supersample))

    # Clip the portrait to the same round badge.
    round_mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(round_mask).ellipse(
        (5 * supersample, 5 * supersample, big - 5 * supersample, big - 5 * supersample),
        fill=255,
    )
    clipped_array = np.array(canvas)
    clipped_array[:, :, 3] = (
        clipped_array[:, :, 3].astype(np.uint16) * np.array(round_mask).astype(np.uint16) // 255
    ).astype(np.uint8)
    clipped = Image.fromarray(clipped_array, "RGBA")

    avatar_big = Image.alpha_composite(disc, clipped)
    avatar = avatar_big.resize((size, size), Image.Resampling.LANCZOS)
    avatar.save(OUTPUT / "xiaoba-avatar.webp", "WEBP", quality=94, method=6, alpha_quality=100)
    avatar.save(OUTPUT / "xiaoba-avatar.png", "PNG", optimize=True)

    # Cache-busting friendly square favicon with the same face identity.
    favicon = avatar.resize((192, 192), Image.Resampling.LANCZOS)
    favicon.save(FAVICON, "PNG", optimize=True)
    print(f"圆形头像: {avatar.size[0]}×{avatar.size[1]}；favicon: {favicon.size[0]}×{favicon.size[1]}")


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    clean = remove_alpha_dust(Image.open(SOURCE))
    build_main(clean)
    build_avatar(clean)


if __name__ == "__main__":
    main()
