---
section: Changed
commits:
  - feat(mcp): a SoundFont download is agreed to by the person in a dialog, where the client can show one
---
**An AI tool can no longer say yes to a download for you.** Where the MCP client can put a question to you (elicitation), `soundfont_fetch` asks you itself, in the editor's language, and the model's own "agreed" is ignored. A client that cannot works as before: the model asks you and passes your answer on.
