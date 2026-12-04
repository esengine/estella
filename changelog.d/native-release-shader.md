---
section: Fixed
commits:
  - "fix(native): release material shaders through the resource manager"
---
**Rebuilding water wavelets works on native.** The SDK releases the old shaders through the same resource manager as the web runtime, so a wavelet reset can finish and resume rendering.
