---
section: Fixed
commits:
  - fix(geometry): exclude invalid bounds from framing and area selection
---
**An object with invalid bounds no longer spoils selection framing or previews.** The viewport and preview cameras frame the remaining objects, and area selection skips objects with invalid bounds.
