---
section: Changed
commits:
  - "fix(render): sample cut-outs a mip level sharper under temporal anti-aliasing"
---
**Distant foliage holds more of itself under temporal anti-aliasing.** Cut-out materials (the model, toon, matcap and foliage shaders, and their depth pre-pass) now sample their picture one mip level sharper there, so thin leaves and railings far off no longer thin away as much, at the price of some more flicker. The new quality setting `cutoutMipSharpen` (Cut-out sharpening, 0 to 2, default 1) sets it per level; 0 samples as before. Multisampled rendering is unchanged.
