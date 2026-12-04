---
section: Fixed
commits:
  - fix(render): retain covered depth at multisampled edges
---
**WebGPU and native post-processing keep the depth of antialiased silhouettes.** The depth resolve takes the nearest covered sample, so fog still reaches silhouettes when the first sample sees only sky.
