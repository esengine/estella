---
section: Fixed
commits:
  - fix(terrain): follow diagonal footprints when filtering ground normals
---
**Oblique terrain slopes show fewer lighting speckles as the camera rolls.** The built-in terrain shader now samples the centre and both ends of the elongated pixel footprint along its principal axis. Near and circular footprints still use one normal sample.
