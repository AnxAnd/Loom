import { api, el, escapeHtml, state } from './api.js';

export const BUILTIN_THEMES = [
  {
    id: 'loom-monochrome',
    name: 'Loom Monochrome',
    category: 'Standard',
    description: 'Signature matte graphite canvas with crisp white ink and sharp hairline wires',
    tokens: {
      bgCanvas: '#0B0C0E',
      bgSurface: '#141619',
      bgElev: '#111315',
      bgHover: '#1B1E23',
      border: '#262930',
      borderDim: '#1E2127',
      wireDim: '#343942',
      ink: '#F5F6F7',
      inkSecondary: '#8E95A2',
      inkMuted: '#5A5E66',
      accent: '#F5F6F7',
      accentSecondary: '#8E95A2',
      online: '#22C55E',
      processing: '#FBBF24',
      danger: '#EF4444',
    },
  },
  {
    id: 'standard-cosmic',
    name: 'Standard Cosmic',
    category: 'Standard',
    description: 'Deep space slate with cyan, indigo, and amber optics from Apogee & Parallax',
    tokens: {
      bgCanvas: '#0B0F19',
      bgSurface: '#111827',
      bgElev: '#0F1524',
      bgHover: '#1E293B',
      border: '#334155',
      borderDim: '#1E293B',
      wireDim: '#475569',
      ink: '#F8FAFC',
      inkSecondary: '#94A3B8',
      inkMuted: '#64748B',
      accent: '#38BDF8',
      accentSecondary: '#818CF8',
      online: '#34D399',
      processing: '#FBBF24',
      danger: '#F43F5E',
    },
  },
  {
    id: 'ristretto',
    name: 'Espresso Nebula (Ristretto)',
    category: 'Omarchy',
    description: 'Warm roasted espresso backdrop with soothing peach terracotta and ochre',
    tokens: {
      bgCanvas: '#181414',
      bgSurface: '#211B1B',
      bgElev: '#2C2525',
      bgHover: '#362D2D',
      border: '#403E41',
      borderDim: '#2E2828',
      wireDim: '#72696A',
      ink: '#F8FAFC',
      inkSecondary: '#C8B9A6',
      inkMuted: '#8F8275',
      accent: '#F38D70',
      accentSecondary: '#F9CC6C',
      online: '#A7C080',
      processing: '#F9CC6C',
      danger: '#E06C75',
    },
  },
  {
    id: 'catppuccin-mocha',
    name: 'Velvet Twilight (Catppuccin)',
    category: 'Omarchy',
    description: 'Pastel violet-slate with soothing sapphire, soft yellow, and lavender core',
    tokens: {
      bgCanvas: '#1E1E2E',
      bgSurface: '#181825',
      bgElev: '#242438',
      bgHover: '#313244',
      border: '#45475A',
      borderDim: '#313244',
      wireDim: '#585B70',
      ink: '#CDD6F4',
      inkSecondary: '#A6ADC8',
      inkMuted: '#7F849C',
      accent: '#CBA6F7',
      accentSecondary: '#89B4FA',
      online: '#A6E3A1',
      processing: '#F9E2AF',
      danger: '#F38BA8',
    },
  },
  {
    id: 'nord-arctic',
    name: 'Polar Icefield (Nord)',
    category: 'Omarchy',
    description: 'Arctic polar night with icy frost cyan, calm yellow, and minimal visual glare',
    tokens: {
      bgCanvas: '#242933',
      bgSurface: '#2E3440',
      bgElev: '#272D38',
      bgHover: '#3B4252',
      border: '#4C566A',
      borderDim: '#3B4252',
      wireDim: '#616E88',
      ink: '#ECEFF4',
      inkSecondary: '#D8DEE9',
      inkMuted: '#8F9BB3',
      accent: '#88C0D0',
      accentSecondary: '#EBCB8B',
      online: '#A3BE8C',
      processing: '#EBCB8B',
      danger: '#BF616A',
    },
  },
  {
    id: 'everforest',
    name: 'Pine Canopy (Everforest)',
    category: 'Omarchy',
    description: 'Organic forest charcoal with calming sage, warm amber earth, and aqua',
    tokens: {
      bgCanvas: '#232A2E',
      bgSurface: '#272E33',
      bgElev: '#2D353B',
      bgHover: '#343F44',
      border: '#4B5653',
      borderDim: '#374145',
      wireDim: '#7A8478',
      ink: '#D3C6AA',
      inkSecondary: '#A7C080',
      inkMuted: '#859289',
      accent: '#7FBBB3',
      accentSecondary: '#DBBC7F',
      online: '#A7C080',
      processing: '#DBBC7F',
      danger: '#E67E80',
    },
  },
  {
    id: 'gruvbox',
    name: 'Rust & Amber (Gruvbox)',
    category: 'Omarchy',
    description: 'Retro warm dark charcoal with rich orange, mustard amber, and teal accents',
    tokens: {
      bgCanvas: '#1D2021',
      bgSurface: '#282828',
      bgElev: '#222324',
      bgHover: '#3C3836',
      border: '#504945',
      borderDim: '#3C3836',
      wireDim: '#7C6F64',
      ink: '#EBDBB2',
      inkSecondary: '#BDAE93',
      inkMuted: '#928374',
      accent: '#FE8019',
      accentSecondary: '#FABD2F',
      online: '#B8BB26',
      processing: '#FABD2F',
      danger: '#FB4934',
    },
  },
  {
    id: 'sensory-calm',
    name: 'Sensory Calm',
    category: 'Sensory & Accessibility',
    description: 'Low-stimulation desaturated slate pastels formulated to reduce sensory overload',
    tokens: {
      bgCanvas: '#16191D',
      bgSurface: '#181C21',
      bgElev: '#1D2229',
      bgHover: '#252B34',
      border: '#3C444F',
      borderDim: '#2A3038',
      wireDim: '#525C6B',
      ink: '#E2E8F0',
      inkSecondary: '#94A3B8',
      inkMuted: '#64748B',
      accent: '#93C5FD',
      accentSecondary: '#D8B4FE',
      online: '#86EFAC',
      processing: '#FDE047',
      danger: '#FCA5A5',
    },
  },
  {
    id: 'monochrome-slate',
    name: 'Monochrome Slate',
    category: 'Sensory & Accessibility',
    description: 'Distraction-free high-contrast grayscale with silver and charcoal precision',
    tokens: {
      bgCanvas: '#090D16',
      bgSurface: '#0F141C',
      bgElev: '#151B26',
      bgHover: '#1E2736',
      border: '#334155',
      borderDim: '#1E293B',
      wireDim: '#475569',
      ink: '#F8FAFC',
      inkSecondary: '#94A3B8',
      inkMuted: '#64748B',
      accent: '#E2E8F0',
      accentSecondary: '#94A3B8',
      online: '#F8FAFC',
      processing: '#CBD5E1',
      danger: '#94A3B8',
    },
  },
];

