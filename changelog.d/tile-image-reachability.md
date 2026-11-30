---
section: Fixed
commits:
  - fix(assets): keep extensionless tile images in exports
---
**Tile images without filename extensions are included in exports.** The asset scan now follows image references in tile documents even when the texture path has no extension.
