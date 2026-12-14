---
section: Fixed
commits:
  - fix(postprocess): the height-fog composite links in seconds on Windows - its march was written out at three call sites and skipped segments with a continue, and D3D's compiler took over a minute to link it, leaving the scene unfogged and the fused passes after it waiting
---
**Height Fog appears within seconds of start on Windows browsers.** Its composite shader used to take more than a minute to link under ANGLE (Direct3D), so a game started without fog and the post passes fused after it waited. It now links about three times faster and draws the same fog.
