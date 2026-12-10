---
section: Fixed
commits:
  - fix(render): preserve HDR colour through local-light fog
---
**Bright local-light fog preserves colour around silhouettes.** Height fog and local-light fog now use the same HDR scale for the sky and geometry so bright mixtures keep their colour before tone mapping.
