---
section: Fixed
commits:
  - fix(render): weight auto exposure at the source samples
---
**A narrow center-weighted exposure meter keeps shaded subjects readable.** The meter weights light where it is sampled, so bright surroundings contribute according to the chosen meter size.
