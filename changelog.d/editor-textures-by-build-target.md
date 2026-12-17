---
section: Fixed
commits:
  - "fix(assets): one rule for the authored size a cook records beside a shrunk texture, for when an atlas page is compressed, and for the target whose Import Settings the editor draws by"
  - "fix(editor): textures are drawn by the Import Settings of the target the Build dialog is set to, Play records the authored size of a texture it draws shrunk to its Max Size, and the inspector says whether an atlas page ships compressed"
  - "fix(editor): component data an apply_scene_ops create hands in whole is held to the field contract a field write is - a field the game writes is refused, a number kept to its range, its whole numbers and its sibling ceiling"
---
**The editor draws textures as the build for its target ships them.** The viewport, Play and a texture's Shipped As rows now read a texture's per-platform Import Settings for the target the Build dialog is set to (a mini-game Max Size, say), where they read only the shared row. With Compress textures ticked, a sprite clip whose image is shrunk to its Max Size keeps its frame size in Play, as it does in a build. The inspector says an atlas frame ships compressed when a frame sharing its page asks for compression, where it always said the image. Component data given whole to an `apply_scene_ops` create is held to the same rules as `set_field`: a field the game writes is refused, and numbers keep to their range, to whole numbers and to a sibling's ceiling (a spot light's inner cone).
