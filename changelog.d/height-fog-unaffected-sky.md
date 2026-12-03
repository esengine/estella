---
section: Changed
commits:
  - perf(render): skip height fog on clear sky rays
---
**Height Fog skips sky pixels when the Sky Fog control is zero.** The fog pass keeps the boundary between the sky and distant terrain so thin ridges still receive their fog without tinting the sky.
