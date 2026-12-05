---
section: Fixed
commits:
  - "fix(assets): keep mesh recovery with its original renderer"
---
**Mesh recovery follows the active renderer.** A renderer replaced during device recovery no longer receives geometry from the outgoing renderer, even when both reuse the same mesh handle.
