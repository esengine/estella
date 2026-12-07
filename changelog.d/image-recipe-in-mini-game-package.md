---
section: Fixed
commits:
  - "fix(asset): draw a picture's recipe a mini-game package staged under another suffix"
---
**A picture drawn from a recipe loads in a mini-game package.** A texture that is an `.esimage` recipe is staged as `.esimage.bin` where the host's packer refuses the extension, and the texture loader took that for an image file and failed to decode it, so a UI built from recipes did not appear on WeChat and the other mini-game hosts. The loader now knows the staged name for the recipe it is.
