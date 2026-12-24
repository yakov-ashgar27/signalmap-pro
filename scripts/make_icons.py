"""יוצר את כל האייקונים (PWA, Windows, אנדרואיד) מאותו ציור וקטורי. דרוש: pip install pillow"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BG, INK = (20, 23, 27, 255), (238, 240, 242, 255)
RINGS = [(0.42, (200, 30, 30)), (0.335, (242, 122, 20)), (0.25, (251, 208, 33)), (0.165, (163, 220, 43)), (0.085, (4, 154, 99))]


def draw(size, scale=1.0, radius=0.22, background=True):
    s = size * 4
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if background:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius * s, fill=BG)
    c = s / 2
    for r, color in RINGS:
        q = r * s * scale
        d.ellipse([c - q, c - q, c + q, c + q], fill=color + (255,))
    w = 0.022 * s * scale
    for a, b in ((0.13, 0.46),):
        a, b = a * s * scale, b * s * scale
        for box in ([c - w, c - b, c + w, c - a], [c - w, c + a, c + w, c + b], [c - b, c - w, c - a, c + w], [c + a, c - w, c + b, c + w]):
            d.rounded_rectangle(box, w, fill=INK)
    return im.resize((size, size), Image.LANCZOS)


web = ROOT / "web/icons"
web.mkdir(parents=True, exist_ok=True)
draw(192).save(web / "icon-192.png")
draw(512).save(web / "icon-512.png")
draw(512, 0.78, 0).save(web / "icon-maskable-512.png")
draw(256).save(ROOT / "desktop/icon.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])

res = ROOT / "mobile/android/app/src/main/res"
if res.exists():
    for name, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        out = res / f"mipmap-{name}"
        draw(px).save(out / "ic_launcher.png")
        draw(px, 1, 0.5).save(out / "ic_launcher_round.png")
        draw(px * 108 // 48, 0.6, background=False).save(out / "ic_launcher_foreground.png")
    (res / "values/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#14171B</color>\n</resources>\n', encoding="utf-8")
print("icons ok")
