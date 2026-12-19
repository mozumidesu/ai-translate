# AI Translate for Discord: Codex guidance

- Start with [CLAUDE.md](CLAUDE.md), the existing project guide. For the area you are changing, read the matching guide under [`.claude/skills/`](.claude/skills/) as documentation before starting. This does not install or activate Claude skills, settings, or hooks.
- This is a TypeScript Vencord userplugin. Keep its shared `core/` independent of the Discord host; Telegram consumes it at a pinned commit. Check the effect of changes on both hosts without moving the Telegram pin unless the task calls for it.
- Treat chat formatting and the writer's voice as product behavior: preserve line breaks, casing, punctuation, and emoticons. Measure prompt changes using the repository's existing checks.
- Keep interface text and README translations aligned across all supported languages. Read the repo's build, release, and test guidance before changing generated output or release behavior. A documentation task does not authorize a release.
- Never commit files from `local/`.
