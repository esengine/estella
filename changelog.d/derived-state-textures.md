---
section: Fixed
commits:
  - "fix(render): a baked still sky and the cloud panorama are made again when a texture they use is written under the same handle - a texture is a source of kept state, folded into both bakes' keys, and the rain cover and voxel GI history follow the render origin through a Stamp"
---
**A still sky and the cloud panorama are baked again when a texture they use is rewritten.** The baked sky and the cloud
panorama remembered the textures they were baked from by name. A texture written again under the same name, such as a
cloud mask or a sky texture updated from code, kept showing the old picture until something else changed. A texture's
content is now one of the things kept render state can depend on, alongside the device and the render origin. Both bakes
now follow it.
