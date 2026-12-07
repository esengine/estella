---
section: Changed
commits:
  - feat(terrain): a terrain's horizon is kept toward eight ways - a second map beside the occlusion, so a valley that runs aslant is shaded along its sides and not its length
  - feat(terrain): a land writes its horizon map beside its occlusion, and the Terrain is given both
---
**A terrain's far shadows follow a valley whichever way it runs.** The horizon a land bakes for `horizonShadow` was kept toward four ways, east, south, west and north, so a valley running north-east had its walls shared out among all four and the sun was half hidden even looking straight along it. It is now kept toward eight: the occlusion picture holds east, south-east and south beside the sky, a new `<land>_horizon.png` holds south-west, west, north-west and north, north-east is what the sky leaves over, and the Terrain has a `horizonMap` field for the second picture (`terrain_apply` sets it). `SurfaceExt` carries the second four as `horizonRest`. A land baked before this has no horizon map: its Terrain draws with no far shadow until the land is baked and applied again. A slot narrower than it is deep is still closed all round.
