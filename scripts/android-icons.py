#!/usr/bin/env python3
# Vibo Mobile's legacy launcher PNGs (Android 7, API 24-25: mipmap-*/ic_launcher.png
# and ic_launcher_round.png), drawn from the desktop icon's geometry
# (src-tauri/icons/icon.svg). Android 8+ uses the vector layers in
# res/drawable/ic_launcher_{background,foreground,monochrome}.xml; keep their
# V scale (0.145) and offset (16.88) in step with `adaptive()` below.
# Needs Pillow. Usage (from the repo root):
#   python scripts/android-icons.py src-tauri/gen/android/app/src/main/res preview.png
# The preview shows the adaptive icon in three launcher shapes and the two
# legacy icons, on dark and light.
import sys

from PIL import Image, ImageDraw

RES = sys.argv[1]          # .../app/src/main/res
PREVIEW = sys.argv[2]      # preview png path
SS = 4                     # supersampling

V = [(140, 124), (241, 348), (271, 348), (372, 124), (298, 124), (256, 217.1), (214, 124)]
TOP, BOTTOM = (0xFF, 0x6B, 0x6B), (0xE9, 0x1E, 0x8A)


def gradient(size):
    """Diagonal brand gradient, top-left to bottom-right."""
    g = Image.new("RGB", (size, size))
    px = g.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM))
    return g


def draw_v(img, scale, dx, dy, stroke):
    """The echo V in white: the 40% repeat 40 units lower, the letter on top."""
    for offset, alpha in ((40, 102), (0, 255)):
        layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        pts = [(dx + x * scale, dy + (y + offset) * scale) for x, y in V]
        d.polygon(pts, fill=(255, 255, 255, 255))
        w = max(1, round(stroke * scale))
        d.line(pts + [pts[0]], fill=(255, 255, 255, 255), width=w, joint="curve")
        for p in pts:
            r = w / 2
            d.ellipse((p[0] - r, p[1] - r, p[0] + r, p[1] + r), fill=(255, 255, 255, 255))
        if alpha < 255:
            a = layer.getchannel("A").point(lambda v: v * alpha // 255)
            layer.putalpha(a)
        img.alpha_composite(layer)


def icon(px, shape):
    """A legacy launcher PNG: the gradient tile ('square', the desktop's
    rounded square with its margin) or a circle, with the V."""
    n = px * SS
    out = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    mask = Image.new("L", (n, n), 0)
    md = ImageDraw.Draw(mask)
    if shape == "square":
        m, r = n * 36 / 512, n * 99 / 512
        md.rounded_rectangle((m, m, n - m, n - m), radius=r, fill=255)
        scale, dx, dy = n / 512, 0, 0
    else:
        m = n * 0.04
        md.ellipse((m, m, n - m, n - m), fill=255)
        # The V a little smaller than on the tile, to clear the round edge.
        scale = n / 512 * 0.86
        dx = dy = n / 2 - 256 * scale
    out.paste(gradient(n), (0, 0), mask)
    draw_v(out, scale, dx, dy, 10)
    return out.resize((px, px), Image.LANCZOS)


def adaptive(px, shape):
    """The adaptive icon as a launcher shows it: background + foreground
    (108dp canvas, V at 0.145 scale), cropped to `shape`."""
    n = px * SS
    canvas = gradient(n).convert("RGBA")
    k = n / 108
    draw_v(canvas, 0.145 * k, 16.88 * k, 16.88 * k, 10)
    # Launchers show the inner 72dp of the 108dp canvas.
    inset = 18 * k
    crop = canvas.crop((inset, inset, n - inset, n - inset))
    c = crop.size[0]
    mask = Image.new("L", (c, c), 0)
    md = ImageDraw.Draw(mask)
    if shape == "circle":
        md.ellipse((0, 0, c, c), fill=255)
    elif shape == "squircle":
        md.rounded_rectangle((0, 0, c, c), radius=c * 0.32, fill=255)
    else:
        md.rounded_rectangle((0, 0, c, c), radius=c * 0.12, fill=255)
    out = Image.new("RGBA", (c, c), (0, 0, 0, 0))
    out.paste(crop, (0, 0), mask)
    return out.resize((px, px), Image.LANCZOS)


for density, px in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
    icon(px, "square").save(f"{RES}/mipmap-{density}/ic_launcher.png", optimize=True)
    icon(px, "circle").save(f"{RES}/mipmap-{density}/ic_launcher_round.png", optimize=True)

# Preview: the adaptive icon in three launcher shapes, the two legacy ones,
# on a dark and a light wallpaper.
cell = 220
sheet = Image.new("RGBA", (cell * 5, cell * 2), (0, 0, 0, 0))
for row, bg in enumerate(((14, 15, 18, 255), (236, 237, 239, 255))):
    ImageDraw.Draw(sheet).rectangle((0, row * cell, cell * 5, (row + 1) * cell), fill=bg)
    tiles = [adaptive(180, "circle"), adaptive(180, "squircle"), adaptive(180, "rounded"), icon(180, "square"), icon(180, "circle")]
    for i, t in enumerate(tiles):
        sheet.alpha_composite(t, (i * cell + 20, row * cell + 20))
sheet.save(PREVIEW)
print("done")
