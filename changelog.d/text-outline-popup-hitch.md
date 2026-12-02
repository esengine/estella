---
section: Fixed
commits:
  - "fix(text): an outlined label that comes back or scales in no longer stalls the frame"
---
**A text popup with an outline no longer hitches each time it appears or scales in.** Three causes: a cleared label's glyph page was released at the next frame, so showing the same text again drew every glyph again; growing a bitmap glyph into its outline took about 12 ms per glyph on a phone; and an Auto label switched from SDF back to bitmap the moment a 0.8 → 1.05 → 1 pop-in passed 1:1, drawing everything a second time in mid-animation. A glyph page no text uses now waits (one per atlas, most recently used), so returning text is not drawn again. Outlines are grown about 2.4× faster with the same pixels. An Auto label goes back to bitmap only after its scale has stayed at 1 for 0.4 s of game time (#249).
