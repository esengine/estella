---
section: Fixed
commits:
  - "fix(modeling): a portrait's lipColor keeps its strength with realism - realism took a laid-on colour back toward the drawing's soft rose, so lips stayed pale whatever was asked"
---
**A portrait's lip colour shows at realism.** `realism` softened every lip toward the drawing's own rose, including a
colour asked for with `lipColor`, so a red lip came out pale. A positive `lipColor` now keeps its strength and stains
deeper.
