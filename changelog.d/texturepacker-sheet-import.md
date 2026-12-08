---
section: Added
commits:
  - "feat(assets): a packed sprite sheet is imported by taking it apart - TexturePacker's JSON becomes its sprites as images and a clip for each run of numbered names"
  - "feat(editor): the Content Browser takes a packed sprite sheet apart - Unpack Sprite Sheet on a sheet's .json writes its sprites and clips into <sheet>.atlas/"
---
**A TexturePacker sprite sheet can be imported.** A sheet exported as JSON (Hash or Array) with a PNG image, from TexturePacker or a tool that writes the same format, used to have no way into a project. Right-click the sheet's `.json` in the Content Browser and choose **Unpack Sprite Sheet**, or run `estella import-source sheet.json`: the sheet is taken apart into a `<sheet>.atlas/` folder with one image per sprite, upright where the packer had rotated it and back on a canvas of its source size where it was trimmed, and one `.esanim` per run of numbered names (`walk_01`, `walk_02`, …) or per animation the sheet declares. A build with **Pack atlases** ticked packs the folder again, without the sprites' empty borders. Unpacking again after a re-export keeps every image's id and settings and each clip's speed, events and frame durations. Multi-page packs come in as one folder. Only PNG pages are read.
