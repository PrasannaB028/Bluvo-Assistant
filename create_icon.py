"""Creates simple PNG icons for the extension."""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

ext_dir = Path(__file__).parent / "extension"

for size in [16, 48]:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Background circle
    draw.ellipse([0, 0, size-1, size-1], fill=(37, 99, 235))
    # Letter B
    font_size = max(6, size // 2)
    try:
        font = ImageFont.truetype("arial.ttf", font_size)
    except Exception:
        font = ImageFont.load_default()
    text = "B"
    bbox = draw.textbbox((0, 0), text, font=font)
    x = (size - (bbox[2] - bbox[0])) // 2 - bbox[0]
    y = (size - (bbox[3] - bbox[1])) // 2 - bbox[1]
    draw.text((x, y), text, fill=(255, 255, 255), font=font)
    img.save(ext_dir / f"icon{size}.png")
    print(f"Created icon{size}.png")

print("Icons created.")
