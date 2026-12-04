---
section: Fixed
commits:
  - "fix(render): cut a cut-out at its cutoff where the scene is drawn with one sample"
---
**Cut-outs no longer swell under temporal anti-aliasing.** Where the post-processing chain draws the scene with one sample (temporal anti-aliasing and temporal upscaling among them), foliage, fences and other cut-outs were kept half a pixel past their alpha cutoff, so thin shapes drew visibly fatter and canopies brighter than under multisampling. They are now cut at the cutoff; multisampled edges are unchanged.
