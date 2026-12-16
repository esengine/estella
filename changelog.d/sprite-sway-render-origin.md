---
section: Fixed
commits:
  - "fix(sprite): Sway sprites keep their gust, their pushers and their wind wake when the render origin moves - the shader read the position from the origin as the world's"
---
**Sway sprites no longer change their lean when the render origin moves.** A 2D scene whose render origin moved
(a large world, or a camera that follows the origin) saw every `sprite-sway` plant jump to a different point in its
gust, and SwayPusher bodies and wind wakes pushed the plants from the wrong place. The gust now uses the world position,
and the pushers and wake are given from the origin, as the shader reads them.
