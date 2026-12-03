---
section: Fixed
commits:
  - fix(render): keep scene reads out of the cloud shadow pass
---
**Cloud shadows use a dedicated shader path.** The cloud shadow atlas skips the scene color and depth reads it never uses and samples the same clouds.
