---
section: Added
commits:
  - "feat(image): a build draws a picture recipe whose import settings ask it to"
---
**A picture made from a recipe can be drawn by the build.** An `.esimage` ships as its source and is drawn on the device when it is loaded. With `"bake": "build"` in its import settings (its `.meta`) the build draws it and ships the PNG in its place, under the same asset, and the device has nothing to draw: a HUD of twenty-three such pictures took six seconds of a main thread at a phone's speed before the game could be played. A recipe that sets text is not drawn by the build, which has no fonts to set it in: it ships as its recipe, and the build says so.
