---
section: Fixed
commits:
  - fix(editor): keep HLOD actions tied to the current scene
---
**HLOD waits for the current scene before enabling cluster actions.** Opening another scene clears the previous rows and selection ring, including when both scenes have the same cell names. Proxy generation and member selection resume when the current scan finishes.
