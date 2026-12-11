---
section: Fixed
commits:
  - fix(render): keep identical material state writes idle
---
**Repeated material state writes leave still scenes idle.** Render-on-demand draws when a material's effective blend, depth, or culling state changes, then skips still frames even if a script keeps writing the same settings.
