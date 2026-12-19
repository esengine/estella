---
section: Added
commits:
  - "feat(asset): a canvas texture can have a mip chain - createCanvasTexture takes { mipmaps: true }, rebuilt at every update and filtered anisotropically, so lettering drawn into a canvas stays sharp and steady on a sign seen small or at a slant across a 3D scene"
---
**A canvas texture can have mipmaps.** `createCanvasTexture(app, canvas, { mipmaps: true })` gives the texture a mip chain, rebuilt at every `update()`, with anisotropic filtering where the device has it. Use it for text or art drawn into a canvas and shown on a mesh in a 3D scene, such as a shop sign: without mipmaps, a sign seen from a distance or at a slant read a few texels of the full-size canvas for each screen pixel, so its lettering looked soft and crawled as the camera moved. The default stays without mipmaps, for panels drawn at their own size and redrawn every frame.
