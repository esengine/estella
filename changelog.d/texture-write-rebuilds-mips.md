---
section: Fixed
commits:
  - "fix(render): a picture written in place on WebGL shows the new pixels from afar too - an image texture's mip chain was made where it was uploaded and the device never knew it had one, so a write reached only the full-size level and a picture drawn smaller kept showing what it held before"
---
**On WebGL, a picture written in place now shows its new pixels at every distance.** Image textures get their smaller
copies (mips) when they are uploaded, but the graphics device did not record that they had any. A later write, such as
`updateTextureSubregion`, changed only the full-size picture. Anything drawn smaller than the picture's own size, like a
far sprite, a distant ground or a minified material, went on showing the old pixels. The device now records the chain,
remakes it after every write, and keeps sampling it when the texture's filtering is changed. WebGPU was not affected.
