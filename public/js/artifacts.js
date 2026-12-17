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

function getLocalOrigin() {
  return typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
    ? window.location.origin
    : '';
}

function rewriteOfflineMermaidScripts(html) {
  const localSrc = `${escapeHtml(getLocalOrigin())}/vendor/mermaid.min.js`;
  return html.replace(/<script\b([^>]*?)src=(["'])(https?:\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)\/[^"']*mermaid[^"']*)\2([^>]*)>/gi, (full, pre, quote, _url, post) => {
    if (/\btype\s*=\s*["']module["']/i.test(`${pre} ${post}`)) return full;
    return `<script${pre}src=${quote}${localSrc}${quote}${post}>`;
  });
}

function injectHtmlShim(rawHtml) {
  const html = rewriteOfflineMermaidScripts(rawHtml);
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
    const mermaidSrc = `${escapeHtml(getLocalOrigin())}/vendor/mermaid.min.js`;
    return `<!DOCTYPE html><html><head><meta charset="UTF-8" /><style>
      html,body{margin:0;width:100%;height:100%;background:#101216;color:#F5F6F7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-sizing:border-box;overflow:hidden;}
      .mermaid-shell{position:relative;width:100%;height:100%;display:flex;flex-direction:column;background:#101216;}
      .mermaid-toolbar{position:absolute;top:10px;right:12px;z-index:10;display:flex;align-items:center;gap:8px;}
      .mermaid-toggle{appearance:none;background:rgba(24,27,34,0.88);color:#C4C9D4;border:1px solid #2A303C;border-radius:6px;padding:4px 10px;font-size:11px;font-weight:500;letter-spacing:0.03em;cursor:pointer;backdrop-filter:blur(6px);}
      .mermaid-toggle:hover{color:#F5F6F7;border-color:#4A5568;background:#1F242D;}
      .mermaid-stage{flex:1;width:100%;height:100%;overflow:auto;display:flex;padding:24px;box-sizing:border-box;}
      .mermaid-stage[hidden]{display:none;}
      .mermaid-stage svg{margin:auto;max-width:100%;height:auto;display:block;}
      .mermaid-fallback{flex:1;width:100%;height:100%;overflow:auto;padding:16px;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;}
      .mermaid-fallback[hidden]{display:none;}
      .mermaid-error{padding:8px 12px;border-radius:6px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.35);color:#FCA5A5;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;line-height:1.4;white-space:pre-wrap;}
      .mermaid-error[hidden]{display:none;}
      .mermaid-tag{font-family:ui-monospace,Menlo,monospace;font-size:11px;color:#8E95A2;letter-spacing:0.06em;}
      pre.mermaid{margin:0;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.5;color:#E5E7EB;}
    </style></head><body>
      <div class="mermaid-shell">
        <div class="mermaid-toolbar">
          <button type="button" class="mermaid-toggle" id="mermaid-toggle" hidden>View source</button>
        </div>
        <div class="mermaid-stage" id="mermaid-stage" hidden></div>
        <div class="mermaid-fallback" id="mermaid-fallback">
          <div class="mermaid-error" id="mermaid-error" hidden></div>
          <div class="mermaid-tag">[ MERMAID DIAGRAM SOURCE ]</div>
          <pre class="mermaid" id="mermaid-source">${escapeHtml(content)}</pre>
        </div>
      </div>
      <script src="${mermaidSrc}" onerror="window.__loomMermaidLoadError = true;"><\/script>
      <script>
      (function () {
        var stage = document.getElementById('mermaid-stage');
        var fallback = document.getElementById('mermaid-fallback');
        var sourceEl = document.getElementById('mermaid-source');
        var errorEl = document.getElementById('mermaid-error');
        var toggleBtn = document.getElementById('mermaid-toggle');
        var source = sourceEl ? sourceEl.textContent : '';
        var showingSource = true;

        function setView(showSource) {
          showingSource = showSource;
          if (fallback) fallback.hidden = !showSource;
          if (stage) stage.hidden = showSource;
          if (toggleBtn) toggleBtn.textContent = showSource ? 'View diagram' : 'View source';
        }

        function showError(msg) {
          if (errorEl) {
            errorEl.textContent = msg;
            errorEl.hidden = false;
          }
          if (toggleBtn) toggleBtn.hidden = true;
          setView(true);
        }

        if (toggleBtn) {
          toggleBtn.addEventListener('click', function () {
            setView(!showingSource);
          });
        }

        if (!source.trim()) {
          return;
        }

        if (window.__loomMermaidLoadError || typeof window.mermaid === 'undefined') {
          showError('Mermaid renderer unavailable offline; showing diagram source.');
          return;
        }

        try {
          window.mermaid.initialize({
            startOnLoad: false,
            theme: 'dark',
            securityLevel: 'strict'
          });
        } catch (initErr) {
          showError('Mermaid initialisation failed: ' + (initErr && initErr.message ? initErr.message : String(initErr)));
          return;
        }

        Promise.resolve()
          .then(function () {
            return typeof window.mermaid.parse === 'function'
              ? window.mermaid.parse(source)
              : true;
          })
          .then(function () {
            return window.mermaid.render('mermaid-diagram', source);
          })
          .then(function (result) {
            if (!result || !result.svg) {
              throw new Error('Empty SVG returned from Mermaid.');
            }
            if (stage) {
              stage.innerHTML = result.svg;
              if (typeof result.bindFunctions === 'function') {
                result.bindFunctions(stage);
              }
            }
            if (errorEl) errorEl.hidden = true;
            if (toggleBtn) toggleBtn.hidden = false;
            setView(false);
          })
          .catch(function (err) {
            var stray = document.getElementById('dmermaid-diagram');
            if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
            var msg = err && err.message ? err.message : String(err || 'Unable to parse Mermaid diagram');
            showError('Mermaid parse error (showing source): ' + msg);
          });
      })();
      <\/script>
    </body></html>`;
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
