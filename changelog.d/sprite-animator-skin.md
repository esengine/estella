---
section: Added
commits:
  - "feat(spritelib): a sheet clip plays on the sheet its entity's sprite library names"
  - "feat(spritelib): the flipbook names a sheet picture, and the edit viewport plays it on the animator's library"
---
**One sprite animation can play in every look a sprite library has.** A sheet clip (`.esanim`, format 1.6) can name the picture its sheet takes from a library (Library category and Library label in the clip's Details), and a `SpriteAnimator` names the library. The clip then plays on that library's sheet with the same cells and timing, so one walk cycle serves every outfit; where there is no library, or it lacks the picture, the clip's own sheet plays. A library is now held in memory with every texture it names, so a `SpriteResolver` swap is a lookup, not a load.
