import fs from 'node:fs/promises';
import path from 'node:path';
import { SKILLS_DIR } from './config.mjs';

function sanitiseSlug(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseSkillMarkdown(slug, raw, meta = {}) {
  const text = String(raw || '');
  let name = slug;
  let description = '';
  let body = text;

  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fmMatch) {
    const frontmatter = fmMatch[1];
    body = fmMatch[2];
    const nameLine = frontmatter.match(/^name:\s*(.+)$/m);
    const descLine = frontmatter.match(/^description:\s*(.+)$/m);
    if (nameLine) name = nameLine[1].trim().replace(/^['"]|['"]$/g, '');
    if (descLine) description = descLine[1].trim().replace(/^['"]|['"]$/g, '');
  }

  return {
    id: slug,
    name,
    description,
    source: meta.source || 'custom',
    category: meta.category || 'custom',
    body: body.trim(),
    raw: text,
  };
}

export async function listSkills() {
  const entries = await fs.readdir(SKILLS_DIR, { withFileTypes: true }).catch(() => []);
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(SKILLS_DIR, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    try {
      const raw = await fs.readFile(skillFile, 'utf8');
      let meta = {};
      for (const metaFilename of ['.loom-meta.json', '.gemcode-meta.json']) {
        try {
          meta = JSON.parse(await fs.readFile(path.join(skillDir, metaFilename), 'utf8'));
          if (meta.source === 'gemcode') meta.source = 'loom';
          break;
        } catch {
          // Try next metadata filename or treat as custom skill
        }
      }
      skills.push(parseSkillMarkdown(entry.name, raw, meta));
    } catch {
      // Skip folders without SKILL.md
    }
  }
  skills.sort((a, b) => a.id.localeCompare(b.id));
  return skills;
}

export async function saveSkill({ id, name, description, body, raw, source, category }) {
  const slug = sanitiseSlug(id || name);
  if (!slug) {
    throw new Error('Skill name or ID is required.');
  }
  const dir = path.join(SKILLS_DIR, slug);
  await fs.mkdir(dir, { recursive: true });

  let content = raw;
  if (!content) {
    const cleanName = (name || slug).trim();
    const cleanDesc = (description || '').trim();
    content = `---\nname: ${cleanName}\ndescription: ${cleanDesc}\n---\n\n${(body || '').trim()}\n`;
  }
  await fs.writeFile(path.join(dir, 'SKILL.md'), content, 'utf8');

  const metaPath = path.join(dir, '.loom-meta.json');
  let meta = { source: source || 'custom', category: category || 'custom' };
  try {
    const existing = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    meta = { ...existing, ...(source ? { source } : {}), ...(category ? { category } : {}) };
  } catch {
    // New custom skill
  }
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  return parseSkillMarkdown(slug, content, meta);
}

export async function deleteSkill(id) {
  const slug = sanitiseSlug(id);
  if (!slug) throw new Error('Invalid skill ID.');
  await fs.rm(path.join(SKILLS_DIR, slug), { recursive: true, force: true });
  return { deleted: slug };
}
