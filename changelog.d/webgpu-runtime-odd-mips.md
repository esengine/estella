---
section: Fixed
commits:
  - fix(render): average the full texture footprint in WebGPU mipmaps
---
**WebGPU mipmaps preserve the full image at odd sizes.** Runtime-generated mip levels now include texels between sample centers and at the image edges, preserving distant terrain and material detail on native Dawn and WebGPU.
