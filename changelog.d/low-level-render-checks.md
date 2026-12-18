---
internal: The 3D lighting setting's description says the Mobile level keeps a clear coat (water's reflection). Render checks that test a second shadow cascade, cloud shadows, water caustics or a texel pattern at Low now ask that level for Direct lighting and the sharp upscale, which Low no longer uses by default; the compiled-systems runtime no longer warns about unused allocators, and the editor's quality test reads the depth pre-pass default at Low.
commits:
  - "fix(render): the 3D lighting setting says Mobile keeps the clear coat, and render checks of a second cascade, cloud shadows, caustics and texel patterns ask Low for Direct lighting and the sharp present it no longer has by default"
---
