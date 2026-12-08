---
section: Fixed
commits:
  - "fix(editor): a right-click inside a Content Browser selection keeps the selection, so the menu acts on all of it"
---
**Right-clicking one of several selected assets in the Content Browser no longer drops the others.** The press replaced the selection with the row under it before the menu was built, so every row of the menu meant for several assets saw one: "Create Sprite Animation from N Images" never appeared however many images were selected, and Copy Path, Manage collections and the audio batch rows acted on the one row. A right-click inside the selection now leaves it as it is; outside it, the row under the pointer is selected as before. The documented way to make a clip from separate frames (select them, right-click, Create Sprite Animation from N Images) works as written.
