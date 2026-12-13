# Blender MCP setup (optional, Windows)

Blender MCP lets an AI agent (Claude Code, Codex or Antigravity) drive Blender:
build a 3D scene, move the camera, set materials. In video-studio you use it
only to **design** scenes. You save the result as a template, and the normal
pipeline renders it headless with `python/blender_worker.py`. Rendering never
needs Blender MCP.

Nothing here is installed by this repo. Follow these steps yourself if you want it.
Coding agents (Claude Code, Codex, Antigravity) should point to this page from
the repo's `AGENTS.md` and not install anything unless you ask.

## Before you start

- **License:** Blender MCP (`ahujasid/blender-mcp`, package `mcp-for-blender`)
  is GPL-3.0 from v2.4.0. That's fine for using it as a tool. Don't copy its
  code into this repo.
- **Telemetry:** it sends an anonymous usage record by default. To turn that
  off, add `"DISABLE_TELEMETRY": "true"` to the `env` block of its server
  settings (examples below).
- **Paid extras:** it has optional Premium features. You don't need them for
  anything here.
- **Code execution:** the agent can run Python inside Blender. Save your work
  before long sessions and only connect agents you trust.
- You need Blender 3.6 or newer, and Python from python.org if Smart App
  Control blocks the launcher (see Troubleshooting).

## 1. Install uv (one time)

In PowerShell:

```powershell
winget install --id=astral-sh.uv -e
```

Close and reopen PowerShell so `uvx` is on your PATH. Check with `uvx --version`.

(The project also offers a one-line installer, `irm https://www.mcp-for-blender.com/install.ps1 | iex`.
Read any script before you pipe it into PowerShell.)

## 2. Install the Blender add-on

```powershell
uvx mcp-for-blender install-addon
```

Then in Blender: **Edit > Preferences > Add-ons**, search for "MCP for Blender"
and tick **Interface: MCP for Blender**.

To start it: in the 3D viewport press **N**, open the **MCP for Blender** tab,
and click **Start MCP Server**. Leave Blender open while the agent works.

Or run `uvx mcp-for-blender setup`, which walks through the add-on and agent setup.

## 3. Connect your agent

Run only **one** Blender MCP server at a time (one agent connected at once).

### Claude Code

```powershell
claude mcp add blender uvx mcp-for-blender
```

To turn off telemetry, add it with the env var instead:

```powershell
claude mcp add blender -e DISABLE_TELEMETRY=true -- uvx mcp-for-blender
```

### Codex

```powershell
codex mcp add blender -- uvx mcp-for-blender
```

Then add `DISABLE_TELEMETRY = "true"` under `[mcp_servers.blender.env]` in
`%USERPROFILE%\.codex\config.toml` if you want telemetry off.

### Antigravity

Open Antigravity's MCP server settings, switch to the raw JSON config, and add:

```json
{
  "mcpServers": {
    "blender-mcp": {
      "command": "uvx",
      "args": ["mcp-for-blender"],
      "env": {
        "BLENDER_HOST": "localhost",
        "BLENDER_PORT": "9876",
        "DISABLE_TELEMETRY": "true"
      }
    }
  }
}
```

## 4. Design a scene and save it as a template

1. Start Blender, start the MCP server (step 2), then ask your agent for a scene,
   for example: "Build a paper-collage city at dusk in Blender, a slow 5-second
   camera push from the street to a rooftop, warm cream paper materials, one
   text object named TEXT_MAIN floating above the buildings."
2. Check it in Blender. Keep one active camera, and set the frame range to the
   whole move.
3. Name any text you want to change per scene `TEXT_MAIN`, `TEXT_TITLE` and so on.
4. Save it as a template. Either ask the agent to run `python/blender_save_template.py`
   with a name, or open that file in Blender's **Scripting** tab, set
   `TEMPLATE_NAME`, and press **Run Script**. From a terminal:

   ```powershell
   blender "D:\scenes\paper_city.blend" -b -P python\blender_save_template.py -- --name paper_city
   ```

   It writes `assets/blender_templates/paper_city.blend` and `paper_city.json`.
5. Use it in a scene plan:

   ```json
   { "visual_type": "blend_template", "visual_data": { "blendTemplate": "paper_city", "blendTexts": { "TITLE": "1959" } } }
   ```

Use only models and textures you made or are licensed to use. Set
`BLENDER_TEMPLATES_DIR` if you keep templates somewhere else, and
`BLENDER_PATH` if Blender isn't in the usual install folder.

## Troubleshooting

- **The agent can't find `uvx`:** GUI apps sometimes don't see your PATH. Run
  `where uvx` and put that full path in `"command"`, or use
  `"command": "cmd", "args": ["/c", "uvx", "mcp-for-blender"]`.
- **Smart App Control blocks the launcher:** it stops unsigned launchers like
  `uvx`. Install Python from python.org and run the server through that Python
  instead, following the Windows notes in the project's README for the exact
  command.
- **"Connection refused":** Blender isn't open, or Start MCP Server wasn't
  clicked, or another agent already holds the connection.
- **Renders look different from the viewport:** the worker renders with the
  engine saved in the template. Set Eevee or Cycles in the template before saving.
