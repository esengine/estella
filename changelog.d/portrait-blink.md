---
section: Added
commits:
  - feat(modeling): bake a blink shape from portrait eyelids and lashes
---
**Portraits can blink in clips and at runtime.** Add `{ "name": "Blink", "blink": "hero" }` to the model's `shapes` array, using your portrait step ID in place of `hero`. Animate the weight from zero to one to close the eyelids over the eyes and their reflections.
