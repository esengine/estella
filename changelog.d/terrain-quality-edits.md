---
section: Fixed
commits:
  - fix(terrain): preserve flat ground and edits when changing render quality
---
**Flat terrain stays visible and retains unsaved sculpting and paint when render quality changes.** Changing the terrain atlas size keeps the editable ground and switches to the new atlas when it covers the current view.
