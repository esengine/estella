"""Paint the original Tide Signal sprite art. Requires Pillow."""
from pathlib import Path
import json
import random
import math
import struct
import wave
import uuid

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "assets" / "art"
OUT.mkdir(parents=True, exist_ok=True)


def save(name, image):
    image.save(OUT / f"{name}.png")
    meta = OUT / f"{name}.png.meta"
    if not meta.exists():
        guid = uuid.uuid5(uuid.NAMESPACE_URL, f"estella-example:tide-signal/{name}")
        meta.write_text(json.dumps({
            "uuid": str(guid), "version": "2.0", "type": "texture",
            "importer": {"filterMode": "nearest", "wrapMode": "clamp"},
        }, indent=2) + "\n", encoding="utf-8")


def sprite():
    image = Image.new("RGBA", (24, 24))
    return image, ImageDraw.Draw(image)


station = Image.new("RGB", (480, 270), "#071921")
draw = ImageDraw.Draw(station)
draw.rectangle((18, 43, 461, 242), fill="#183740", outline="#42666b", width=2)
rng = random.Random(7)
for y in range(48, 241, 16):
    for x in range(22, 460, 16):
        draw.rectangle((x, y, x + 14, y + 14), fill=rng.choice(("#1b3d46", "#1a3a44", "#1e4048", "#20434b")))
        draw.line((x + 2, y + 13, x + 12, y + 13), fill="#19343e")
        draw.point((x + 2, y + 2), fill="#46646a")
for x in (28, 451):
    for y in (49, 109, 169, 234):
        draw.rectangle((x - 4, y - 5, x + 4, y + 5), fill="#122b33", outline="#507678")
        draw.line((x - 1, y - 2, x - 1, y + 2), fill="#e0b37a")
draw.ellipse((199, 101, 280, 182), outline="#507574", width=2)
draw.ellipse((210, 112, 269, 171), outline="#365e61")
draw.line((206, 141, 274, 141), fill="#3e6266")
draw.line((240, 106, 240, 176), fill="#3e6266")
draw.rectangle((236, 137, 244, 145), outline="#688481")
draw.line((18, 37, 461, 37), fill="#42666b")
draw.line((18, 249, 461, 249), fill="#42666b")
save("station", station)

image, draw = sprite()
draw.ellipse((3, 15, 20, 21), fill="#112932")
draw.rectangle((6, 10, 16, 18), fill="#d2744f")
draw.rectangle((8, 7, 17, 15), fill="#ffcc83")
draw.rectangle((7, 5, 16, 9), fill="#ffe6a8")
draw.rectangle((11, 8, 17, 10), fill="#212e3b")
draw.rectangle((7, 15, 10, 19), fill="#644139")
draw.rectangle((13, 15, 16, 19), fill="#644139")
draw.rectangle((4, 10, 6, 14), fill="#8f4d45")
draw.rectangle((17, 12, 22, 14), fill="#8ee1c6")
save("runner", image)

for name, shell, glow in [("scout", "#8c4951", "#ff9073"), ("brute", "#644667", "#ffc385"), ("skater", "#4d8575", "#caffae")]:
    image, draw = sprite()
    draw.ellipse((2, 15, 21, 22), fill="#102a32")
    draw.polygon([(3, 7), (8, 4), (15, 4), (20, 8), (21, 15), (18, 17), (6, 17), (2, 14)], fill=shell)
    draw.rectangle((6, 6, 17, 8), fill="#ce7e76")
    draw.rectangle((6, 10, 17, 14), fill="#3b2b3b")
    draw.rectangle((8, 11, 15, 12), fill=glow)
    draw.line((4, 14, 3, 19), fill=shell, width=2)
    draw.line((19, 14, 21, 19), fill=shell, width=2)
    if name == "brute":
        draw.rectangle((1, 6, 4, 11), fill="#ae7a82")
        draw.rectangle((19, 6, 22, 11), fill="#ae7a82")
    if name == "skater":
        draw.line((1, 18, 7, 21), fill="#75d8a8", width=2)
        draw.line((16, 21, 22, 18), fill="#75d8a8", width=2)
    save(name, image)

image, draw = sprite()
draw.ellipse((3, 5, 20, 20), fill="#376363")
draw.rectangle((5, 8, 18, 16), fill="#152830", outline="#9df0cf")
draw.rectangle((10, 7, 13, 8), fill="#9df0cf")
draw.rectangle((8, 10, 15, 14), fill="#63d4ad")
draw.line((9, 10, 14, 10), fill="#d7ffe5")
save("cell", image)

for name, size, ink in [
    ("joystick-base", 64, "#244c58dc"),
    ("joystick-handle", 32, "#80b9b3ee"),
    ("pulse", 96, "#86e3c9ca"),
]:
    image = Image.new("RGBA", (size, size))
    draw = ImageDraw.Draw(image)
    if name == "pulse":
        draw.ellipse((2, 2, size - 3, size - 3), outline=ink, width=5)
        draw.ellipse((12, 12, size - 13, size - 13), outline="#d6ffde80", width=1)
    else:
        draw.ellipse((2, 2, size - 3, size - 3), fill=ink, outline="#adcfc4", width=2)
        draw.ellipse((size / 3, size / 3, size * 2 / 3, size * 2 / 3), outline="#496f72", width=2)
    save(name, image)

audio = OUT.parent / "audio"
audio.mkdir(exist_ok=True)
sample_rate = 22050
for name, seconds, start, end, noise in [
    ("spread", 0.067, 430, 170, 0.22),
    ("focus", 0.12, 920, 300, 0.10),
    ("dash", 0.18, 155, 420, 0.42),
    ("hit", 0.11, 145, 65, 0.60),
    ("level", 0.31, 460, 920, 0.00),
]:
    seed = random.Random(name)
    samples = bytearray()
    phase = 0
    for i in range(round(seconds * sample_rate)):
        portion = i / (seconds * sample_rate)
        t = i / sample_rate
        phase += math.tau * (start + (end - start) * portion) / sample_rate
        tone = math.sin(phase) * 0.70 + math.sin(phase * 2) * 0.18
        envelope = min(1, t / 0.004) * (1 - portion) ** 2
        amplitude = (tone * (1 - noise) + seed.uniform(-1, 1) * noise) * envelope
        samples.extend(struct.pack("<h", round(amplitude * 12500)))
    with wave.open(str(audio / f"{name}.wav"), "wb") as clip:
        clip.setparams((1, 2, sample_rate, 0, "NONE", "not compressed"))
        clip.writeframes(samples)
    meta = audio / f"{name}.wav.meta"
    if not meta.exists():
        guid = uuid.uuid5(uuid.NAMESPACE_URL, f"estella-example:tide-signal/audio/{name}")
        meta.write_text(json.dumps({
            "uuid": str(guid), "version": "2.0", "type": "audio", "importer": {},
        }, indent=2) + "\n", encoding="utf-8")
