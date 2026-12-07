---
section: Changed
commits:
  - "perf(render): a mesh that casts no shadow no longer has the shadows drawn again when it moves"
  - "fix(render): a mesh that casts no shadow still counts as moving for the caustic receiver maps, which draw it"
  - "perf(render): a quality level's answer about a pass is worked out once, not for every pass of every frame"
---
**A mesh that casts no shadow no longer has the shadow casters looked over again when it moves.** Whether the shadow atlas can be kept from the frame before is asked of what casts into it, and any mesh that moved was taken for a caster: a ship with shadows in a field of drifting rocks that cast none had her casters walked every frame, to find each time that nothing of hers had changed. Now a mesh with `castShadows` off moves nothing (rain cover and the caustic receiver maps, which draw what does not cast too, still count every mesh). And whether the quality level in force lets a post-process pass run was worked out from the effect registry, comparing names, for every pass of every camera's chain every frame: it is worked out once for a level and again when an effect is registered, which took the cost of handing a camera its chain from 1.45 to 0.8 ms a frame at a phone's processor speed.
