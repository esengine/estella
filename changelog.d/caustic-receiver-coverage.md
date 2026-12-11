---
section: Fixed
commits:
  - fix(water): refresh caustic receivers after strand mask changes
---
**Water caustics follow changes to strand coverage masks.** Editing the pixels of a coverage texture refreshes the fixed receiver map, keeping projected light on the surfaces currently visible through the water.
