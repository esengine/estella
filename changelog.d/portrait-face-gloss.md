---
section: Added
commits:
  - "feat(modeling): portrait takes neckWidth, browArch and skinGloss, gives a realistic head a smaller skull and fuller lips that tuck in at the corners, and the Skin shader reads wet and oily skin from vertex alpha"
  - "feat(model): the model tool tells of portrait's neckWidth, browArch and skinGloss"
---
**A portrait's lips can shine wet, and its neck and brows take their own shape.** The Skin shader has `u_vertexGloss` and
`u_wetRoughness`: where a mesh's vertex colours have alpha below one, that skin is smoother and shines more, as lips and
the tip of a nose do; at the default 0 nothing changes. `portrait` writes those marks with `skinGloss` (0..1, default 0, as
other materials read alpha as coverage), slims or broadens the neck with `neckWidth`, and bows or straightens the brows
with `browArch`. With `realism` the skull runs less far behind the ears and narrows above the brow, the lips have body
fullest in the middle, and the corners of the mouth turn in, so the lips no longer lie on the face like a sheet.