const WINDOW_SLOTS = [
  { key: 'prompt', label: 'Prompt / Input Windows', defaultHint: 'Task cards' },
  { key: 'reasoning', label: 'Output / Reasoning Windows', defaultHint: 'AI reply & tool cards' },
  { key: 'workspace_tree', label: 'Workspace File Tree Windows', defaultHint: 'File browser cards' },
  { key: 'artifact', label: 'Live Artifact Windows', defaultHint: 'HTML / SVG / MD previews' },
  { key: 'chrome', label: 'Navbar, Dock & Drawers', defaultHint: 'App chrome & panels' },
];

let studioCategoryFilter = 'all';
let studioActiveTab = 'browse';

export function normaliseHex(val, fallback = '#141619') {
  if (!val || typeof val !== 'string') return fallback;
  const s = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
  }
  const rgb = s.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (rgb) {
    const h = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    return `#${h(rgb[1])}${h(rgb[2])}${h(rgb[3])}`.toUpperCase();
  }
  return fallback;
}

function hexToRgb(hex) {
  const clean = normaliseHex(hex, '#141619').slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function hexToRgba(hex, alpha = 1) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function mixHex(hexA, hexB, weightB = 0.5) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  const lerp = (x, y) => Math.round(x * (1 - w) + y * w);
  const toH = (n) => n.toString(16).padStart(2, '0');
  return `#${toH(lerp(a.r, b.r))}${toH(lerp(a.g, b.g))}${toH(lerp(a.b, b.b))}`.toUpperCase();
}

function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export function getAllThemes(settings = state.settings) {
  const custom = Array.isArray(settings?.customThemes) ? settings.customThemes : [];
  return [...BUILTIN_THEMES, ...custom];
}

export function getActiveTheme(settings = state.settings) {
  const all = getAllThemes(settings);
  const id = settings?.activeThemeId || 'loom-monochrome';
  return all.find((t) => t.id === id) || BUILTIN_THEMES[0];
}

