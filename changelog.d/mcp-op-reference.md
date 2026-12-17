---
section: Changed
commits:
  - feat(mcp): a tool names each op, shape and source with its parameters, and tells the rest by name or with the refusal
---
**The AI tools' descriptions are about half as long where they were longest, and a mistake now comes back with how the thing is used.** `terrain_write`, `model_write`, `image_write`, `sound_write` and `rules_write` name every op, shape and source with its parameters; what each does is read with `tool_guide`, by topic or by the name itself, and a refusal about one of them answers with its full usage. A land step written through these tools with a field its op does not read, or without one it needs, is now refused and not passed over.
