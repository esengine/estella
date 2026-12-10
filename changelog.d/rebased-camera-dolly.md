---
section: Fixed
commits:
  - fix(camera): preserve rail and target offsets in large worlds
---
**Camera dollies stay on distant spline rails and keep tracked subjects in frame.** Fixed and tracked cameras retain their small local offsets when the rail and subject sit beneath a distant parent.