function computeWindowVariables(colorHex, textHex, style, baseTokens) {
  const hex = normaliseHex(colorHex, '');
  const customText = normaliseHex(textHex, '');
  if (!hex && !customText) return null;

  let bg = baseTokens.bgSurface;
  let header = baseTokens.bgElev;
  let elev = baseTokens.bgElev;
  let border = baseTokens.border;
  let hover = baseTokens.bgHover;

  if (hex) {
    const isLight = luminance(hex) > 0.54;
    if (style === 'tint') {
      bg = mixHex(baseTokens.bgSurface, hex, 0.22);
      header = mixHex(baseTokens.bgElev, hex, 0.32);
      elev = mixHex(baseTokens.bgElev, hex, 0.14);
      border = mixHex(baseTokens.border, hex, 0.78);
      hover = mixHex(bg, hex, 0.18);
    } else {
      bg = hex;
      header = isLight ? mixHex(hex, '#000000', 0.1) : mixHex(hex, '#FFFFFF', 0.08);
      elev = isLight ? mixHex(hex, '#000000', 0.07) : mixHex(hex, '#000000', 0.24);
      border = isLight ? mixHex(hex, '#000000', 0.28) : mixHex(hex, '#FFFFFF', 0.22);
      hover = isLight ? mixHex(hex, '#000000', 0.14) : mixHex(hex, '#FFFFFF', 0.12);
    }
  }

  const effLight = luminance(bg) > 0.54;
  const ink = customText || (hex ? (effLight ? '#111315' : '#F5F6F7') : baseTokens.ink);
  const secondary = customText
    ? mixHex(customText, bg, 0.26)
    : hex
    ? effLight ? '#2D3139' : '#CBD5E1'
    : baseTokens.inkSecondary;
  const muted = customText
    ? mixHex(customText, bg, 0.44)
    : hex
    ? effLight ? '#4B5563' : '#94A3B8'
    : baseTokens.inkMuted;
  const tag = customText
    ? customText
    : style === 'tint' && hex
    ? effLight ? mixHex(hex, '#000000', 0.45) : mixHex(hex, '#FFFFFF', 0.28)
    : ink;

  return { bg, header, elev, border, hover, ink, secondary, muted, tag };
}

