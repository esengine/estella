---
section: Fixed
commits:
  - fix(render): preserve fogged silhouettes when upscaling against the sky
---
**Fog no longer reveals dark or bright outlines against the sky when the renderer scales up the image.** Height fog and froxel fog now keep opaque surfaces in sync with the fogged image when tone mapping blends them with the sky at reduced render resolutions.
