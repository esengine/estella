---
section: Fixed
commits:
  - fix(water): align caustic shoreline and receiver windows far from origin
---
**Wave caustics follow narrow shorelines far from the world origin.** The surface bake, receiver map, and water lighting keep the same optical window, retaining the shape of submerged shadows near the bank.
