#!/usr/bin/env python3
"""Turn the two supplied butterfly references into theme-ready ornaments.

The references stay untouched in art-incoming/. Runtime copies are trimmed,
cleaned of low-alpha haze, and remapped to the black / violet / crimson palette:
- butterfly-ethereal.webp/png: luminous violet-lilac light butterfly, with a
  small rose accent only at one wing tip (from the orbital light reference).
- butterfly-ink.webp/png: gothic ink butterfly in violet, with crimson only on
  the upper wing (from the black ink-brush reference).
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
REFS = ROOT / "art-incoming"
OUT = ROOT / "sites" / "cuowen" / "public" / "assets" / "stickers"


def trim_alpha(image: Image.Image, floor: float = 1 / 255) -> Image.Image:
    alpha = np.array(image.getchannel("A")).astype(np.float32) / 255
    ys, xs = np.where(alpha > floor)
    if len(xs) == 0:
        raise RuntimeError("参考图中没有可见蝴蝶")
    pad = 12
    box = (
        max(0, int(xs.min()) - pad),
        max(0, int(ys.min()) - pad),
        min(image.width, int(xs.max()) + 1 + pad),
        min(image.height, int(ys.max()) + 1 + pad),
    )
    return image.crop(box)


def smoothstep(edge0: float, edge1: float, value: np.ndarray) -> np.ndarray:
    t = np.clip((value - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)


def save_webp_png(image: Image.Image, stem: str) -> None:
    image.save(OUT / f"{stem}.webp", "WEBP", quality=95, method=6, alpha_quality=100)
    image.save(OUT / f"{stem}.png", "PNG", optimize=True)
    print(f"{stem}: {image.size[0]}×{image.size[1]} → {OUT / (stem + '.webp')}")


def build_ethereal() -> None:
    source = np.array(Image.open(REFS / "butterfly-ref-ethereal.png").convert("RGBA")).astype(np.float32) / 255
    rgb, alpha = source[:, :, :3], source[:, :, 3]
    # The source carries a low-alpha grey veil around the art. Remove it while
    # retaining the fine sparks and long orbital threads.
    alpha = np.clip((alpha - 26 / 255) / (1 - 26 / 255), 0, 1)
    luminance = np.clip((rgb.max(axis=2) + rgb.min(axis=2)) / 2, 0, 1)
    t = smoothstep(0.32, 0.98, luminance)[..., None]
    deep_violet = np.array([0.34, 0.2, 0.86], dtype=np.float32)
    lilac = np.array([0.7, 0.53, 1.0], dtype=np.float32)
    pearl = np.array([1.0, 0.94, 1.0], dtype=np.float32)
    color = deep_violet * (1 - t) ** 2 + lilac * (2 * (1 - t) * t) + pearl * (t**2)

    # A restrained rose glint appears only near the far-right wing tip.
    h, w = alpha.shape
    xnorm = np.linspace(0, 1, w, dtype=np.float32)[None, :, None]
    rose_weight = smoothstep(0.69, 1.0, xnorm) * (0.3 + 0.7 * t)
    rose = np.array([1.0, 0.35, 0.54], dtype=np.float32)
    color = color * (1 - rose_weight * 0.8) + rose * (rose_weight * 0.8)
    # Slight sparkle bloom in the core; keep alpha translucent elsewhere.
    out_alpha = np.clip(alpha * (0.48 + 0.66 * luminance), 0, 1)
    result = np.dstack([np.clip(color, 0, 1), out_alpha])
    image = Image.fromarray((result * 255).astype(np.uint8), "RGBA")
    save_webp_png(trim_alpha(image), "butterfly-ethereal")


def build_ink() -> None:
    source = np.array(Image.open(REFS / "butterfly-ref-ink.png").convert("RGBA")).astype(np.float32) / 255
    alpha = np.clip((source[:, :, 3] - 6 / 255) / (1 - 6 / 255), 0, 1)
    h, w = alpha.shape
    yy = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    xx = np.linspace(0, 1, w, dtype=np.float32)[None, :, None]
    # Violets form most of the brushwork; crimson is limited to the upper wing.
    upper_warmth = np.clip(1 - yy / 0.36, 0, 1)
    right_sheen = smoothstep(0.45, 1.0, xx) * 0.35
    violet_deep = np.array([0.38, 0.21, 0.74], dtype=np.float32)
    violet = np.array([0.67, 0.49, 1.0], dtype=np.float32)
    lilac = np.array([0.83, 0.7, 1.0], dtype=np.float32)
    base = violet_deep * (1 - (0.35 + right_sheen)) + violet * (0.35 + right_sheen)
    base = base * (1 - upper_warmth * 0.45) + lilac * (upper_warmth * 0.45)
    crimson = np.array([0.92, 0.22, 0.44], dtype=np.float32)
    warm_weight = (0.78 * upper_warmth + 0.2 * right_sheen) * (0.3 + 0.7 * alpha[..., None])
    color = np.clip(base * (1 - warm_weight) + crimson * warm_weight, 0, 1)
    out_alpha = np.clip(alpha * 1.22, 0, 1)
    result = np.dstack([color, out_alpha])
    image = Image.fromarray((result * 255).astype(np.uint8), "RGBA")
    save_webp_png(trim_alpha(image), "butterfly-ink")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    build_ethereal()
    build_ink()


if __name__ == "__main__":
    main()
