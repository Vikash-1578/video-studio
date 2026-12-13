import path from 'node:path';
import fs from 'fs-extra';

/**
 * Blender scene templates.
 *
 * A template is a .blend file designed in Blender (by hand, or by an AI agent
 * through Blender MCP) and saved with python/blender_save_template.py. The
 * render pipeline then opens it headless in python/blender_worker.py, fits it
 * to the scene's length, swaps in the scene's text and renders it. Blender MCP
 * is only used while designing; rendering never needs it.
 */

const TEMPLATE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function blenderTemplatesDir(): string {
  return path.resolve(process.env.BLENDER_TEMPLATES_DIR || path.join(process.cwd(), 'assets', 'blender_templates'));
}

/** Names of the saved templates (file names without .blend), sorted. */
export async function listBlendTemplates(dir = blenderTemplatesDir()): Promise<string[]> {
  if (!(await fs.pathExists(dir))) return [];
  const entries = await fs.readdir(dir);
  return entries
    .filter((f) => f.toLowerCase().endsWith('.blend'))
    .map((f) => f.slice(0, -'.blend'.length))
    .filter((n) => TEMPLATE_NAME.test(n))
    .sort();
}

/**
 * Turns a scene's `visual_data.blendTemplate` into an absolute .blend path.
 * Accepts a template name from the templates folder, or an absolute path to
 * a .blend file. Throws with the list of saved templates when it can't find it.
 */
export async function resolveBlendTemplate(nameOrPath: string, dir = blenderTemplatesDir()): Promise<string> {
  const value = String(nameOrPath || '').trim();
  if (!value) throw new Error('blend_template scene needs visual_data.blendTemplate (a template name).');

  if (path.isAbsolute(value)) {
    if (!value.toLowerCase().endsWith('.blend')) throw new Error(`Not a .blend file: ${value}`);
    if (!(await fs.pathExists(value))) throw new Error(`Blender template not found: ${value}`);
    return value;
  }

  const name = value.toLowerCase().endsWith('.blend') ? value.slice(0, -'.blend'.length) : value;
  if (!TEMPLATE_NAME.test(name)) {
    throw new Error(
      `Bad template name "${value}". Use lowercase letters, numbers, - and _ (no folders), or an absolute path.`,
    );
  }
  const file = path.join(dir, `${name}.blend`);
  if (!(await fs.pathExists(file))) {
    const known = await listBlendTemplates(dir);
    throw new Error(
      `Blender template "${name}" not found in ${dir}. Saved templates: ${known.length ? known.join(', ') : 'none yet'}. ` +
        'Save one from Blender with python/blender_save_template.py (see docs/blender-mcp.md).',
    );
  }
  return file;
}
