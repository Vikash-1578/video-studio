@AGENTS.md

## Claude Code

- Run `npm run setup` first. If it cannot prompt, ask the user for the YouTube key and channel link in chat and pass them with `--key` and `--channel`; never echo the key back.
- For browser research and channel onboarding, use the Claude in Chrome tools when they are available, and follow the browser procedure in AGENTS.md.

- Scripts: you write them yourself, with no API key. Follow `skills/scriptwriter.md` and the steps in AGENTS.md section 4: write `plans/<slug>/scene_plan.json`, check it with `npm run cli -- validate-script`, then run `npm run cli -- run --script plans/<slug>/scene_plan.json`.
- Visuals: follow `skills/visual-director.md` for every scene's look, photos, on-screen text and beats. `validate-script` warns when a visual rule is broken.
