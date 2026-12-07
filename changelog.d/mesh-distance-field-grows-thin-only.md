---
section: Fixed
commits:
  - "fix(gi): a mesh's distance field grows only what is thinner than its grid, and a ray's start no longer allows for growth that is not there"
---
**Dynamic GI no longer darkens a scene of imported meshes more than the same scene of boxes.** The distance field baked for a mesh at import was grown half a cell (5 cm) all round, so that a part thinner than the bake's grid would still stop a ray. That made every mesh 5 cm fatter everywhere: gaps between things narrowed and each surface saw less than it does. The bake now finds the parts with no cell centre a quarter of a cell inside them and grows only those; a body a cell and a half thick is left exactly where it is. In the render lab, the sunlit room built of meshes went from 0.66–0.89 of Blender's Cycles to 0.86–1.05 and the lamp-lit one from 0.68–0.92 to 0.83–0.97, which is where the same rooms built of boxes read. A model takes the new field when it is next imported; one baked before keeps working as it did.