export function applyThemeToDocument(settings = state.settings) {
  const theme = getActiveTheme(settings);
  const t = { ...BUILTIN_THEMES[0].tokens, ...(theme.tokens || {}) };
  const root = document.documentElement;
  const winColors = settings?.windowColors || {};
  const winTextColors = settings?.windowTextColors || {};
  const style = settings?.windowColorStyle || 'solid';

  // Ensure canvas & chrome text remain legible if a bright background was chosen
  const canvasIsLight = luminance(t.bgCanvas) > 0.54;
  const safeInk = t.ink;
  const safeSecondary = t.inkSecondary || (canvasIsLight ? '#334155' : '#8E95A2');
  const safeMuted = t.inkMuted || (canvasIsLight ? '#64748B' : '#5A5E66');

  // Optional chrome override (navbar, dock, minimap, drawers) isolated from canvas ink
  const chromeVars = computeWindowVariables(winColors.chrome, winTextColors.chrome, style, t);
  const chromeBg = chromeVars ? chromeVars.bg : t.bgSurface;
  const chromeElev = chromeVars ? chromeVars.header : t.bgElev;
  const chromeBorder = chromeVars ? chromeVars.border : t.border;
  const chromeHover = chromeVars ? chromeVars.hover : t.bgHover;
  const chromeInk = chromeVars ? chromeVars.ink : safeInk;
  const chromeSec = chromeVars ? chromeVars.secondary : safeSecondary;
  const chromeMuted = chromeVars ? chromeVars.muted : safeMuted;

  root.style.setProperty('--bg-canvas', t.bgCanvas);
  root.style.setProperty('--bg-surface', chromeBg);
  root.style.setProperty('--bg-elev', chromeElev);
  root.style.setProperty('--bg-hover', chromeHover);
  root.style.setProperty('--border', chromeBorder);
  root.style.setProperty('--border-dim', chromeVars ? chromeVars.border : t.borderDim);
  root.style.setProperty('--wire-dim', t.wireDim);
  root.style.setProperty('--ink', safeInk);
  root.style.setProperty('--ink-secondary', safeSecondary);
  root.style.setProperty('--ink-muted', safeMuted);
  root.style.setProperty('--chrome-ink', chromeInk);
  root.style.setProperty('--chrome-secondary', chromeSec);
  root.style.setProperty('--chrome-muted', chromeMuted);
  root.style.setProperty('--chrome-elev', chromeElev);
  root.style.setProperty('--accent', t.accent);
  root.style.setProperty('--accent-secondary', t.accentSecondary || t.accent);
  root.style.setProperty('--accent-glow', hexToRgba(t.accent, 0.3));
  root.style.setProperty('--online', t.online);
  root.style.setProperty('--processing', t.processing || t.accentSecondary || '#FBBF24');
  root.style.setProperty('--danger', t.danger);
  root.style.setProperty('--canvas-dot', hexToRgba(safeSecondary, canvasIsLight ? 0.3 : 0.22));

  // Per-node window colour custom properties
  for (const type of ['prompt', 'reasoning', 'workspace_tree', 'artifact']) {
    const v = computeWindowVariables(winColors[type], winTextColors[type], style, t);
    const prefix = `--win-${type}`;
    if (v) {
      root.style.setProperty(`${prefix}-bg`, v.bg);
      root.style.setProperty(`${prefix}-header`, v.header);
      root.style.setProperty(`${prefix}-elev`, v.elev);
      root.style.setProperty(`${prefix}-border`, v.border);
      root.style.setProperty(`${prefix}-ink`, v.ink);
      root.style.setProperty(`${prefix}-secondary`, v.secondary);
      root.style.setProperty(`${prefix}-muted`, v.muted);
      root.style.setProperty(`${prefix}-tag`, v.tag);
    } else {
      root.style.setProperty(`${prefix}-bg`, t.bgSurface);
      root.style.setProperty(`${prefix}-header`, t.bgSurface);
      root.style.setProperty(`${prefix}-elev`, t.bgElev);
      root.style.setProperty(`${prefix}-border`, t.border);
      root.style.setProperty(`${prefix}-ink`, safeInk);
      root.style.setProperty(`${prefix}-secondary`, safeSecondary);
      root.style.setProperty(`${prefix}-muted`, safeMuted);
      root.style.setProperty(`${prefix}-tag`, safeInk);
    }
  }

  // Update Theme Studio preview strip & swatch badge if present
  const activeSwatch = el('theme-studio-active-badge');
  if (activeSwatch) activeSwatch.textContent = theme.name;
  const navDot = el('nav-theme-dot');
  if (navDot) navDot.style.backgroundColor = t.accent;
}

async function persistThemePatch(patch) {
  state.settings = await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
  applyThemeToDocument(state.settings);
  renderThemeStudio();
}

