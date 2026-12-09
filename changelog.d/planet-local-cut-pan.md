---
section: Fixed
commits:
  - fix(planet): keep local detail during near-ground camera movement
---
**Planet detail stays visible during nearby camera moves.** The renderer keeps the finer resident ground under the new camera position while replacement pages are loading, when both cuts fit in the atlas.
