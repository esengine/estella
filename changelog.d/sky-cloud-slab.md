---
section: Changed
commits:
  - perf(render): skip cloud layers below upward sky rays
---
**Views from above the clouds render the sky with less work.** The live and baked sky and its environment lighting skip cloud layers an upward ray cannot reach. Cloud shadows still follow the light to the ground.
