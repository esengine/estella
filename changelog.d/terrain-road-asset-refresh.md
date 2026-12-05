---
section: Fixed
commits:
  - fix(terrain): refresh spline roads when their assets change
---
**Terrain spline roads recover when their missing model or material files are restored.** An update to a road's model or material keeps the previous road visible until the replacement is ready, and unrelated asset edits leave the road in place.
