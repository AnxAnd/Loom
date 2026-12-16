import { marked } from '/vendor/marked.esm.js';
import { escapeHtml } from './api.js';

marked.setOptions({
  breaks: true,
  gfm: true,
});

// Escape raw HTML in Markdown chat messages so model output or errors
// (e.g. <style> or <body> tags) can never alter Loom's own UI.
marked.use({
  renderer: {
    html(token) {
      const raw = typeof token === 'string' ? token : token.text;
      return escapeHtml(raw);
    },
  },
});

const SANDBOX_SHIM_SCRIPT = `<script>
(function () {
  function makeMemStorage() {
    var store = Object.create(null);
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) { store[String(k)] = String(v); },
      removeItem: function (k) { delete store[String(k)]; },
      clear: function () { store = Object.create(null); },
      key: function (i) { return Object.keys(store)[i] || null; },
      get length() { return Object.keys(store).length; }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      var s = window[name];
      void s.length;
    } catch (_) {
      try {
        Object.defineProperty(window, name, { value: makeMemStorage(), configurable: true });
      } catch (__) {}
    }
  });
  window.addEventListener('error', function (ev) {
    if (!document.body) return;
    var box = document.getElementById('__loom_err_banner');
    if (!box) {
      box = document.createElement('pre');
      box.id = '__loom_err_banner';
      box.style.cssText = 'position:fixed;left:10px;right:10px;bottom:10px;margin:0;padding:8px 10px;background:#1a1012;color:#ef4444;border:1px solid #ef4444;font:11.5px/1.4 monospace;z-index:99999;white-space:pre-wrap;max-height:120px;overflow:auto;';
      document.body.appendChild(box);
    }
    box.textContent += (box.textContent ? '\\n' : '') + 'Runtime error: ' + (ev.message || 'Unknown error');
  });
})();
<\/script>`;

export function sanitiseArtifactContent(type, raw) {
  let content = String(raw || '').trim();
  const fenceMatch = content.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)(?:\r?\n```)?$/);
  if (fenceMatch) {
    content = fenceMatch[1].trim();
  }
  if (type === 'svg') {
    content = content
      .replace(/^\s*<\?xml[^>]*\?>\s*/i, '')
      .replace(/^\s*<!DOCTYPE[^>]*>\s*/i, '');
    if (/xmlns\s*=\s*["'][^"']*["']/i.test(content)) {
      content = content.replace(
        /xmlns\s*=\s*["'][^"']*["']/i,
        'xmlns="http://www.w3.org/2000/svg"'
      );
    } else {
      content = content.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    // Ensure SVGs without an explicit viewBox still scale cleanly
    if (!/viewBox\s*=/i.test(content)) {
      const wMatch = content.match(/<svg\b[^>]*\bwidth=["'](\d+(?:\.\d+)?)(?:px)?["']/i);
      const hMatch = content.match(/<svg\b[^>]*\bheight=["'](\d+(?:\.\d+)?)(?:px)?["']/i);
      if (wMatch && hMatch) {
        content = content.replace(/<svg\b/i, `<svg viewBox="0 0 ${wMatch[1]} ${hMatch[1]}"`);
      }
    }
  }
  return content;
}

export function parseArtifactAttrs(attrs) {
  const titleMatch = attrs.match(/title=["']([^"']+)["']/i);
  const typeMatch = attrs.match(/type=["']([^"']+)["']/i);
  return {
    title: titleMatch ? titleMatch[1] : 'Artifact',
    type: (typeMatch ? typeMatch[1] : 'html').toLowerCase(),
  };
}

export function extractArtifactsFromText(text) {
  const found = [];
  const str = String(text || '');
  const closedRegex = /<artifact\s+([^>]*)>([\s\S]*?)<\/artifact>/gi;
  let lastIndex = 0;
  let match;
  while ((match = closedRegex.exec(str)) !== null) {
    const { title, type } = parseArtifactAttrs(match[1] || '');
    found.push({
      title,
      type,
      source: 'Chat',
      incomplete: false,
      content: sanitiseArtifactContent(type, match[2] || ''),
    });
    lastIndex = closedRegex.lastIndex;
  }
  const tail = str.slice(lastIndex);
  const openMatch = tail.match(/<artifact\s+([^>]*)>([\s\S]*)$/i);
  if (openMatch) {
    const { title, type } = parseArtifactAttrs(openMatch[1] || '');
    found.push({
      title,
      type,
      source: 'Chat',
      incomplete: true,
      content: sanitiseArtifactContent(type, openMatch[2] || ''),
    });
  }
  return found;
}

function injectHtmlShim(html) {
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${SANDBOX_SHIM_SCRIPT}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (m) => `${m}\n<head>${SANDBOX_SHIM_SCRIPT}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="UTF-8" />${SANDBOX_SHIM_SCRIPT}<style>html,body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;background:#ffffff;color:#111315;}</style></head><body>${html}</body></html>`;
}

export function buildArtifactSrcdoc(art) {
  const type = String(art?.type || 'html').toLowerCase();
  const content = sanitiseArtifactContent(type, art?.content || '');

  if (type === 'svg') {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8" /><style>
      html,body{margin:0;width:100%;height:100%;background:#101216;display:flex;align-items:center;justify-content:center;overflow:hidden;}
      svg{width:94%;height:94%;max-width:94%;max-height:94%;display:block;}
    </style></head><body>${content}</body></html>`;
  }

  if (type === 'mermaid') {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8" /><style>
      html,body{margin:0;width:100%;height:100%;background:#101216;color:#F5F6F7;font-family:ui-monospace,Menlo,monospace;padding:16px;box-sizing:border-box;overflow:auto;}
      .tag{font-size:11px;color:#8E95A2;margin-bottom:8px;letter-spacing:0.06em;}
      pre{margin:0;white-space:pre-wrap;font-size:12.5px;line-height:1.5;}
    </style></head><body><div class="tag">[ MERMAID DIAGRAM SOURCE ]</div><pre>${escapeHtml(content)}</pre></body></html>`;
  }

  return injectHtmlShim(content);
}

export function createArtifactBlobUrl(art) {
  const html = buildArtifactSrcdoc(art);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  return URL.createObjectURL(blob);
}

export function renderMarkdownWithArtifacts(rawText) {
  const artifacts = [];
  const str = String(rawText || '');
  let idx = 0;
  let replaced = str.replace(/<artifact\s+([^>]*)>([\s\S]*?)<\/artifact>/gi, (_, attrs, body) => {
    const { title, type } = parseArtifactAttrs(attrs || '');
    artifacts.push({
      title,
      type,
      source: 'Chat',
      incomplete: false,
      content: sanitiseArtifactContent(type, body || ''),
    });
    return `\n\n@@LOOM_ARTIFACT_${idx++}@@\n\n`;
  });
  replaced = replaced.replace(/<artifact\s+([^>]*)>([\s\S]*)$/i, (_, attrs, body) => {
    const { title, type } = parseArtifactAttrs(attrs || '');
    artifacts.push({
      title,
      type,
      source: 'Chat',
      incomplete: true,
      content: sanitiseArtifactContent(type, body || ''),
    });
    return `\n\n@@LOOM_ARTIFACT_${idx++}@@\n\n`;
  });
  const html = marked.parse(replaced);
  return { html, artifacts };
}

export function renderMarkdown(rawText) {
  return marked.parse(String(rawText || ''));
}

export function highlightInside(container) {
  if (!window.hljs || !container) return;
  container.querySelectorAll('pre code').forEach((block) => {
    window.hljs.highlightElement(block);
  });
}
