---
section: Added
commits:
  - "feat(spritelib): name pictures by category and label in a sprite library and draw them with a SpriteResolver"
  - "feat(spritelib): a SpriteResolver's category and label are picked from its library"
  - "feat(spritelib): the editor makes and edits sprite libraries, and a physical material is a New menu entry"
---
**Name pictures by category and label in a sprite library, and draw one with a SpriteResolver.** A sprite library (`.esspritelib`) groups named textures: an Outfit category with Red and Blue, a Head with Happy and Sad. A `SpriteResolver` on a sprite names a library, a category and a label, and the sprite is drawn with that picture. The same names in another library are another look of the same character, with nothing else changed. A cooked build carries the textures a library names. Add one from the Content Browser's New menu (which now also offers a physical material) and edit it in Details. A SpriteResolver's category and label are picked from the library's own names.