export function renderThemeStudio() {
  const settings = state.settings || {};
  const activeTheme = getActiveTheme(settings);
  const allThemes = getAllThemes(settings);
  applyThemeToDocument(settings);

  // Category filter buttons
  document.querySelectorAll('[data-theme-cat]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeCat === studioCategoryFilter);
  });

  // Sub-tab switching
  document.querySelectorAll('[data-ts-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tsTab === studioActiveTab);
  });
  document.querySelectorAll('.ts-panel').forEach((panel) => {
    panel.hidden = panel.id !== `ts-panel-${studioActiveTab}`;
  });

  // Window style toggle
  const winStyle = settings.windowColorStyle || 'solid';
  el('win-style-solid-btn')?.classList.toggle('active', winStyle === 'solid');
  el('win-style-tint-btn')?.classList.toggle('active', winStyle === 'tint');

  // Render Preset Cards
  const grid = el('ts-cards-grid');
  if (grid) {
    const filtered = allThemes.filter((theme) => {
      if (studioCategoryFilter === 'all') return true;
      if (studioCategoryFilter === 'custom') return Boolean(theme.isCustom);
      return theme.category === studioCategoryFilter;
    });

    grid.innerHTML = '';
    if (filtered.length === 0) {
      grid.innerHTML = '<div class="empty-state">No themes in this category yet. Create one in Custom &amp; Windows!</div>';
    } else {
      for (const theme of filtered) {
        const isSelected = theme.id === activeTheme.id;
        const tk = theme.tokens || {};
        const card = document.createElement('div');
        card.className = `ts-theme-card${isSelected ? ' active' : ''}`;
        card.innerHTML = `
          <div class="ts-card-head">
            <strong>${escapeHtml(theme.name)}</strong>
            <span class="badge">${isSelected ? 'Active' : escapeHtml(theme.isCustom ? 'Custom' : theme.category)}</span>
          </div>
          <p class="hint">${escapeHtml(theme.description || 'Custom palette')}</p>
          <div class="ts-swatch-row">
            <span class="ts-swatch" style="background:${escapeHtml(tk.bgCanvas || '#0B0C0E')}" title="Canvas"></span>
            <span class="ts-swatch" style="background:${escapeHtml(tk.bgSurface || '#141619')}" title="Surface"></span>
            <span class="ts-swatch" style="background:${escapeHtml(tk.accent || '#F5F6F7')}" title="Primary Accent"></span>
            <span class="ts-swatch" style="background:${escapeHtml(tk.accentSecondary || '#8E95A2')}" title="Secondary Accent"></span>
            <span class="ts-swatch" style="background:${escapeHtml(tk.online || '#22C55E')}" title="Online"></span>
            ${
              theme.isCustom
                ? `<div class="ts-custom-actions">
                    <button type="button" class="btn-ghost btn-xs ts-edit-btn">Edit</button>
                    <button type="button" class="btn-danger-outline btn-xs ts-del-btn">✕</button>
                  </div>`
                : ''
            }
          </div>
        `;
        card.onclick = () => persistThemePatch({ activeThemeId: theme.id });
        card.querySelector('.ts-edit-btn')?.addEventListener('click', (e) => {
          e.stopPropagation();
          loadThemeIntoBuilder(theme);
          studioActiveTab = 'custom';
          renderThemeStudio();
        });
        card.querySelector('.ts-del-btn')?.addEventListener('click', async (e) => {
          e.stopPropagation();
          const nextCustom = (settings.customThemes || []).filter((c) => c.id !== theme.id);
          const nextActive = settings.activeThemeId === theme.id ? 'loom-monochrome' : settings.activeThemeId;
          await persistThemePatch({ customThemes: nextCustom, activeThemeId: nextActive });
        });
        grid.appendChild(card);
      }
    }
  }

  // Render Per-Window Colour & Text Colour Controls
  const winGrid = el('ts-window-colors-grid');
  if (winGrid) {
    const winColors = settings.windowColors || {};
    const winTextColors = settings.windowTextColors || {};
    winGrid.innerHTML = '';
    for (const slot of WINDOW_SLOTS) {
      const currentVal = normaliseHex(winColors[slot.key], '');
      const currentText = normaliseHex(winTextColors[slot.key], '');
      const pickerDefault = currentVal || activeTheme.tokens?.bgSurface || '#141619';
      const textPickerDefault = currentText || activeTheme.tokens?.ink || '#F5F6F7';
      const row = document.createElement('div');
      row.className = 'ts-window-row';
      row.innerHTML = `
        <div class="ts-window-meta">
          <strong>${escapeHtml(slot.label)}</strong>
          <span class="hint">${escapeHtml(slot.defaultHint)}</span>
        </div>
        <div class="ts-window-controls">
          <div class="ts-window-inputs">
            <span class="ts-input-tag mono">BG</span>
            <input type="color" class="ts-color-picker ts-bg-picker" value="${escapeHtml(pickerDefault)}" title="Window colour for ${escapeHtml(slot.label)}" />
            <input type="text" class="ts-hex-input ts-bg-hex mono" value="${escapeHtml(currentVal)}" placeholder="Default" maxlength="7" />
            <button type="button" class="btn-ghost btn-xs ts-win-clear" title="Reset window colour" ${currentVal ? '' : 'disabled'}>Reset</button>
          </div>
          <div class="ts-window-inputs">
            <span class="ts-input-tag mono">TXT</span>
            <input type="color" class="ts-color-picker ts-txt-picker" value="${escapeHtml(textPickerDefault)}" title="Text colour for ${escapeHtml(slot.label)} (leave Auto for smart contrast)" />
            <input type="text" class="ts-hex-input ts-txt-hex mono" value="${escapeHtml(currentText)}" placeholder="Auto" maxlength="7" />
            <button type="button" class="btn-ghost btn-xs ts-txt-clear" title="Use automatic contrast text colour" ${currentText ? '' : 'disabled'}>Auto</button>
          </div>
        </div>
      `;

      const bgPicker = row.querySelector('.ts-bg-picker');
      const bgHex = row.querySelector('.ts-bg-hex');
      const bgClear = row.querySelector('.ts-win-clear');
      const txtPicker = row.querySelector('.ts-txt-picker');
      const txtHex = row.querySelector('.ts-txt-hex');
      const txtClear = row.querySelector('.ts-txt-clear');

      const applySlotBg = async (hex) => {
        const nextWin = { ...(state.settings?.windowColors || {}), [slot.key]: hex };
        await persistThemePatch({ windowColors: nextWin });
      };
      const applySlotTxt = async (hex) => {
        const nextTxt = { ...(state.settings?.windowTextColors || {}), [slot.key]: hex };
        await persistThemePatch({ windowTextColors: nextTxt });
      };

      bgPicker.addEventListener('input', (e) => {
        bgHex.value = e.target.value.toUpperCase();
        applyThemeToDocument({
          ...(state.settings || {}),
          windowColors: { ...(state.settings?.windowColors || {}), [slot.key]: e.target.value.toUpperCase() },
        });
      });
      bgPicker.addEventListener('change', (e) => applySlotBg(e.target.value.toUpperCase()));
      bgHex.addEventListener('change', (e) => {
        const clean = normaliseHex(e.target.value, '');
        if (!e.target.value.trim()) applySlotBg('');
        else if (clean) applySlotBg(clean);
      });
      bgClear.addEventListener('click', () => applySlotBg(''));

      txtPicker.addEventListener('input', (e) => {
        txtHex.value = e.target.value.toUpperCase();
        applyThemeToDocument({
          ...(state.settings || {}),
          windowTextColors: { ...(state.settings?.windowTextColors || {}), [slot.key]: e.target.value.toUpperCase() },
        });
      });
      txtPicker.addEventListener('change', (e) => applySlotTxt(e.target.value.toUpperCase()));
      txtHex.addEventListener('change', (e) => {
        const clean = normaliseHex(e.target.value, '');
        if (!e.target.value.trim()) applySlotTxt('');
        else if (clean) applySlotTxt(clean);
      });
      txtClear.addEventListener('click', () => applySlotTxt(''));

      winGrid.appendChild(row);
    }
  }
}

