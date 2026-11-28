---
section: Fixed
commits:
  - fix(assets): release runtime-built textures on asset reset
---
**Runtime-built textures are released when their asset realm is reset.** A texture upload interrupted by a reset now gives back its handle and rejects the request, so callers can start a fresh upload without holding an obsolete texture.
