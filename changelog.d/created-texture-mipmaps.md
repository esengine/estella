---
section: Added
commits:
  - "feat(asset): a texture made from pixels can have a mip chain - Assets.createTexture takes { mipmaps: true }, so a sign whose lettering a game draws into a canvas and uploads stays sharp and steady where it is seen small or at a slant"
---
**A texture made from pixels can have mipmaps.** `assets.createTexture({ width, height, pixels }, { mipmaps: true })` gives the texture a mip chain. Use it for a texture a game draws itself and shows in a 3D scene, such as a shop sign whose lettering is drawn into a canvas: without mipmaps, a sign seen from a distance or at a slant read a few texels of the full image for each screen pixel, so its lettering looked blurry and crawled as the camera moved, and a shader that biases its mip level had no levels to choose from. The default stays without mipmaps.
