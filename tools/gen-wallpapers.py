"""Renders the theme wallpapers into media/wallpapers/ (one per theme in
themes.js) plus small thumbnails for the preferences gallery.

Usage: python3 tools/gen-wallpapers.py [theme-id ...]
"""
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 2560, 1440
THUMB = (384, 216)
OUT = os.path.join(os.path.dirname(__file__), '..', 'media', 'wallpapers')


def hex_rgb(color):
    color = color.lstrip('#')
    return np.array([int(color[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32)


def vgradient(stops, height=H, width=W):
    """stops: [(position 0..1, '#rrggbb'), ...] from top to bottom."""
    ys = np.linspace(0, 1, height)
    positions = [p for p, _ in stops]
    colors = np.stack([hex_rgb(c) for _, c in stops])
    column = np.stack([np.interp(ys, positions, colors[:, i]) for i in range(3)], axis=1)
    return np.repeat(column[:, None, :], width, axis=1).astype(np.float32)


def ridge(rng, base, amplitude, roughness=0.55, points=257):
    """Midpoint-displacement skyline; returns y for every x in [0, W)."""
    heights = np.zeros(points)
    heights[0], heights[-1] = rng.uniform(-1, 1, 2)
    step, scale = points - 1, 1.0
    while step > 1:
        half = step // 2
        for i in range(half, points - 1, step):
            heights[i] = (heights[i - half] + heights[i + half]) / 2 + rng.uniform(-scale, scale)
        step, scale = half, scale * roughness
    heights /= max(np.abs(heights).max(), 1e-6)
    return base + amplitude * np.interp(np.arange(W), np.linspace(0, W - 1, points), heights)


def peaks(rng, base, amplitude, count):
    """A mountain range: overlapping triangular peaks plus a little noise."""
    xs = np.arange(W, dtype=np.float64)
    curve = np.full(W, -np.inf)
    for _ in range(count):
        center = rng.uniform(-0.1, 1.1) * W
        height = rng.uniform(0.45, 1.0)
        left, right = rng.uniform(0.7, 1.6, 2) * amplitude / (W * 0.18)
        slope = np.where(xs < center, left, right)
        curve = np.maximum(curve, height * amplitude - np.abs(xs - center) * slope)
    curve = np.maximum(curve, 0)
    return base - curve + ridge(rng, 0, amplitude * 0.06, 0.6)


def smooth(values, window):
    kernel = np.ones(window) / window
    padded = np.pad(values, window, mode='edge')
    return np.convolve(padded, kernel, mode='same')[window:-window]


def lit(layer, curve, strength, falloff, window=41):
    """Brightens slopes facing a light on the left and darkens the others,
    fading out with depth below the skyline."""
    slope = np.gradient(smooth(curve, window))
    light = np.clip(0.5 - slope * 1.6, 0, 1) - 0.5
    depth = np.clip(np.arange(H)[:, None] - curve[None, :], 0, None)
    effect = light[None, :] * np.exp(-depth / falloff) * strength
    return layer * (1 + effect[..., None])


def mask_below(curve, supersample=2):
    """Anti-aliased mask of everything under a skyline curve."""
    image = Image.new('L', (W * supersample, H * supersample), 0)
    xs = np.arange(W) * supersample
    polygon = list(zip(xs.tolist(), (curve * supersample).tolist()))
    polygon += [(W * supersample, H * supersample), (0, H * supersample)]
    ImageDraw.Draw(image).polygon(polygon, fill=255)
    image = image.resize((W, H), Image.LANCZOS)
    return np.asarray(image, dtype=np.float32)[..., None] / 255


def blend(canvas, layer, mask):
    return canvas * (1 - mask) + layer * mask


def glow(canvas, cx, cy, radius, color, strength):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    distance = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / radius
    falloff = np.exp(-distance ** 2)[..., None] * strength
    return canvas * (1 - falloff) + hex_rgb(color) * falloff


def lowpoly(canvas, rng, cell=96):
    """Re-renders the image as flat-shaded triangles on a jittered grid."""
    cols, rows = W // cell + 2, H // cell + 2
    grid = np.zeros((rows, cols, 2))
    for r in range(rows):
        for c in range(cols):
            jitter = rng.uniform(-0.38, 0.38, 2) * cell
            if c in (0, cols - 1):
                jitter[0] = 0
            if r in (0, rows - 1):
                jitter[1] = 0
            grid[r, c] = (min(c * cell, W) + jitter[0], min(r * cell, H) + jitter[1])

    source = np.clip(canvas, 0, 255).astype(np.uint8)
    out = Image.new('RGB', (W * 2, H * 2))
    draw = ImageDraw.Draw(out)
    for r in range(rows - 1):
        for c in range(cols - 1):
            a, b, d, e = grid[r, c], grid[r, c + 1], grid[r + 1, c], grid[r + 1, c + 1]
            for tri in ((a, b, e), (a, e, d)) if (r + c) % 2 else ((a, b, d), (b, e, d)):
                cx, cy = np.mean(tri, axis=0)
                samples = [source[int(np.clip(y, 0, H - 1)), int(np.clip(x, 0, W - 1))]
                           for x, y in [(cx, cy), *[(cx * 0.6 + px * 0.4, cy * 0.6 + py * 0.4) for px, py in tri]]]
                color = tuple(int(v) for v in np.mean(samples, axis=0))
                draw.polygon([(x * 2, y * 2) for x, y in tri], fill=color, outline=color)
    return np.asarray(out.resize((W, H), Image.LANCZOS), dtype=np.float32)


def stars(canvas, rng, count, max_y, color='#ffffff'):
    image = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
    draw = ImageDraw.Draw(image)
    base = hex_rgb(color)
    for _ in range(count):
        x, y = rng.uniform(0, W), rng.uniform(0, max_y) ** 1.0
        size = rng.choice([0.6, 0.9, 1.2, 1.8], p=[0.5, 0.3, 0.15, 0.05])
        fade = (1 - y / max_y) * rng.uniform(0.35, 1)
        tone = tuple(int(v) for v in base * fade + canvas[int(y), int(x)] * (1 - fade))
        draw.ellipse((x - size, y - size, x + size, y + size), fill=tone)
    return np.asarray(image, dtype=np.float32)


def blur(canvas, radius):
    image = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
    return np.asarray(image.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32)


def grain(canvas, rng, amount=3.0):
    return canvas + rng.normal(0, amount, canvas.shape[:2])[..., None]


def mountains(rng, sky, layers, cell, sun=None, snow=None):
    canvas = vgradient(sky)
    if sun:
        canvas = glow(canvas, *sun)
    for i, (base, amplitude, count, top, bottom) in enumerate(layers):
        curve = peaks(rng, base * H, amplitude * H, count)
        shade = lit(vgradient([(0, top), (1, bottom)]), curve, 0.7, amplitude * H * 0.7)
        if snow and i == 0:
            # Caps on the far range, down to a fixed snow line
            depth = (np.arange(H)[:, None] - curve[None, :]) / (amplitude * H)
            cap = np.clip(1 - depth / 0.35, 0, 1)[..., None] * (curve < (base - amplitude * 0.45) * H)[None, :, None]
            shade = blend(shade, lit(hex_rgb(snow) + np.zeros_like(shade), curve, 0.4, amplitude * H), cap * 0.85)
        canvas = blend(canvas, shade, mask_below(curve))
    return lowpoly(canvas, rng, cell)


def scene_arc_light(rng):
    # Pastel low-poly peaks: pink dawn over lilac mountains
    return mountains(rng, [(0, '#f59ebd'), (0.4, '#fbc3d3'), (0.62, '#f3d6ea'), (1, '#c9bdf2')], [
        (0.60, 0.36, 5, '#e9c6ee', '#a996e3'),
        (0.70, 0.22, 7, '#c3a2ea', '#8c84dc'),
        (0.82, 0.13, 9, '#a596e6', '#7d8de0'),
        (0.92, 0.06, 12, '#93a6ee', '#8395e6'),
    ], cell=84, sun=(W * 0.64, H * 0.34, 760, '#fff3f6', 0.6), snow='#fbf4ff')


def scene_arc_dark(rng):
    # Dusk ridge: slate peaks against a fading blue horizon
    return mountains(rng, [(0, '#12161f'), (0.42, '#232c42'), (0.66, '#46679a'), (1, '#2f343f')], [
        (0.62, 0.34, 5, '#4a5d80', '#283148'),
        (0.72, 0.22, 7, '#33405a', '#1d2333'),
        (0.83, 0.12, 9, '#252c3e', '#161a24'),
        (0.93, 0.06, 12, '#1a1e29', '#101319'),
    ], cell=88, sun=(W * 0.5, H * 0.6, 950, '#5d9be6', 0.45), snow='#9fb4d6')


def scene_midnight(rng):
    # Aurora over still mountains, Catppuccin Mocha palette
    canvas = vgradient([(0, '#0b0b14'), (0.55, '#1e1e2e'), (0.8, '#313244'), (1, '#181825')])
    canvas = stars(canvas, rng, 1400, H * 0.7)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    aurora = np.zeros((H, W, 3), np.float32)
    for phase, base_y, low, high, strength in [
        (0.4, 0.40, '#a6e3a1', '#94e2d5', 1.3),
        (2.6, 0.30, '#94e2d5', '#cba6f7', 0.8),
    ]:
        x = np.arange(W) / W
        center = H * base_y + H * 0.07 * np.sin(x * 4.1 * math.pi / 2 + phase) + H * 0.025 * np.sin(x * 9.3 + phase * 3)
        rays = smooth(rng.uniform(0.2, 1.0, W), 9) * 0.6 + smooth(rng.uniform(0, 1, W), 90) * 0.8
        fade = np.clip(np.sin(x * math.pi * rng.uniform(1.2, 1.8) + phase) * 0.6 + 0.5, 0.15, 1)
        rise = center[None, :] - yy                      # height above the curtain's lower edge
        shape = np.where(rise >= 0, np.exp(-rise / (H * 0.16)), np.exp(rise / (H * 0.012)))
        intensity = shape * (rays * fade)[None, :] * strength
        mix = np.clip(rise / (H * 0.2), 0, 1)[..., None]
        color = hex_rgb(low) * (1 - mix) + hex_rgb(high) * mix
        aurora += color * intensity[..., None]
    canvas = canvas + blur(aurora, 4) * 0.8
    for base, amplitude, count, top, bottom in [
        (0.72, 0.24, 6, '#2e3047', '#1e1e2e'),
        (0.86, 0.12, 9, '#181825', '#0d0d16'),
    ]:
        curve = peaks(rng, base * H, amplitude * H, count)
        layer = lit(vgradient([(0, top), (1, bottom)]), curve, 0.5, amplitude * H * 0.5)
        canvas = blend(canvas, layer, mask_below(curve))
    return grain(canvas, rng, 2)


def scene_ocean(rng):
    # Layered swells, deep navy at the bottom
    canvas = vgradient([(0, '#8fd3f4'), (0.35, '#3fa7d6'), (1, '#0b1a2a')])
    canvas = glow(canvas, W * 0.72, H * 0.12, 600, '#e9f7ff', 0.5)
    colors = ['#4fb3dc', '#2f8fc0', '#1f6f9f', '#185a85', '#12466b', '#0d3352', '#0a2338']
    for i, color in enumerate(colors):
        base = H * (0.30 + i * 0.1)
        xs = np.arange(W)
        curve = (base + H * 0.035 * np.sin(xs / W * (4 + i * 0.7) * math.pi + i * 1.3)
                 + H * 0.015 * np.sin(xs / W * (11 + i) * math.pi + i * 2.1))
        mask = mask_below(curve)
        shadow = mask_below(curve - 18)
        canvas = blend(canvas, canvas * 0.82, np.clip(shadow - mask, 0, 1) * 0.6)
        top = hex_rgb(color) * 1.12
        layer = vgradient([(0, color), (1, colors[min(i + 2, len(colors) - 1)])])
        crest = np.exp(-np.clip(np.arange(H)[:, None] - curve[None, :], 0, None) / 10)[..., None]
        layer = layer * (1 - crest * 0.5) + np.minimum(top, 255) * crest * 0.5
        canvas = blend(canvas, layer, mask)
    return grain(canvas, rng, 2.5)


def pine(draw, x, ground, height, color):
    width = height * 0.32
    for tier in range(4):
        top = ground - height + tier * height * 0.2
        bottom = top + height * 0.42
        half = width * (0.45 + tier * 0.18)
        draw.polygon([(x, top), (x - half, bottom), (x + half, bottom)], fill=color)
    draw.rectangle((x - width * 0.06, ground - height * 0.12, x + width * 0.06, ground), fill=color)


def scene_forest(rng):
    # Misty pine ridges fading into a pale sky
    canvas = vgradient([(0, '#cfe3d4'), (0.5, '#e6efe2'), (1, '#9fb8a5')])
    canvas = glow(canvas, W * 0.3, H * 0.3, 650, '#fbfff2', 0.6)
    layers = ['#a7bfa9', '#86a38b', '#66846d', '#4a6652', '#33493a', '#1f2d24']
    for i, color in enumerate(layers):
        curve = ridge(rng, H * (0.42 + i * 0.09), H * (0.06 - i * 0.004), 0.5)
        hills = Image.new('L', (W * 2, H * 2), 0)
        draw = ImageDraw.Draw(hills)
        points = [(x * 2, curve[x] * 2) for x in range(0, W, 4)] + [(W * 2, H * 2), (0, H * 2)]
        draw.polygon(points, fill=255)
        size = H * (0.06 + i * 0.035)
        x = rng.uniform(0, 40)
        while x < W:
            ground = curve[int(min(x, W - 1))] + size * 0.15
            pine(draw, x * 2, ground * 2, size * rng.uniform(0.75, 1.25) * 2, 255)
            x += size * rng.uniform(0.18, 0.45) * (1 if rng.random() > 0.08 else 3)
        mask = np.asarray(hills.resize((W, H), Image.LANCZOS), dtype=np.float32)[..., None] / 255
        canvas = blend(canvas, vgradient([(0, color), (1, color)]), mask)
        # Mist rolling between the ridges
        mist = np.exp(-((np.arange(H) - (curve.mean() + H * 0.05)) / (H * 0.05)) ** 2)[:, None, None]
        canvas = blend(canvas, hex_rgb('#eef4ea') + np.zeros_like(canvas), mist * 0.25 * (1 - i / len(layers)))
    return grain(canvas, rng, 2.5)


def scene_rose(rng):
    # Sunset over soft rose-coloured dunes
    canvas = vgradient([(0, '#ffe3ea'), (0.35, '#ffc2d1'), (0.6, '#f497b6'), (1, '#c93f74')])
    canvas = glow(canvas, W * 0.5, H * 0.52, 520, '#fff3d6', 0.75)
    sun = mask_below(np.full(W, 0)) * 0
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    sun_disc = np.clip((190 - np.sqrt((xx - W * 0.5) ** 2 + (yy - H * 0.5) ** 2)) / 2, 0, 1)[..., None]
    canvas = blend(canvas, hex_rgb('#fff6e8') + sun, sun_disc * 0.95)
    dunes = [('#f6a3bf', '#e17ba3'), ('#ec88ad', '#d35d8e'), ('#dc6d98', '#bb4479'), ('#c4507f', '#9c3264'), ('#a8396a', '#7c2450')]
    xs = np.arange(W)
    for i, (light, dark) in enumerate(dunes):
        base = H * (0.56 + i * 0.09)
        curve = base + H * 0.05 * np.sin(xs / W * (2.2 + i * 0.5) * math.pi + i * 2.4) \
            + H * 0.02 * np.sin(xs / W * (5 + i) * math.pi + i)
        # Light falls from the left: the slope decides the shade
        body = vgradient([(0, light), (1, dark)])
        layer = lit(body, curve, 0.45, H * 0.06, window=121)
        canvas = blend(canvas, layer, mask_below(curve))
    return grain(blur(canvas, 0.6), rng, 2.5)


def scene_high_contrast(rng):
    # Bold geometric bands, black and signal yellow
    image = Image.new('RGB', (W * 2, H * 2), '#000000')
    draw = ImageDraw.Draw(image)
    s = 2
    for i, (offset, width, color) in enumerate([
        (0.12, 0.10, '#ffd400'), (0.30, 0.025, '#ffffff'), (0.36, 0.05, '#ffd400'),
        (0.47, 0.012, '#ffffff'), (0.62, 0.16, '#ffd400'), (0.84, 0.02, '#ffffff'),
    ]):
        x0 = W * offset * s
        band = W * width * s
        draw.polygon([(x0, H * s), (x0 + band, H * s), (x0 + band + H * s * 0.8, 0), (x0 + H * s * 0.8, 0)], fill=color)
    return np.asarray(image.resize((W, H), Image.LANCZOS), dtype=np.float32)


SCENES = {
    'arc-dark': scene_arc_dark,
    'arc-light': scene_arc_light,
    'midnight': scene_midnight,
    'ocean': scene_ocean,
    'forest': scene_forest,
    'rose': scene_rose,
    'high-contrast': scene_high_contrast,
}


def main():
    os.makedirs(os.path.join(OUT, 'thumbs'), exist_ok=True)
    for theme_id in sys.argv[1:] or SCENES:
        rng = np.random.default_rng(sum(map(ord, theme_id)) * 7919)
        canvas = SCENES[theme_id](rng)
        image = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        image.save(os.path.join(OUT, f'{theme_id}.jpg'), quality=90, optimize=True, progressive=True)
        image.resize(THUMB, Image.LANCZOS).save(os.path.join(OUT, 'thumbs', f'{theme_id}.jpg'), quality=85)
        print('rendered', theme_id)


if __name__ == '__main__':
    main()
