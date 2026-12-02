---
section: Added
commits:
  - "feat(text): a project sets how long Auto text waits at 1:1 before going back to bitmap"
---
**A project sets how long Auto text waits at scale 1 before it goes back from SDF to bitmap glyphs.** Project Settings → Game → Runtime → Text → Back to bitmap after (`textBitmapSettle` in the runtime block, default 0.4 s, 0 to 10). A pulse that rests at 1 between beats can wait longer, so its glyphs are not rasterized again every cycle; 0 switches back at once. The editor's Play, web and mini-game builds and native hosts all read the same value.