function loadThemeIntoBuilder(theme) {
  const tk = theme?.tokens || BUILTIN_THEMES[0].tokens;
  if (el('ts-builder-id')) el('ts-builder-id').value = theme.isCustom ? theme.id : '';
  if (el('ts-builder-name')) el('ts-builder-name').value = theme.isCustom ? theme.name : `${theme.name} Custom`;
  if (el('ts-build-bg')) el('ts-build-bg').value = normaliseHex(tk.bgCanvas, '#0B0C0E');
  if (el('ts-build-surface')) el('ts-build-surface').value = normaliseHex(tk.bgSurface, '#141619');
  if (el('ts-build-ink')) el('ts-build-ink').value = normaliseHex(tk.ink, '#F5F6F7');
  if (el('ts-build-ink-secondary')) el('ts-build-ink-secondary').value = normaliseHex(tk.inkSecondary, '#8E95A2');
  if (el('ts-build-accent')) el('ts-build-accent').value = normaliseHex(tk.accent, '#38BDF8');
  if (el('ts-build-secondary')) el('ts-build-secondary').value = normaliseHex(tk.accentSecondary, '#818CF8');
  if (el('ts-build-wire')) el('ts-build-wire').value = normaliseHex(tk.wireDim, '#343942');
}

function parseTomlTheme(rawText, nameInput) {
  const parsed = {};
  for (const line of String(rawText || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = trimmed.match(/^([a-zA-Z0-9_-]+)\s*=\s*["']?([^"']+)["']?/);
    if (m) parsed[m[1]] = m[2].trim();
  }
  const bgCanvas = normaliseHex(parsed.darker_background || parsed.dark_background || parsed.background, '#181414');
  const bgSurface = normaliseHex(parsed.dark_background || parsed.background, '#211B1B');
  const ink = normaliseHex(parsed.foreground || parsed.light_foreground, '#F8FAFC');
  const inkSecondary = normaliseHex(parsed.dark_foreground || parsed.muted, '#A89984');
  const accent = normaliseHex(parsed.accent || parsed.peach || parsed.cyan || parsed.blue, '#F38D70');
  const accentSecondary = normaliseHex(parsed.yellow || parsed.orange || parsed.magenta, '#F9CC6C');
  const wireDim = normaliseHex(parsed.muted || parsed.selection, '#5A5E66');
  const bgIsLight = luminance(bgCanvas) > 0.55;

  return {
    id: `toml_${Date.now()}`,
    name: (nameInput || '').trim() || 'Imported Omarchy TOML',
    category: 'Custom',
    isCustom: true,
    description: 'Imported from Omarchy colors.toml',
    tokens: {
      bgCanvas,
      bgSurface,
      bgElev: mixHex(bgSurface, bgCanvas, 0.45),
      bgHover: mixHex(bgSurface, accent, 0.14),
      border: normaliseHex(parsed.selection, mixHex(bgSurface, wireDim, 0.5)),
      borderDim: mixHex(bgSurface, bgCanvas, 0.6),
      wireDim,
      ink,
      inkSecondary,
      inkMuted: mixHex(inkSecondary, bgCanvas, 0.4),
      accent,
      accentSecondary,
      online: normaliseHex(parsed.green, bgIsLight ? '#16A34A' : '#A7C080'),
      processing: accentSecondary,
      danger: normaliseHex(parsed.red, '#EF4444'),
    },
  };
}

function parseJsonTheme(rawText, fallbackName) {
  const obj = JSON.parse(rawText);
  // Parallax ThemePreset format { name, tokens: { '--plx-bg': ... } }
  if (obj && obj.tokens && obj.tokens['--plx-bg']) {
    const tk = obj.tokens;
    const bgCanvas = normaliseHex(tk['--plx-bg'], '#0B0F19');
    const bgSurface = normaliseHex(tk['--plx-surface'] || tk['--plx-card'], '#111827');
    const accent = normaliseHex(tk['--prism-primary'] || tk['--plx-accent'], '#38BDF8');
    return {
      id: `json_${Date.now()}`,
      name: obj.name || fallbackName || 'Imported Parallax Theme',
      category: 'Custom',
      isCustom: true,
      description: obj.description || 'Imported from Parallax JSON',
      tokens: {
        bgCanvas,
        bgSurface,
        bgElev: mixHex(bgSurface, bgCanvas, 0.45),
        bgHover: mixHex(bgSurface, accent, 0.14),
        border: normaliseHex(tk['--plx-border'], '#334155'),
        borderDim: mixHex(bgSurface, bgCanvas, 0.5),
        wireDim: normaliseHex(tk['--plx-text-muted'], '#475569'),
        ink: normaliseHex(tk['--plx-text'], '#F8FAFC'),
        inkSecondary: normaliseHex(tk['--plx-text-muted'], '#94A3B8'),
        inkMuted: mixHex(normaliseHex(tk['--plx-text-muted'], '#64748B'), bgCanvas, 0.35),
        accent,
        accentSecondary: normaliseHex(tk['--prism-secondary'], '#818CF8'),
        online: normaliseHex(tk['--prism-success'], '#34D399'),
        processing: normaliseHex(tk['--prism-warning'], '#FBBF24'),
        danger: normaliseHex(tk['--prism-danger'], '#F43F5E'),
      },
    };
  }

  // Apogee palette format { name, bg, sidebar, accent, inner, middle, outer }
  if (obj && (obj.bg || obj.accent)) {
    const bgCanvas = normaliseHex(obj.bg, '#181414');
    const bgSurface = normaliseHex(obj.sidebar, mixHex(bgCanvas, '#FFFFFF', 0.05));
    const accent = normaliseHex(obj.accent || obj.core || obj.inner, '#F38D70');
    return {
      id: `json_${Date.now()}`,
      name: obj.name || fallbackName || 'Imported Apogee Theme',
      category: 'Custom',
      isCustom: true,
      description: obj.desc || 'Imported from Apogee JSON',
      tokens: {
        bgCanvas,
        bgSurface,
        bgElev: mixHex(bgSurface, bgCanvas, 0.4),
        bgHover: mixHex(bgSurface, accent, 0.14),
        border: normaliseHex(obj.border, '#403E41'),
        borderDim: mixHex(bgSurface, bgCanvas, 0.5),
        wireDim: normaliseHex(obj.outer, '#72696A'),
        ink: '#F8FAFC',
        inkSecondary: '#CBD5E1',
        inkMuted: '#64748B',
        accent,
        accentSecondary: normaliseHex(obj.middle, '#F9CC6C'),
        online: '#22C55E',
        processing: normaliseHex(obj.middle, '#FBBF24'),
        danger: '#EF4444',
      },
    };
  }
  throw new Error('Unrecognised theme JSON format');
}

export function bindThemeStudioEvents() {
  document.querySelectorAll('[data-ts-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioActiveTab = btn.dataset.tsTab;
      if (studioActiveTab === 'custom' && !el('ts-builder-name')?.value) {
        loadThemeIntoBuilder(getActiveTheme(state.settings));
      }
      renderThemeStudio();
    });
  });

  document.querySelectorAll('[data-theme-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      studioCategoryFilter = btn.dataset.themeCat;
      renderThemeStudio();
    });
  });

  el('win-style-solid-btn')?.addEventListener('click', () => persistThemePatch({ windowColorStyle: 'solid' }));
  el('win-style-tint-btn')?.addEventListener('click', () => persistThemePatch({ windowColorStyle: 'tint' }));
  el('ts-reset-windows-btn')?.addEventListener('click', () =>
    persistThemePatch({
      windowColors: { prompt: '', reasoning: '', workspace_tree: '', artifact: '', chrome: '' },
      windowTextColors: { prompt: '', reasoning: '', workspace_tree: '', artifact: '', chrome: '' },
    })
  );

  el('ts-builder-load-btn')?.addEventListener('click', () => {
    loadThemeIntoBuilder(getActiveTheme(state.settings));
  });

  el('ts-builder-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = (el('ts-builder-name')?.value || '').trim() || 'Custom Loom Theme';
    const existingId = el('ts-builder-id')?.value?.trim();
    const id = existingId || `custom_${Date.now()}`;
    const bgCanvas = normaliseHex(el('ts-build-bg')?.value, '#0B0C0E');
    const bgSurface = normaliseHex(el('ts-build-surface')?.value, '#141619');
    const ink = normaliseHex(el('ts-build-ink')?.value, '#F5F6F7');
    const inkSecondary = normaliseHex(el('ts-build-ink-secondary')?.value, mixHex(ink, bgCanvas, 0.35));
    const accent = normaliseHex(el('ts-build-accent')?.value, '#38BDF8');
    const accentSecondary = normaliseHex(el('ts-build-secondary')?.value, '#818CF8');
    const wireDim = normaliseHex(el('ts-build-wire')?.value, '#343942');

    const newTheme = {
      id,
      name,
      category: 'Custom',
      isCustom: true,
      description: 'Custom theme created in Loom Theme Studio',
      tokens: {
        bgCanvas,
        bgSurface,
        bgElev: mixHex(bgSurface, bgCanvas, 0.45),
        bgHover: mixHex(bgSurface, accent, 0.14),
        border: mixHex(bgSurface, wireDim, 0.55),
        borderDim: mixHex(bgSurface, bgCanvas, 0.55),
        wireDim,
        ink,
        inkSecondary,
        inkMuted: mixHex(inkSecondary, bgCanvas, 0.42),
        accent,
        accentSecondary,
        online: '#22C55E',
        processing: accentSecondary,
        danger: '#EF4444',
      },
    };

    const existing = Array.isArray(state.settings?.customThemes) ? state.settings.customThemes : [];
    const nextCustom = [...existing.filter((t) => t.id !== id), newTheme];
    await persistThemePatch({ customThemes: nextCustom, activeThemeId: id });
    studioActiveTab = 'browse';
    renderThemeStudio();
  });

  el('ts-import-btn')?.addEventListener('click', async () => {
    const raw = el('ts-import-input')?.value?.trim() || '';
    const name = el('ts-import-name')?.value?.trim() || '';
    const statusEl = el('ts-import-status');
    if (!raw) {
      if (statusEl) statusEl.textContent = 'Paste a colors.toml or Apogee/Parallax JSON theme first.';
      return;
    }
    try {
      const theme = raw.startsWith('{') ? parseJsonTheme(raw, name) : parseTomlTheme(raw, name);
      const existing = Array.isArray(state.settings?.customThemes) ? state.settings.customThemes : [];
      const nextCustom = [...existing, theme];
      await persistThemePatch({ customThemes: nextCustom, activeThemeId: theme.id });
      if (statusEl) statusEl.textContent = `Imported and applied "${theme.name}"!`;
      studioActiveTab = 'browse';
      renderThemeStudio();
    } catch (err) {
      if (statusEl) statusEl.textContent = `Import failed: ${err.message}`;
    }
  });

  el('ts-export-btn')?.addEventListener('click', async () => {
    const active = getActiveTheme(state.settings);
    const payload = JSON.stringify(active, null, 2);
    await navigator.clipboard.writeText(payload).catch(() => {});
    const statusEl = el('ts-import-status');
    if (statusEl) statusEl.textContent = `Copied "${active.name}" JSON to clipboard.`;
  });
}
