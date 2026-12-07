---
section: Fixed
commits:
  - "fix(render): a dynamic GI hit is not answered by a face it lies under, or by a far one met from behind, so a room that is one mesh has no sun inside"
---
**Dynamic GI no longer shows the sun inside a closed room modelled as one mesh.** A mesh's surface cache is six cards drawn from outside, which hold none of its inner faces. A ray inside such a room, meeting a wall, was answered by the nearest card it could find: the wall's outer face, or the roof's a hand above, both in the sun. With the lamp out and the sun on the roof, the render lab's sealed one-mesh room read 0.11 to 0.27 of full white once its distance field was right (0.002 to 0.03 before, and 0.3 along its edges); it now reads 0 in every pixel, as the same room built of six boxes does. A hit is no longer answered by a face it lies more than half a cell under, nor by one met from behind unless the ray has just left it. Its own walls' bounce came with the inner cards, noted beside this.
