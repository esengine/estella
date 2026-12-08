---
section: Fixed
commits:
  - fix(texture): resize data channels independently when cooking textures
---
**Resized Data PNGs retain every channel.** Applying Max Size to terrain horizon maps and other RGBA data textures now averages each channel independently, preserving terrain shadows and other numeric maps in exports.
