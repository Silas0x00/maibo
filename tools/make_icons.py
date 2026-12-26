#!/usr/bin/env python3
"""生成脉搏 Maibo 的应用图标（圆角矩形 + 脉搏线），输出 256 / 64 两个尺寸。"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
S = 1024  # 超采样画布


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def make_icon():
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 主体：留白 56px，圆角矩形，竖向渐变 #0A84FF -> #0A63E6
    inset = 56
    body_size = S - inset * 2
    body = Image.new("RGBA", (body_size, body_size), (0, 0, 0, 0))
    px = body.load()
    for y in range(body_size):
        t = y / (body_size - 1)
        r = int(10 + (8 - 10) * t)
        g = int(132 + (98 - 132) * t)
        b = int(255 + (229 - 255) * t)
        for x in range(body_size):
            px[x, y] = (r, g, b, 255)

    # 顶部柔和高光
    hi = Image.new("RGBA", (body_size, body_size), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hi)
    hd.ellipse([-body_size * 0.3, -body_size * 0.75, body_size * 1.3, body_size * 0.42],
               fill=(255, 255, 255, 36))
    body = Image.alpha_composite(body, hi)

    # 圆角裁切
    radius = int(body_size * 0.235)
    body.putalpha(rounded_mask(body_size, radius))
    canvas.alpha_composite(body, (inset, inset))

    # 脉搏线
    d = ImageDraw.Draw(canvas)
    pts = [
        (0.170, 0.520), (0.305, 0.520), (0.375, 0.360), (0.475, 0.700),
        (0.565, 0.435), (0.625, 0.520), (0.830, 0.520),
    ]
    scaled = [(inset + x * body_size, inset + y * body_size) for x, y in pts]
    width = int(body_size * 0.072)
    # 柔和投影
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.line([(x, y + 10) for x, y in scaled], fill=(0, 40, 110, 80),
            width=width, joint="curve")
    for p in scaled:
        rr = width / 2
        sd.ellipse([p[0] - rr, p[1] + 10 - rr, p[0] + rr, p[1] + 10 + rr], fill=(0, 40, 110, 80))
    shadow = shadow.filter(ImageFilter.GaussianBlur(10))
    canvas = Image.alpha_composite(canvas, shadow)

    d = ImageDraw.Draw(canvas)
    white = (255, 255, 255, 255)
    d.line(scaled, fill=white, width=width, joint="curve")
    rr = width / 2
    for p in scaled:
        d.ellipse([p[0] - rr, p[1] - rr, p[0] + rr, p[1] + rr], fill=white)
    # 终点小圆点
    ex, ey = scaled[-1]
    dr = int(body_size * 0.058)
    d.ellipse([ex - dr, ey - dr, ex + dr, ey + dr], fill=(255, 255, 255, 255))

    return canvas


def main():
    icon = make_icon()
    for size, pkg_name, entry_name in ((256, "ICON_256.PNG", "icon_256.png"),
                                       (64, "ICON.PNG", "icon_64.png")):
        img = icon.resize((size, size), Image.LANCZOS)
        targets = [
            (ROOT / "package" / pkg_name, img),
            (ROOT / "package" / "app" / "ui" / "images" / entry_name, img),
        ]
        for path, image in targets:
            path.parent.mkdir(parents=True, exist_ok=True)
            image.save(path, "PNG", optimize=True)
            print(path, path.stat().st_size)


if __name__ == "__main__":
    main()
