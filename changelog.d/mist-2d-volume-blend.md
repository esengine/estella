---
section: Fixed
commits:
  - fix(render): preserve 2D mist banks through volume fades
---
**2D mist fades without changing the size or speed of its banks at a volume's edge.** Volume weight fades the density, including its default when left unset. Overlapping regions blend from the existing mist settings.
