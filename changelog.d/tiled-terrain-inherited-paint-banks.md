---
section: Fixed
commits:
  - fix(terrain): preserve inherited tile paint on the first stroke
---
**The first brush stroke on a streamed tile preserves both layer weight maps inherited from the overview.** Painting into layers 1–4 blends against layers 5–8 as well, so the surrounding tile keeps its material and undo restores the original weights.
