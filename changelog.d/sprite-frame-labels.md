---
section: Added
commits:
  - "feat(spritelib): a clip's frames can name sprite library pictures one by one"
  - "feat(spritelib): the flipbook names a library picture per frame, and the edit viewport plays them"
---
**A flipbook's frames can name library pictures, so a clip of separate images plays in every look.** A frame in an `.esanim` (format 1.7) can carry a `label`, looked up in the clip's `category` or the frame's own, and a `SpriteAnimator` with a `library` draws each frame with the picture the library has for it, at the picture's own size when the clip owns size. A frame with a texture too plays it where there is no library; one with only a label is skipped there. In the Flipbook editor, set the clip's Frame category, then give frames a Library label, or add a frame that only names a picture. The edit viewport plays them the way Play does. A sheet clip's Library category and label can now be typed in either order.
