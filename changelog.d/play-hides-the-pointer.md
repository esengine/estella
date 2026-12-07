---
section: Added
commits:
  - "feat(editor): Play can hide the mouse pointer over the running game, the way a game that takes the pointer for itself looks"
---
**Play can hide the mouse pointer over the running game.** The play-mode menu beside Play has **Hide Mouse Pointer on Play**: with it on, the system pointer is not drawn over the game in the viewport, a Game tab or a standalone window, so a game that draws a pointer of its own or turns the camera with the mouse is seen as it runs in a window of its own, without the editor's arrow lying over it. The pointer comes back while the game is paused or Inspect is on, and clicks and movement reach the game as before.
