---
section: Added
commits:
  - feat(render): share perspective rays and logarithmic depth helpers
---
**Custom shaders can share logarithmic depth calculations across rendering backends.** The shader headers provide matching helpers to encode and decode view depth for a clip range and reconstruct an off-axis point in perspective. Built-in sky and fog passes share the perspective ray calculation.
