---
section: Fixed
commits:
  - fix(tools): verify the requested render oracle frame
---
**Dynamic render oracles check the requested frame on WebGL2 and WebGPU.** Pixel assertions and PNG output share the captured frame after a scene edit, including first-frame checks for lighting and visibility changes.
