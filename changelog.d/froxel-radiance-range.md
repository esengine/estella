---
section: Fixed
commits:
  - fix(render): keep bright volumetric fog radiance in range
---
**Bright local lights keep their colour through volumetric fog.** Light samples and accumulated fog retain their HDR range through the intermediate passes, including when a very bright light previously turned the fog black on some devices.
