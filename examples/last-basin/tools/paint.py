"""Generate Last Basin's tile atlas, map tokens, and stable texture sidecars."""
from pathlib import Path
import json
import random
import uuid
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[1] / "assets" / "art"
root.mkdir(parents=True, exist_ok=True)


def save(name, image):
    image.save(root / f"{name}.png")
    path = root / f"{name}.png.meta"
    if not path.exists():
        guid = uuid.uuid5(uuid.NAMESPACE_URL, f"estella-example:last-basin/{name}")
        path.write_text(json.dumps({
            "uuid": str(guid), "version": "2.0", "type": "texture",
            "importer": {"filterMode": "linear", "wrapMode": "clamp"},
        }, indent=2) + "\n", encoding="utf-8")


rng = random.Random(88)
atlas = Image.new("RGBA", (24 * 8, 24))
for i, base in enumerate(["#7b876b", "#828b71", "#7e886e", "#778468", "#667073", "#566b58", "#496a78", "#7c7e6b"]):
    tile = Image.new("RGBA", (96, 96), base)
    draw = ImageDraw.Draw(tile)
    for _ in range(22):
        x, y = rng.randrange(8, 88), rng.randrange(8, 88)
        length = rng.randrange(4, 19)
        draw.line((x, y, min(94, x + length), y - 2), fill="#90977bad" if i < 4 else "#87938a55", width=1)
    if i == 4:
        for x, y in [(42, 45), (67, 65), (59, 34)]:
            draw.polygon([(x-17,y+6),(x-13,y-10),(x+3,y-16),(x+17,y-6),(x+13,y+12)], fill="#444e55")
            draw.polygon([(x-13,y-10),(x+3,y-16),(x+17,y-6),(x,y+1)], fill="#919598")
    if i == 5:
        for x, y in [(22,36),(49,47),(68,27),(38,76),(72,72)]:
            draw.ellipse((x-12,y-4,x+17,y+12), fill="#33463c")
            draw.polygon([(x,y-18),(x-12,y+3),(x+12,y+3)], fill="#354e43")
            draw.polygon([(x,y-18),(x-12,y+3),(x,y-1)], fill="#8c9b73")
    if i == 6:
        for y in [19, 44, 70]:
            draw.line((10,y,38,y-3,64,y,86,y-2), fill="#7b9aa3", width=2)
    atlas.alpha_composite(tile.resize((24, 24), Image.Resampling.LANCZOS), (i*24, 0))
save("terrain", atlas)

for kind in ["wall","core","turbine","filter","sentry","infected"]:
    image = Image.new("RGBA", (72, 72))
    d = ImageDraw.Draw(image)
    if kind == "infected":
        d.ellipse((9,32,61,64), fill="#40323580")
        d.line((19,35,51,29), fill="#90566b", width=9)
        d.rounded_rectangle((22,23,48,57), radius=9, fill="#633b53", outline="#321b2e",width=3)
        d.ellipse((25,12,44,35), fill="#c17276", outline="#64374b",width=3)
        d.line((31,22,42,21), fill="#ffe0b8",width=2)
    elif kind == "wall":
        d.rounded_rectangle((0,0,71,71),radius=6,fill="#333d43",outline="#172932",width=3)
        d.rectangle((4,7,66,15),fill="#819194")
        d.line((4,55,66,55),fill="#566a71",width=2)
        for x in [14,36,58]: d.line((x,19,x,53),fill="#4a5c62",width=2)
    else:
        d.rounded_rectangle((4,5,67,67),radius=10,fill="#293d47",outline="#c9a573",width=3)
        d.rounded_rectangle((10,11,61,61), radius=6,fill="#435863",outline="#192e38",width=2)
        if kind == "core":
            d.rectangle((18,20,53,52), fill="#795e46",outline="#e4b770",width=3)
            d.rectangle((29,39,43,52), fill="#ffe2a0")
            d.line((19,30,51,30),fill="#a28461",width=3)
        elif kind == "turbine":
            d.line((36,16,36,55),fill="#d3bd88",width=3)
            for end in [(34,12),(52,45),(20,49)]: d.line((36,33,*end),fill="#ded4ad",width=5)
            d.ellipse((30,27,42,40),fill="#e7a96b")
        elif kind == "filter":
            d.rounded_rectangle((20,17,52,55),radius=6,fill="#66867c",outline="#d3e9bb",width=3)
            for y in [25,34,43]: d.line((26,y,45,y),fill="#a1e7c7",width=4)
        else:
            d.ellipse((18,23,53,58),fill="#61564b",outline="#e3ad6a",width=3)
            d.line((36,39,53,17),fill="#ffcc81",width=7)
            d.ellipse((31,33,42,44),fill="#f2a862")
    save(kind,image)
