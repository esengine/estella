---
section: Fixed
commits:
  - "fix(editor): a post effect's colour written as hex is a colour - `effects.heightFog.u_fogColor` set to \"#c48cb8\" went into the effect as text and drew the whole frame black; it is now stored as the colour, and a word where a number goes is refused"
---
**A post effect's colour set as hex through automation is stored as a colour.** `set_field` and `apply_scene_ops` on
`effects.<type>.<colour>` with a `"#rrggbb"` value wrote the text into the effect's uniforms, and the frame drew black. It is
now stored as that colour (linear in a linear project, as a material's colour is), and a value that is neither is refused.
