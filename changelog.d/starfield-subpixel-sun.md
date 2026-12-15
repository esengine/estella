---
section: Fixed
commits:
  - fix(render): filter subpixel starfield suns by angular area
---
**Tiny suns in Starfield keep their colour and fade as they shrink.** A sun smaller than a pixel could flash white or change brightness as the camera moved. The sky now spreads its light across nearby pixels according to the disc's area and softens the centre of its glow.
