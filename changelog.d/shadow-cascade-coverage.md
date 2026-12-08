---
section: Fixed
commits:
  - fix(render): fade directional shadows at the end of cascade coverage
---
**Sun shadows fade out at the edge of perspective cascade coverage.** Scene surfaces and lit effects such as volumetric fog use the same coverage weights, so they return to open light together.
