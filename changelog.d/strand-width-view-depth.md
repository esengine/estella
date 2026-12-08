---
section: Fixed
commits:
  - fix(render): size thin strands from camera depth
---
**Thin grass and hair use camera depth for their minimum screen width.** Blades the same depth from the camera keep the same pixel scale from the centre to the edge of a wide view.
