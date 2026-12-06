---
section: Added
commits:
  - feat(render): march contact shadows at a size of their own, set per quality level
---
**Contact Shadows march at a size of their own.** A new quality setting, `contactShadowResolution`, says how large the effect marches its rays, from the full picture down to a quarter of it: 1 on high, 0.5 on medium and low, and a player preference like the other effect resolutions. The shadow is still laid over the picture at full size, each pixel reading the march's pixels that lie on its own plane, so a smaller march softens the edge without bleeding it across an outline. Measured on Bistro at high: 5.8 ms at full size (as before), 2.1 ms at half.
