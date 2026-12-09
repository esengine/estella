---
section: Fixed
commits:
  - fix(render): preserve silhouette coverage in local exposure
---
**Local exposure preserves clean edges against a bright sky.** The sky and the surface in a partially covered pixel take their exposure from their own surroundings. This also works when automatic exposure runs first.
