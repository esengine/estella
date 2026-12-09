---
section: Fixed
commits:
  - fix(render): preserve silhouettes near wide perspective far planes
---
**Distant silhouettes remain visible against bright skies.** Compatible perspective views switch to logarithmic depth before the last half of the view runs out of useful depth precision.
