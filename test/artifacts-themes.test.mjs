import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKED_ESM_URL = pathToFileURL(path.join(ROOT_DIR, 'node_modules', 'marked', 'lib', 'marked.esm.js')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/marked.esm.js') {
      return { shortCircuit: true, url: MARKED_ESM_URL };
    }
    return nextResolve(specifier, context);
  },
});

const artifactsMod = await import('../public/js/artifacts.js');
const configMod = await import('../lib/config.mjs');
const themeStudioMod = await import('../public/js/theme-studio.js');

const {
  renderMarkdownWithArtifacts,
  sanitiseArtifactContent,
  buildArtifactSrcdoc,
} = artifactsMod;

const { DEFAULT_SETTINGS } = configMod;
const { BUILTIN_THEMES, normaliseHex } = themeStudioMod;

describe('public/js/artifacts.js', () => {
  it('renderMarkdownWithArtifacts escapes raw <script> and <style> HTML while extracting artifacts', () => {
    const md = [
      '# Report',
      '',
      '<script>alert("xss")</script>',
      '',
      '<style>body { display: none; }</style>',
      '',
      'Inline <script>boom()</script> text.',
      '',
      '<artifact title="Chart" type="svg">',
      '<svg width="100" height="50"><circle cx="25" cy="25" r="20"/></svg>',
      '</artifact>',
    ].join('\n');

    const { html, artifacts } = renderMarkdownWithArtifacts(md);

    assert.ok(!html.includes('<script>'), 'Raw <script> tag must be escaped');
    assert.ok(!html.includes('<style>'), 'Raw <style> tag must be escaped');
    assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;style&gt;body { display: none; }&lt;/style&gt;'));
    assert.ok(html.includes('&lt;script&gt;boom()&lt;/script&gt;'));
    assert.ok(html.includes('@@LOOM_ARTIFACT_0@@'));

    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].title, 'Chart');
    assert.equal(artifacts[0].type, 'svg');
    assert.equal(artifacts[0].incomplete, false);
    assert.ok(artifacts[0].content.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(artifacts[0].content.includes('viewBox="0 0 100 50"'));
  });

  it('sanitiseArtifactContent strips fences, normalises xmlns, and adds viewBox on SVG', () => {
    const rawSvg = [
      '```svg',
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
      '<svg width="320px" height="240.5px"><rect width="10" height="10"/></svg>',
      '```',
    ].join('\n');

    const clean = sanitiseArtifactContent('svg', rawSvg);
    assert.ok(!clean.includes('```'));
    assert.ok(!clean.includes('<?xml'));
    assert.ok(!clean.includes('<!DOCTYPE'));
    assert.ok(clean.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(clean.includes('viewBox="0 0 320 240.5"'));

    // Replaces incorrect xmlns and preserves existing viewBox
    const withExistingViewBox = '<svg xmlns="http://wrong.example" viewBox="0 0 10 10" width="50" height="50"></svg>';
    const normalised = sanitiseArtifactContent('svg', withExistingViewBox);
    assert.ok(normalised.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(!normalised.includes('http://wrong.example'));
    assert.equal((normalised.match(/viewBox=/gi) || []).length, 1);
  });

  it('buildArtifactSrcdoc generates Mermaid HTML with /vendor/mermaid.min.js, escaped source, and handles undefined window', () => {
    assert.equal(typeof globalThis.window, 'undefined');

    const mermaidCode = [
      '```mermaid',
      'graph TD',
      '  A["Start & <check>"] --> B["</pre><script>alert(1)</script>"]',
      '```',
    ].join('\n');

    const srcdoc = buildArtifactSrcdoc({ type: 'mermaid', content: mermaidCode });
    assert.ok(srcdoc.includes('<script src="/vendor/mermaid.min.js"'));
    assert.ok(
      srcdoc.includes(
        '<pre class="mermaid" id="mermaid-source">graph TD\n  A[&quot;Start &amp; &lt;check&gt;&quot;] --&gt; B[&quot;&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;]</pre>'
      )
    );
    assert.ok(!srcdoc.includes('<script>alert(1)</script>'));
  });

  it('buildArtifactSrcdoc rewrites classic CDN Mermaid scripts inside HTML artifacts to local /vendor/mermaid.min.js', () => {
    const html = [
      '<!DOCTYPE html><html><head>',
      '<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>',
      '</head><body><div class="mermaid">graph TD; A-->B;</div></body></html>',
    ].join('\n');

    const srcdoc = buildArtifactSrcdoc({ type: 'html', content: html });
    assert.ok(srcdoc.includes('<script src="/vendor/mermaid.min.js"></script>'));
    assert.ok(!srcdoc.includes('cdn.jsdelivr.net'));
  });
});

describe('lib/config.mjs & public/js/theme-studio.js', () => {
  it('DEFAULT_SETTINGS defines all expected configuration fields and valid defaults', () => {
    const expectedKeys = [
      'llamaServerUrl',
      'workspaceRoot',
      'defaultModel',
      'systemPrompt',
      'temperature',
      'topP',
      'topK',
      'minP',
      'maxTokens',
      'enableWorkspaceTools',
      'enableShellTool',
      'enableArtifacts',
      'enableThinking',
      'reasoningEffort',
      'canvasLayoutMode',
      'autoOrganiseOnChange',
      'stackSidecarOutputs',
      'stackInactiveBranches',
      'stackOldTurns',
      'autoCollapseInactive',
      'layoutDensity',
      'showMutedWires',
      'activeThemeId',
      'customThemes',
      'windowColors',
      'windowTextColors',
      'windowColorStyle',
    ];

    for (const key of expectedKeys) {
      assert.ok(Object.hasOwn(DEFAULT_SETTINGS, key), `DEFAULT_SETTINGS missing "${key}"`);
    }

    assert.equal(typeof DEFAULT_SETTINGS.llamaServerUrl, 'string');
    assert.equal(typeof DEFAULT_SETTINGS.workspaceRoot, 'string');
    assert.equal(typeof DEFAULT_SETTINGS.temperature, 'number');
    assert.equal(DEFAULT_SETTINGS.canvasLayoutMode, 'tidy_tree');
    assert.equal(DEFAULT_SETTINGS.layoutDensity, 'balanced');
    assert.equal(DEFAULT_SETTINGS.activeThemeId, 'loom-monochrome');
    assert.deepEqual(DEFAULT_SETTINGS.customThemes, []);
    assert.deepEqual(Object.keys(DEFAULT_SETTINGS.windowColors), [
      'prompt',
      'reasoning',
      'workspace_tree',
      'artifact',
      'chrome',
    ]);
    assert.deepEqual(Object.keys(DEFAULT_SETTINGS.windowTextColors), [
      'prompt',
      'reasoning',
      'workspace_tree',
      'artifact',
      'chrome',
    ]);
    assert.equal(DEFAULT_SETTINGS.windowColorStyle, 'solid');
  });

  it('BUILTIN_THEMES entries have unique IDs, required metadata, and valid hex colour tokens', () => {
    assert.ok(Array.isArray(BUILTIN_THEMES) && BUILTIN_THEMES.length >= 1);

    const ids = new Set();
    const requiredTokens = [
      'bgCanvas',
      'bgSurface',
      'bgElev',
      'bgHover',
      'border',
      'borderDim',
      'wireDim',
      'ink',
      'inkSecondary',
      'inkMuted',
      'accent',
      'accentSecondary',
      'online',
      'processing',
      'danger',
    ];

    for (const theme of BUILTIN_THEMES) {
      assert.ok(theme.id && typeof theme.id === 'string');
      assert.ok(!ids.has(theme.id), `Duplicate theme id: ${theme.id}`);
      ids.add(theme.id);
      assert.ok(theme.name && typeof theme.name === 'string');
      assert.ok(theme.category && typeof theme.category === 'string');
      assert.ok(theme.description && typeof theme.description === 'string');
      assert.ok(theme.tokens && typeof theme.tokens === 'object');

      for (const tokenKey of requiredTokens) {
        const val = theme.tokens[tokenKey];
        assert.match(
          String(val),
          /^#[0-9A-Fa-f]{6}$/,
          `Theme "${theme.id}" token "${tokenKey}" must be a 6-digit hex colour, got "${val}"`
        );
      }
    }

    assert.ok(ids.has(DEFAULT_SETTINGS.activeThemeId), 'Default activeThemeId must exist in BUILTIN_THEMES');
  });

  it('normaliseHex normalises 6-digit hex, 3-digit hex, rgb/rgba strings, and returns fallback on invalid input', () => {
    assert.equal(normaliseHex('  #a1b2c3  '), '#A1B2C3');
    assert.equal(normaliseHex('#0f8'), '#00FF88');
    assert.equal(normaliseHex('rgb(10, 20, 255)'), '#0A14FF');
    assert.equal(normaliseHex('rgba(300, 0, 16, 0.5)'), '#FF0010');
    assert.equal(normaliseHex('not-a-color', '#123456'), '#123456');
    assert.equal(normaliseHex('', '#ABCDEF'), '#ABCDEF');
    assert.equal(normaliseHex(null), '#141619');
  });

  it('every el("...") DOM ID referenced in public/js/*.js exists in public/index.html', async () => {
    const publicDir = path.join(ROOT_DIR, 'public');
    const indexHtml = await fs.readFile(path.join(publicDir, 'index.html'), 'utf8');
    const htmlIds = new Set(
      Array.from(indexHtml.matchAll(/\bid\s*=\s*["']([^"']+)["']/g), (m) => m[1])
    );

    const jsDir = path.join(publicDir, 'js');
    const jsFiles = (await fs.readdir(jsDir)).filter((f) => f.endsWith('.js')).sort();
    assert.ok(jsFiles.length > 0, 'Expected JS modules in public/js');

    const missing = [];
    for (const file of jsFiles) {
      const content = await fs.readFile(path.join(jsDir, file), 'utf8');
      for (const match of content.matchAll(/\bel\(\s*["']([^"']+)["']\s*\)/g)) {
        const domId = match[1];
        if (!htmlIds.has(domId)) {
          missing.push(`${file}: #${domId}`);
        }
      }
    }

    assert.deepEqual(missing, [], `Missing DOM IDs in public/index.html: ${missing.join(', ')}`);
  });
});
