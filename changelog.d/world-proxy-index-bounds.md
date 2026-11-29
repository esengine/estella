---
section: Fixed
commits:
  - fix(world): validate local vertex indices before merging far proxies
  - fix(editor): cache validated mesh counts in the HLOD panel
---
**Far proxies skip meshes that reference vertices they do not contain.** Play, export and the HLOD panel use the same index validation. If simplification returns invalid indices, the proxy uses the merged mesh.
