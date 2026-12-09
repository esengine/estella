---
section: Fixed
commits:
  - fix(terrain): retain planet pages when detail distance changes
---
**Planet ground stays visible when its detail distance changes.** The renderer reuses loaded terrain pages as it switches to the new detail distance.
