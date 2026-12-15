---
section: Fixed
commits:
  - fix(terrain): filter ground normals across grazing pixels
---
**Distant slopes show fewer dark specks when viewed at a shallow angle.** The built-in terrain shader samples along the longer axis of a pixel when it covers several normal texels. The samples stay inside their atlas page, and close views keep their original detail.
