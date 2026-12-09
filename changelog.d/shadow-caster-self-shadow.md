---
section: Changed
commits:
  - "feat(render): a 2D shadow caster leaves its own shape lit - ShadowCaster2D.selfShadow (off by default) throws the shadow from the edges facing away from each light, so a wall sprite stays lit on the side the light falls on"
---
**A 2D shadow caster no longer darkens its own shape.** A shadow used to start at the edge of the caster nearest the
light, so a wall sprite carrying a `ShadowCaster2D` went dark all over, even on the side the light falls on. The shadow
now starts at the edges facing away from each light: the wall is lit as any surface is and only what lies behind it is
dark, and shadows other casters throw on it still fall on it. `ShadowCaster2D.selfShadow` turns the old look back on for
a caster that should sit in its own shadow.
