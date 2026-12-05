---
section: Fixed
commits:
  - fix(render): keep crossed spotlight angles inside the outer cone
---
**A spotlight keeps its outer cutoff when the inner angle reaches or exceeds it.** The cone becomes hard-edged, and its centre stays lit in surfaces, fog, and indirect lighting.
