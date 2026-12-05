---
section: Fixed
commits:
  - fix(terrain): retain coverage while smaller terrain roots load
---
**Infinite terrain stays visible while its detail changes.** Previously drawn ground continues to cover areas whose replacement pages are loading, preventing holes during the transition.
