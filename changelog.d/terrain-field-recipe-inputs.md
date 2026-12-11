---
section: Fixed
commits:
  - fix(terrain): rebuild ground when height or paint recipe inputs change
---
**Terrain height and paint follow changes to the images used by their recipes.** Editing a recipe input refreshes the rendered terrain, height queries, and collision geometry.
