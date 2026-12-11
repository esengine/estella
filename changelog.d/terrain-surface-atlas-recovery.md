---
section: Fixed
commits:
  - fix(terrain): recover refused surface atlases after device loss
---
**Terrain surface atlases recover after a GPU reset.** If a terrain atlas cannot be allocated or baked, the engine releases the atlas and its queued writes and draws the terrain from its layers. Reused terrain patches redraw on stationary views as pages return. The next device can bake a fresh atlas once its inputs are restored. Native render textures now detect device generation changes too.
