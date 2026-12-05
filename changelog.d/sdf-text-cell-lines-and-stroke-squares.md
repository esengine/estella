---
section: Fixed
commits:
  - "fix(text): Sdf labels draw no lines round their glyph cells and no squares behind a wide stroke"
---
**Sdf text no longer draws faint lines round each glyph's cell, or a square behind each glyph when its stroke is wide.** A distance-field glyph page left the gaps between its cells empty, scale included, and a filtered read at a glyph's edge took half of that: the edge fell to half coverage there and every glyph drew a thin line round its cell. The gaps now carry the field's scale. A stroke wider than the field reaches (about a tenth of the font size, such as size 15 with stroke 2, or size 24 with stroke 3) filled the whole cell with the stroke colour; it now stops at the widest stroke the field holds, half a screen pixel short of its end.
