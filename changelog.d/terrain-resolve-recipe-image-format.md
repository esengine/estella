---
section: Fixed
commits:
  - fix(terrain): decode layer images using their packaged file format
---
**Terrain can use texture recipes and their baked images in exported games.** Terrain draws a recipe referenced by asset ID, and decodes a recipe baked by the exporter as an image.
