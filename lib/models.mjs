import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readSettings, writeSettings } from './config.mjs';

const execFileAsync = promisify(execFile);

export const LLAMA_DIR = process.env.LOOM_LLAMA_DIR || path.join(os.homedir(), 'llama.cpp');
export const MODELS_DIR = path.join(LLAMA_DIR, 'models');
export const PRESETS_FILE = path.join(LLAMA_DIR, 'model-configs.ini');
export const PRESET_REF_FILE = path.join(LLAMA_DIR, 'reference-model-configs.ini');
export const LLAMA_SERVICE = 'llama-server.service';

const GGUF_MAGIC = Buffer.from('GGUF', 'ascii');
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const activeDownloads = new Map();

function sanitisePresetSlug(raw) {
  return String(raw || 'local-model')
    .toLowerCase()
    .replace(/\.gguf$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'local-model';
}

function sanitiseFilename(name) {
  const base = path.basename(String(name || ''));
  if (!base || base === '.' || base === '..' || !base.endsWith('.gguf')) {
    throw new Error('Invalid GGUF filename');
  }
  return base;
}

async function fileExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function verifyGgufHeader(filePath) {
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(4);
    await fh.read(buf, 0, 4, 0);
    return buf.equals(GGUF_MAGIC);
  } finally {
    await fh.close();
  }
}

export async function getHardwareInfo() {
  const ramTotalBytes = os.totalmem();
  const ramFreeBytes = os.freemem();
  const cpuCores = os.cpus().length;

  let vramTotalBytes = 0;
  let vramUsedBytes = 0;
  let gpuName = 'CPU / System RAM';
  let gpuVendor = 'none';

  // 1. Linux DRM sysfs (AMD ROCm / Intel GPU)
  try {
    const drmCards = await fs.readdir('/sys/class/drm');
    for (const entry of drmCards) {
      if (!/^card\d+$/.test(entry)) continue;
      const devDir = path.join('/sys/class/drm', entry, 'device');
      const totalPath = path.join(devDir, 'mem_info_vram_total');
      if (await fileExists(totalPath)) {
        const total = Number((await fs.readFile(totalPath, 'utf8')).trim()) || 0;
        if (total > vramTotalBytes) {
          vramTotalBytes = total;
          const usedPath = path.join(devDir, 'mem_info_vram_used');
          if (await fileExists(usedPath)) {
            vramUsedBytes = Number((await fs.readFile(usedPath, 'utf8')).trim()) || 0;
          }
          const vendorPath = path.join(devDir, 'vendor');
          const vendor = (await fs.readFile(vendorPath, 'utf8').catch(() => '')).trim();
          if (vendor === '0x1002') {
            gpuName = 'AMD Radeon GPU (ROCm)';
            gpuVendor = 'amd';
          } else if (vendor === '0x8086') {
            gpuName = 'Intel Arc / GPU';
            gpuVendor = 'intel';
          } else {
            gpuName = 'Dedicated GPU';
            gpuVendor = 'other';
          }
        }
      }
    }
  } catch {
    // Fallback below
  }

  // 2. NVIDIA nvidia-smi (Linux & Windows)
  if (vramTotalBytes === 0) {
    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        ['--query-gpu=name,memory.total,memory.used', '--format=csv,noheader,nounits'],
        { timeout: 3000 }
      );
      const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        const parts = line.split(',').map((p) => p.trim());
        const name = parts[0];
        const totalMiB = Number(parts[1]) || 0;
        const usedMiB = Number(parts[2]) || 0;
        const totalBytes = totalMiB * MIB;
        if (totalBytes > vramTotalBytes) {
          vramTotalBytes = totalBytes;
          vramUsedBytes = usedMiB * MIB;
          gpuName = name ? `${name} (CUDA)` : 'NVIDIA GPU (CUDA)';
          gpuVendor = 'nvidia';
        }
      }
    } catch {
      // nvidia-smi not available
    }
  }

  // 3. Apple Silicon unified memory (macOS arm64)
  if (vramTotalBytes === 0 && process.platform === 'darwin' && process.arch === 'arm64') {
    vramTotalBytes = Math.round(ramTotalBytes * 0.75);
    vramUsedBytes = Math.round((ramTotalBytes - ramFreeBytes) * 0.75);
    gpuName = 'Apple Silicon (Unified / Metal)';
    gpuVendor = 'apple';
  }

  let diskFreeBytes = 0;
  let diskTotalBytes = 0;
  // Probe MODELS_DIR -> LLAMA_DIR -> home directory so fresh installs report free space
  for (const candidate of [MODELS_DIR, LLAMA_DIR, os.homedir()]) {
    try {
      const st = await fs.statfs(candidate);
      diskFreeBytes = Number(st.bavail) * Number(st.bsize);
      diskTotalBytes = Number(st.blocks) * Number(st.bsize);
      break;
    } catch {
      // Directory does not exist yet; try next fallback path
    }
  }

  return {
    gpuName,
    gpuVendor,
    vramDetected: vramTotalBytes > 0,
    vramTotalBytes,
    vramUsedBytes,
    vramTotalGiB: +(vramTotalBytes / GIB).toFixed(2),
    ramTotalBytes,
    ramFreeBytes,
    ramTotalGiB: +(ramTotalBytes / GIB).toFixed(2),
    cpuCores,
    diskFreeBytes,
    diskTotalBytes,
    diskFreeGiB: +(diskFreeBytes / GIB).toFixed(2),
  };
}

// --- INI parser & writer for model-configs.ini ---

export function parsePresetsIni(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const preamble = [];
  let versionLine = 'version = 1';
  let sawFirstSection = false;
  const sections = [];
  let current = null;
  let pendingComments = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const secMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      sawFirstSection = true;
      current = {
        name: secMatch[1].trim(),
        comments: [...pendingComments],
        entries: [],
      };
      pendingComments = [];
      sections.push(current);
      continue;
    }

    if (!sawFirstSection) {
      if (/^version\s*=/.test(trimmed)) {
        versionLine = trimmed;
      } else if (trimmed !== '' || preamble.length > 0) {
        preamble.push(line);
      }
      continue;
    }

    if (trimmed === '' || trimmed.startsWith(';') || trimmed.startsWith('#')) {
      if (trimmed !== '') pendingComments.push(line);
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx !== -1 && current) {
      const key = line.slice(0, eqIdx).trim();
      const value = line.slice(eqIdx + 1).trim();
      current.entries.push({ key, value });
    }
  }

  return { preamble, versionLine, sections };
}

export function serialisePresetsIni(parsed) {
  const out = [];
  if (parsed.preamble.length > 0) {
    out.push(...parsed.preamble);
    if (out[out.length - 1] !== '') out.push('');
  }
  out.push(parsed.versionLine || 'version = 1');
  out.push('');

  for (const sec of parsed.sections) {
    for (const c of sec.comments || []) {
      out.push(c);
    }
    out.push(`[${sec.name}]`);
    for (const { key, value } of sec.entries) {
      out.push(`${key} = ${value}`);
    }
    out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

async function readPresetsIni() {
  try {
    const raw = await fs.readFile(PRESETS_FILE, 'utf8');
    return parsePresetsIni(raw);
  } catch {
    return {
      preamble: [
        '; Loom preset config for llama-server (--models-preset)',
      ],
      versionLine: 'version = 1',
      sections: [
        {
          name: '*',
          comments: [],
          entries: [
            { key: 'ngl', value: '999' },
            { key: 't', value: '8' },
            { key: 'b', value: '2048' },
            { key: 'flash-attn', value: 'on' },
            { key: 'cache-type-k', value: 'q8_0' },
            { key: 'cache-type-v', value: 'q8_0' },
            { key: 'jinja', value: 'true' },
            { key: 'seed', value: '42' },
          ],
        },
      ],
    };
  }
}

function getEntry(section, key) {
  return section.entries.find((e) => e.key === key)?.value ?? null;
}

function setEntry(section, key, value) {
  const existing = section.entries.find((e) => e.key === key);
  if (existing) existing.value = String(value);
  else section.entries.push({ key, value: String(value) });
}

function removeEntry(section, key) {
  section.entries = section.entries.filter((e) => e.key !== key);
}

// --- Local inventory ---

export async function listLocalModels(llamaStatus = { online: false, models: [] }) {
  const [ini, entries, hw] = await Promise.all([
    readPresetsIni(),
    fs.readdir(MODELS_DIR, { withFileTypes: true }).catch(() => []),
    getHardwareInfo(),
  ]);

  const activeMap = new Map();
  for (const m of llamaStatus.models || []) {
    activeMap.set(m.id, m);
  }

  const presetSections = ini.sections.filter((s) => s.name !== '*');
  const mmprojReferenced = new Set();
  for (const s of presetSections) {
    const mm = getEntry(s, 'mmproj');
    if (mm) mmprojReferenced.add(path.resolve(mm));
  }

  const ggufFiles = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.gguf')) continue;
    if (ent.name.startsWith('ggml-vocab-')) continue;
    const fullPath = path.join(MODELS_DIR, ent.name);
    const stat = await fs.stat(fullPath).catch(() => null);
    if (!stat) continue;
    ggufFiles.push({
      filename: ent.name,
      path: fullPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      isMmproj: /mmproj/i.test(ent.name) || mmprojReferenced.has(path.resolve(fullPath)),
    });
  }

  const downloadingFiles = new Set();
  for (const job of activeDownloads.values()) {
    if (job.status === 'downloading') {
      downloadingFiles.add(job.filename);
      if (job.mmprojFilename) downloadingFiles.add(job.mmprojFilename);
    }
  }

  const models = [];
  const usedMmproj = new Set();

  for (const f of ggufFiles) {
    if (f.isMmproj) continue;
    const resolved = path.resolve(f.path);
    const matchingPresets = presetSections.filter((s) => {
      const mp = getEntry(s, 'model');
      return mp && path.resolve(mp) === resolved;
    });

    const linkedMmprojPaths = new Set();
    for (const s of matchingPresets) {
      const mm = getEntry(s, 'mmproj');
      if (mm) linkedMmprojPaths.add(path.resolve(mm));
    }

    const mmprojFiles = [];
    for (const mmPath of linkedMmprojPaths) {
      usedMmproj.add(mmPath);
      const found = ggufFiles.find((g) => path.resolve(g.path) === mmPath);
      if (found) mmprojFiles.push(found);
    }

    const totalSizeBytes =
      f.sizeBytes + mmprojFiles.reduce((acc, m) => acc + m.sizeBytes, 0);

    const presetsInfo = matchingPresets.map((s) => {
      const live = activeMap.get(s.name);
      return {
        id: s.name,
        ctx: Number(getEntry(s, 'c')) || 0,
        loadOnStartup: getEntry(s, 'load-on-startup') === 'true',
        loaded: live?.status?.value === 'loaded',
        hasVision: Boolean(getEntry(s, 'mmproj')),
        specType: getEntry(s, 'spec-type') || null,
        fit: getEntry(s, 'fit') === 'on',
      };
    });

    models.push({
      id: f.filename,
      filename: f.filename,
      path: f.path,
      sizeBytes: f.sizeBytes,
      totalSizeBytes,
      mmproj: mmprojFiles.map((m) => ({
        filename: m.filename,
        path: m.path,
        sizeBytes: m.sizeBytes,
      })),
      presets: presetsInfo,
      isLoaded: presetsInfo.some((p) => p.loaded),
      isStartup: presetsInfo.some((p) => p.loadOnStartup),
      isDownloading: downloadingFiles.has(f.filename),
      hasVision: mmprojFiles.length > 0,
    });
  }

  // Surface any orphan mmproj files so users can also clean them up if needed
  for (const f of ggufFiles) {
    if (!f.isMmproj) continue;
    if (usedMmproj.has(path.resolve(f.path))) continue;
    models.push({
      id: f.filename,
      filename: f.filename,
      path: f.path,
      sizeBytes: f.sizeBytes,
      totalSizeBytes: f.sizeBytes,
      mmproj: [],
      presets: [],
      isLoaded: false,
      isStartup: false,
      isDownloading: downloadingFiles.has(f.filename),
      hasVision: false,
      isOrphanMmproj: true,
    });
  }

  models.sort((a, b) => {
    if (a.isLoaded !== b.isLoaded) return a.isLoaded ? -1 : 1;
    if (a.isStartup !== b.isStartup) return a.isStartup ? -1 : 1;
    return b.sizeBytes - a.sizeBytes;
  });

  return { hardware: hw, modelsDir: MODELS_DIR, models, downloads: listDownloads() };
}

// --- Hardware fit & Preset Reference / Model Card Optimisation ---

function extractQuantTag(filename) {
  const m = filename.match(/(UD-)?(IQ\d+_[A-Z0-9_]+|TQ\d+_[A-Z0-9_]+|Q\d+_[A-Z0-9_]+|MXFP4|BF16|F16|F32)/i);
  if (!m) return 'GGUF';
  return `${m[1] ? m[1].toUpperCase() : ''}${m[2].toUpperCase()}`;
}

function getQuantBitGroup(quantTag) {
  const q = String(quantTag || '').toUpperCase();
  const bitMatch = q.match(/(?:^|[-_])(?:IQ|TQ|Q)(\d+)/);
  if (bitMatch) {
    const bits = Number(bitMatch[1]);
    return { bits, bitLabel: `${bits}-bit` };
  }
  if (/MXFP4/.test(q)) return { bits: 4, bitLabel: '4-bit' };
  if (/BF16|F16/.test(q)) return { bits: 16, bitLabel: '16-bit' };
  if (/F32/.test(q)) return { bits: 32, bitLabel: '32-bit' };
  return { bits: 99, bitLabel: 'Other' };
}

function scoreQuantQuality(filename, sizeBytes, hw) {
  const q = extractQuantTag(filename);
  const vram = hw.vramTotalBytes > 0 ? hw.vramTotalBytes : hw.ramTotalBytes * 0.65;
  // Leave headroom for driver/compute + KV cache
  const comfortableVram = Math.max(2 * GIB, vram - 2.2 * GIB);
  const tightVram = Math.max(1 * GIB, vram - 0.6 * GIB);

  let base = 50;
  if (/Q4_K_M/i.test(q)) base = 95;
  else if (/Q4_K_XL|IQ4_NL|IQ4_XS/i.test(q)) base = 92;
  else if (/Q5_K_M|Q5_K_S|Q6_K/i.test(q)) base = 96;
  else if (/Q8_0/i.test(q)) base = 98;
  else if (/IQ3_S|Q3_K_M|Q3_K_XL/i.test(q)) base = 84;
  else if (/Q4_0|Q4_K_S/i.test(q)) base = 86;
  else if (/IQ2|Q2/i.test(q)) base = 60;
  else if (/BF16|F16/i.test(q)) base = 70;

  if (/mtp/i.test(filename)) base += 6;

  if (sizeBytes <= comfortableVram) {
    base += 100; // Fits comfortably in target memory with generous KV cache
  } else if (sizeBytes <= tightVram) {
    base += 45; // Tight fit, uses --fit
  } else if (hw.vramTotalBytes > 0 && sizeBytes <= hw.vramTotalBytes + hw.ramTotalBytes * 0.55) {
    base -= 25; // RAM spill
  } else {
    base -= 120; // Exceeds reasonable memory
  }

  return base;
}

function estimateKvBytesForCtx(ctxTokens, modelSizeBytes) {
  // Approximate q8_0 KV cache + compute scratch scaled by model size & context length
  const sizeGiB = Math.max(2, modelSizeBytes / GIB);
  const per32kGiB = Math.min(3.5, Math.max(0.75, sizeGiB * 0.14));
  return (ctxTokens / 32768) * per32kGiB * GIB;
}

export function evaluateHardwareFit(sizeBytes, mmprojBytes, hw, { targetCtx = 'auto', allowSpill = false } = {}) {
  const vram = hw.vramTotalBytes || 0;
  const diskOk = hw.diskFreeBytes === 0 || sizeBytes + mmprojBytes + 1.5 * GIB < hw.diskFreeBytes;
  const totalGpuNeed = sizeBytes + mmprojBytes;

  if (!diskOk) {
    return {
      tier: 'too_large',
      label: 'Not Enough Disk',
      diskOk: false,
      strategy: 'fit_auto',
      recommendedCtx: 32768,
      ngl: 0,
      fit: true,
    };
  }

  const parsedTargetCtx = Number(targetCtx);
  const hasExplicitCtx = Number.isFinite(parsedTargetCtx) && parsedTargetCtx >= 4096;
  const vramAfterWeights = vram > 0 ? vram - totalGpuNeed - 0.9 * GIB : -1;
  const maxCombinedPool = vram + hw.ramTotalBytes * 0.65;

  if (hasExplicitCtx) {
    const ctxK = Math.round(parsedTargetCtx / 1024);
    const kvNeed = estimateKvBytesForCtx(parsedTargetCtx, sizeBytes);
    if (vram > 0 && vramAfterWeights >= kvNeed) {
      return {
        tier: 'optimal',
        label: `Optimal Full-GPU (${ctxK}k ctx)`,
        diskOk: true,
        strategy: 'full_gpu',
        recommendedCtx: parsedTargetCtx,
        ngl: 999,
        fit: false,
      };
    }
    if (totalGpuNeed + kvNeed * 0.7 <= maxCombinedPool) {
      return {
        tier: vram > 0 && totalGpuNeed <= vram ? 'tight' : 'spill',
        label: allowSpill
          ? `GPU + RAM Spill (--fit · ${ctxK}k ctx)`
          : `Tight Fit (--fit · ${ctxK}k ctx)`,
        diskOk: true,
        strategy: 'fit_auto',
        recommendedCtx: parsedTargetCtx,
        ngl: vram > 0 ? 999 : 0,
        fit: true,
      };
    }
    return {
      tier: 'too_large',
      label: `Exceeds VRAM + RAM (${ctxK}k ctx)`,
      diskOk: true,
      strategy: 'fit_auto',
      recommendedCtx: parsedTargetCtx,
      ngl: vram > 0 ? 999 : 0,
      fit: true,
    };
  }

  // Auto tiers: unlock 96k/128k full-GPU automatically for smaller models with abundant VRAM headroom
  if (vramAfterWeights >= 7.5 * GIB) {
    return {
      tier: 'optimal',
      label: 'Optimal Full-GPU (128k ctx)',
      diskOk: true,
      strategy: 'full_gpu',
      recommendedCtx: 131072,
      ngl: 999,
      fit: false,
    };
  }
  if (vramAfterWeights >= 5.5 * GIB) {
    return {
      tier: 'optimal',
      label: 'Optimal Full-GPU (96k ctx)',
      diskOk: true,
      strategy: 'full_gpu',
      recommendedCtx: 98304,
      ngl: 999,
      fit: false,
    };
  }
  if (vramAfterWeights >= 4.0 * GIB) {
    return {
      tier: 'optimal',
      label: 'Optimal Full-GPU (64k ctx)',
      diskOk: true,
      strategy: 'full_gpu',
      recommendedCtx: 65536,
      ngl: 999,
      fit: false,
    };
  }
  if (vramAfterWeights >= 2.2 * GIB) {
    return {
      tier: 'optimal',
      label: 'Optimal Full-GPU (48k ctx)',
      diskOk: true,
      strategy: 'full_gpu',
      recommendedCtx: 49152,
      ngl: 999,
      fit: false,
    };
  }
  if (vramAfterWeights >= 0.8 * GIB) {
    return {
      tier: 'optimal',
      label: 'Full-GPU (32k ctx)',
      diskOk: true,
      strategy: 'full_gpu',
      recommendedCtx: 32768,
      ngl: 999,
      fit: false,
    };
  }
  if (totalGpuNeed < maxCombinedPool) {
    const spillCtx = allowSpill ? 65536 : 32768;
    const spillK = Math.round(spillCtx / 1024);
    return {
      tier: vram > 0 && totalGpuNeed <= vram ? 'tight' : 'spill',
      label: vram === 0
        ? `CPU / System RAM (--fit · ${spillK}k ctx)`
        : totalGpuNeed <= vram
          ? `Tight GPU (--fit · ${spillK}k ctx)`
          : `GPU + RAM Spill (--fit · ${spillK}k ctx)`,
      diskOk: true,
      strategy: 'fit_auto',
      recommendedCtx: spillCtx,
      ngl: vram > 0 ? 999 : 0,
      fit: true,
    };
  }

  return {
    tier: 'too_large',
    label: 'Exceeds VRAM + RAM',
    diskOk: true,
    strategy: 'fit_auto',
    recommendedCtx: 16384,
    ngl: 0,
    fit: true,
  };
}

function detectSamplerAndFamily(repoId, filename, readmeText) {
  const hay = `${repoId} ${filename}`.toLowerCase();
  const readme = String(readmeText || '');

  // Defaults
  let family = 'General GGUF';
  let temp = 0.7;
  let topP = 0.95;
  let topK = 40;
  let minP = 0.05;
  let presencePenalty = 0.0;
  let repeatPenalty = 1.0;
  let reasoningEffort = 'medium';

  if (/swift|qwen4|qwen3\.8|qwen3\.6|qwen3\.5|qwen3/i.test(hay)) {
    family = /swift/i.test(hay) ? 'Swift / Qwen3.8' : /qwen4/i.test(hay) ? 'Qwen 4' : 'Qwen 3.x';
    temp = 1.0;
    topP = 0.95;
    topK = 20;
    minP = 0.0;
    presencePenalty = 0.0;
    repeatPenalty = 1.0;
    reasoningEffort = 'xhigh';
  } else if (/gemma-?4|gemma4/i.test(hay)) {
    family = 'Gemma 4';
    temp = 1.0;
    topP = 0.95;
    topK = 64;
    minP = 0.05;
    repeatPenalty = 1.0;
    reasoningEffort = 'medium';
  } else if (/granite/i.test(hay)) {
    family = 'Granite';
    temp = 1.0;
    topP = 0.95;
    topK = 40;
    minP = 0.0;
    reasoningEffort = 'high';
  } else if (/deepseek|r1/i.test(hay)) {
    family = 'DeepSeek';
    temp = 0.6;
    topP = 0.95;
    topK = 40;
    minP = 0.0;
    reasoningEffort = 'high';
  } else if (/llama-?3|llama-?4/i.test(hay)) {
    family = 'Llama';
    temp = 0.6;
    topP = 0.9;
    topK = 40;
    minP = 0.05;
    reasoningEffort = 'off';
  } else if (/mistral|ministral|devstral|codestral/i.test(hay)) {
    family = 'Mistral';
    temp = 0.3;
    topP = 0.95;
    topK = 40;
    minP = 0.02;
    reasoningEffort = 'off';
  }

  // Extract explicit sampler hints from README if present
  const tempMatch = readme.match(/(?:temperature|temp)\s*[:=]\s*`?([0-9]+(?:\.[0-9]+)?)`?/i);
  const topPMatch = readme.match(/top[_-]p\s*[:=]\s*`?([0-9]+(?:\.[0-9]+)?)`?/i);
  const topKMatch = readme.match(/top[_-]k\s*[:=]\s*`?([0-9]+)`?/i);
  const minPMatch = readme.match(/min[_-]p\s*[:=]\s*`?([0-9]+(?:\.[0-9]+)?)`?/i);
  if (tempMatch) temp = Math.min(2, Math.max(0, Number(tempMatch[1])));
  if (topPMatch) topP = Math.min(1, Math.max(0, Number(topPMatch[1])));
  if (topKMatch) topK = Math.min(200, Math.max(0, Number(topKMatch[1])));
  if (minPMatch) minP = Math.min(1, Math.max(0, Number(minPMatch[1])));

  return {
    family,
    temp,
    topP,
    topK,
    minP,
    presencePenalty,
    repeatPenalty,
    reasoningEffort,
  };
}

async function lookupPresetReference(repoId, filename) {
  try {
    const raw = await fs.readFile(PRESET_REF_FILE, 'utf8');
    const parsed = parsePresetsIni(raw);
    const stem = filename
      .replace(/\.gguf$/i, '')
      .replace(/-(IQ|Q)\d+[^.]*/i, '')
      .toLowerCase();
    const repoSlug = repoId.split('/').pop().replace(/-gguf$/i, '').toLowerCase();

    for (const sec of parsed.sections) {
      if (sec.name === '*') continue;
      const secModel = (getEntry(sec, 'model') || '').toLowerCase();
      if (
        sec.name.includes(stem) ||
        secModel.includes(stem) ||
        sec.name.includes(repoSlug)
      ) {
        return sec;
      }
    }
  } catch {
    // No reference file
  }
  return null;
}

export function buildOptimisedPresets({
  repoId,
  filename,
  sizeBytes,
  mmprojFilename,
  mmprojBytes = 0,
  hw,
  readmeText = '',
  presetRef = null,
  targetCtx = 'auto',
  allowSpill = false,
}) {
  const fit = evaluateHardwareFit(sizeBytes, mmprojBytes, hw, { targetCtx, allowSpill });
  const sampler = detectSamplerAndFamily(repoId, filename, readmeText);
  const hasMtp = /mtp/i.test(filename);
  const baseSlug = sanitisePresetSlug(
    filename
      .replace(/-\d{5}-of-\d{5}\.gguf$/i, '.gguf')
      .replace(/-(GSQ-RCO|UD|imatrix)?-?(IQ\d_[A-Z0-9_]+|Q\d+_[A-Z0-9_]+|BF16|F16)(-mtp)?\.gguf$/i, '')
  );
  const ctxK = Math.round(fit.recommendedCtx / 1024);
  const primaryPresetId = `${baseSlug}-${ctxK}k`;

  const modelPath = path.join(MODELS_DIR, filename);
  const mmprojPath = mmprojFilename ? path.join(MODELS_DIR, mmprojFilename) : null;

  const primaryEntries = [
    { key: 'model', value: modelPath },
  ];
  if (mmprojPath) primaryEntries.push({ key: 'mmproj', value: mmprojPath });
  primaryEntries.push({ key: 'c', value: String(fit.recommendedCtx) });
  primaryEntries.push({ key: 'np', value: '1' });

  if (fit.fit) {
    primaryEntries.push({ key: 'fit', value: 'on' });
    primaryEntries.push({ key: 'fit-ctx', value: String(fit.recommendedCtx) });
    primaryEntries.push({ key: 'fit-target', value: '256' });
    primaryEntries.push({ key: 'b', value: '512' });
    primaryEntries.push({ key: 'ngl', value: String(fit.ngl ?? 999) });
    primaryEntries.push({ key: 'cache-type-k', value: 'q8_0' });
    primaryEntries.push({ key: 'cache-type-v', value: 'q8_0' });
  } else {
    primaryEntries.push({ key: 'ngl', value: '999' });
    primaryEntries.push({ key: 'cache-type-k', value: 'q8_0' });
    primaryEntries.push({ key: 'cache-type-v', value: 'q8_0' });
  }

  if (hasMtp) {
    primaryEntries.push({ key: 'spec-type', value: 'draft-mtp' });
    primaryEntries.push({ key: 'spec-draft-n-max', value: '3' });
  }

  if (sampler.reasoningEffort && sampler.reasoningEffort !== 'off') {
    primaryEntries.push({ key: 'reasoning-effort', value: sampler.reasoningEffort });
  }
  primaryEntries.push(
    { key: 'temp', value: String(sampler.temp) },
    { key: 'top-p', value: String(sampler.topP) },
    { key: 'top-k', value: String(sampler.topK) },
    { key: 'min-p', value: String(sampler.minP) },
    { key: 'presence-penalty', value: String(sampler.presencePenalty) },
    { key: 'repeat-penalty', value: String(sampler.repeatPenalty) },
    { key: 'load-on-startup', value: 'true' }
  );

  const sections = [
    {
      name: primaryPresetId,
      comments: [
        `; Auto-optimised by Loom for ${hw.gpuName} (${hw.vramTotalGiB} GiB VRAM, ${hw.ramTotalGiB} GiB RAM) — ${fit.label}`,
      ],
      entries: primaryEntries,
    },
  ];

  // Add a fast low-thinking variant for reasoning models
  if (sampler.reasoningEffort && sampler.reasoningEffort !== 'off' && sampler.reasoningEffort !== 'low') {
    const fastId = `${primaryPresetId}-fast`;
    const fastEntries = primaryEntries
      .filter((e) => e.key !== 'load-on-startup' && e.key !== 'reasoning-effort')
      .map((e) => ({ ...e }));
    fastEntries.push({ key: 'reasoning-effort', value: 'low' });
    sections.push({
      name: fastId,
      comments: [`; Lighter thinking variant (same ${ctxK}k context) for faster responses`],
      entries: fastEntries,
    });
  }

  // Add an extended RAM-spill context preset (96k or 128k) when larger models fit tightly at lower context
  const extendedCtx = hw.ramTotalBytes >= 24 * GIB ? 131072 : 98304;
  const extendedK = Math.round(extendedCtx / 1024);
  if (
    fit.recommendedCtx < extendedCtx &&
    fit.tier !== 'too_large' &&
    hw.ramTotalBytes >= 14 * GIB &&
    (allowSpill || targetCtx === 'auto')
  ) {
    const extId = `${baseSlug}-spill-${extendedK}k`;
    const extEntries = [
      { key: 'model', value: modelPath },
    ];
    if (mmprojPath) extEntries.push({ key: 'mmproj', value: mmprojPath });
    extEntries.push(
      { key: 'c', value: String(extendedCtx) },
      { key: 'fit', value: 'on' },
      { key: 'fit-ctx', value: String(extendedCtx) },
      { key: 'fit-target', value: '256' },
      { key: 'b', value: '512' },
      { key: 'ngl', value: String(hw.vramTotalBytes > 0 ? 999 : 0) },
      { key: 'cache-type-k', value: 'q8_0' },
      { key: 'cache-type-v', value: 'q8_0' },
      { key: 'np', value: '1' }
    );
    if (hasMtp) {
      extEntries.push({ key: 'spec-type', value: 'draft-mtp' });
      extEntries.push({ key: 'spec-draft-n-max', value: '3' });
    }
    if (sampler.reasoningEffort && sampler.reasoningEffort !== 'off') {
      extEntries.push({ key: 'reasoning-effort', value: sampler.reasoningEffort });
    }
    extEntries.push(
      { key: 'temp', value: String(sampler.temp) },
      { key: 'top-p', value: String(sampler.topP) },
      { key: 'top-k', value: String(sampler.topK) },
      { key: 'min-p', value: String(sampler.minP) },
      { key: 'presence-penalty', value: String(sampler.presencePenalty) },
      { key: 'repeat-penalty', value: String(sampler.repeatPenalty) }
    );
    sections.push({
      name: extId,
      comments: [`; Extended ${extendedK}k context preset with --fit RAM spill`],
      entries: extEntries,
    });
  }

  return {
    primaryPresetId,
    fit,
    sampler,
    hasMtp,
    presetRefMatched: presetRef ? presetRef.name : null,
    sections,
  };
}

// --- Hugging Face REST API ---

function hfHeaders() {
  const headers = { Accept: 'application/json', 'User-Agent': 'Loom-Studio/1.0' };
  if (process.env.HF_TOKEN) {
    headers.Authorization = `Bearer ${process.env.HF_TOKEN}`;
  }
  return headers;
}

export async function searchHfModels(query, limit = 20) {
  const q = String(query || '').trim();
  if (!q) return { results: [] };

  const url = `https://huggingface.co/api/models?search=${encodeURIComponent(
    q
  )}&filter=gguf&sort=downloads&direction=-1&limit=${limit}`;

  const res = await fetch(url, { headers: hfHeaders(), signal: AbortSignal.timeout(12000) });
  if (!res.ok) {
    throw new Error(`Hugging Face API error (${res.status})`);
  }
  let items = await res.json();
  if (!Array.isArray(items)) items = [];

  // If user pasted an exact owner/repo and GGUF filter missed it, fetch directly
  if (items.length === 0 && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(q)) {
    const directRes = await fetch(`https://huggingface.co/api/models/${q}`, {
      headers: hfHeaders(),
      signal: AbortSignal.timeout(10000),
    });
    if (directRes.ok) {
      items = [await directRes.json()];
    }
  }

  // If user pasted a .gguf filename (e.g. Qwen4-35B-A3B-GSQ-RCO-IQ2_S-00001-of-00002.gguf),
  // strip extension/shards/quant tags and retry repository search.
  if (items.length === 0 && (/\.gguf$/i.test(q) || /-\d{5}-of-\d{5}/i.test(q))) {
    const stripped = q
      .replace(/\.gguf$/i, '')
      .replace(/-\d{5}-of-\d{5}$/i, '')
      .replace(/-(?:IQ\d_[A-Z0-9_]+|Q\d+_[A-Z0-9_]+|BF16|F16)(?:-mtp)?$/i, '')
      .trim();
    if (stripped && stripped !== q) {
      const retryUrl = `https://huggingface.co/api/models?search=${encodeURIComponent(
        stripped
      )}&filter=gguf&sort=downloads&direction=-1&limit=${limit}`;
      const retryRes = await fetch(retryUrl, { headers: hfHeaders(), signal: AbortSignal.timeout(12000) });
      if (retryRes.ok) {
        const retryItems = await retryRes.json();
        if (Array.isArray(retryItems)) items = retryItems;
      }
    }
  }

  const results = items.map((item) => ({
    id: item.id || item.modelId,
    author: item.author || (item.id || '').split('/')[0] || '',
    downloads: item.downloads || 0,
    likes: item.likes || 0,
    lastModified: item.lastModified || null,
    pipelineTag: item.pipeline_tag || '',
    tags: Array.isArray(item.tags) ? item.tags.slice(0, 8) : [],
  }));

  return { results };
}

export async function inspectHfRepo(repoId, { targetCtx = 'auto', allowSpill = false } = {}) {
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(String(repoId || ''))) {
    throw new Error('Invalid Hugging Face repository ID');
  }

  const [metaRes, readmeText, hw] = await Promise.all([
    fetch(`https://huggingface.co/api/models/${repoId}?blobs=true`, {
      headers: hfHeaders(),
      signal: AbortSignal.timeout(12000),
    }),
    fetch(`https://huggingface.co/${repoId}/raw/main/README.md`, {
      headers: hfHeaders(),
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => ''),
    getHardwareInfo(),
  ]);

  if (!metaRes.ok) {
    throw new Error(`Failed to fetch repo ${repoId} (${metaRes.status})`);
  }
  const meta = await metaRes.json();
  const siblings = Array.isArray(meta.siblings) ? meta.siblings : [];

  const allGgufs = siblings
    .filter((s) => typeof s.rfilename === 'string' && s.rfilename.toLowerCase().endsWith('.gguf'))
    .map((s) => ({
      rfilename: s.rfilename,
      filename: path.basename(s.rfilename),
      sizeBytes: Number(s.size) || Number(s.lfs?.size) || 0,
    }));

  const mmprojs = allGgufs
    .filter((f) => /mmproj/i.test(f.filename))
    .sort((a, b) => {
      const score = (n) => (/bf16|f16/i.test(n) ? 3 : /q8_0/i.test(n) ? 2 : 1);
      return score(b.filename) - score(a.filename);
    });

  const bestMmproj = mmprojs[0] || null;
  const mmprojSize = bestMmproj ? bestMmproj.sizeBytes : 0;

  // Include standalone GGUFs and shard 00001 of split GGUF models; exclude helper ngram/mmproj files and shards > 00001
  const modelFiles = allGgufs.filter((f) => {
    if (/mmproj/i.test(f.filename) || /^ngram\//i.test(f.rfilename)) return false;
    const splitMatch = f.filename.match(/-(\d{5})-of-(\d{5})\.gguf$/i);
    if (splitMatch && splitMatch[1] !== '00001') return false;
    return true;
  });

  const evaluated = modelFiles.map((f) => {
    let shardRfilenames = [f.rfilename];
    let totalShardBytes = f.sizeBytes;
    const splitMatch = f.rfilename.match(/^(.+)-(\d{5})-of-(\d{5})\.gguf$/i);
    if (splitMatch) {
      const [, prefix, , totalStr] = splitMatch;
      const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const shardRe = new RegExp(`^${escapedPrefix}-(\\d{5})-of-${totalStr}\\.gguf$`, 'i');
      const matchingShards = allGgufs
        .filter((s) => shardRe.test(s.rfilename))
        .sort((a, b) => a.rfilename.localeCompare(b.rfilename));
      if (matchingShards.length > 0) {
        shardRfilenames = matchingShards.map((s) => s.rfilename);
        totalShardBytes = matchingShards.reduce((sum, s) => sum + (s.sizeBytes || 0), 0);
      }
    }

    const quant = extractQuantTag(f.filename);
    const { bits, bitLabel } = getQuantBitGroup(quant);
    const fit = evaluateHardwareFit(totalShardBytes, mmprojSize, hw, { targetCtx, allowSpill });
    const qualityScore = scoreQuantQuality(f.filename, totalShardBytes, hw);
    return {
      rfilename: f.rfilename,
      shardRfilenames,
      shardCount: shardRfilenames.length,
      filename: f.filename,
      sizeBytes: totalShardBytes,
      quant,
      bits,
      bitLabel,
      hasMtp: /mtp/i.test(f.filename),
      fit,
      qualityScore,
    };
  });

  evaluated.sort((a, b) => b.qualityScore - a.qualityScore);
  const recommendedFile = evaluated[0] || null;
  if (recommendedFile) recommendedFile.isRecommended = true;

  const presetRef = recommendedFile
    ? await lookupPresetReference(repoId, recommendedFile.filename)
    : null;

  const optimisation = recommendedFile
    ? buildOptimisedPresets({
        repoId,
        filename: recommendedFile.filename,
        sizeBytes: recommendedFile.sizeBytes,
        mmprojFilename: bestMmproj?.filename || null,
        mmprojBytes: mmprojSize,
        hw,
        readmeText,
        presetRef,
        targetCtx,
        allowSpill,
      })
    : null;

  return {
    id: meta.id || repoId,
    downloads: meta.downloads || 0,
    likes: meta.likes || 0,
    tags: Array.isArray(meta.tags) ? meta.tags.slice(0, 12) : [],
    hardware: hw,
    mmprojs,
    bestMmproj,
    files: evaluated,
    optimisation,
  };
}

// --- Server Control Helpers ---

/**
 * Check whether the llama-server systemd user unit is installed on Linux.
 * Never throws; returns false on non-Linux platforms or non-systemd environments.
 */
export async function hasLlamaSystemdService() {
  if (process.platform !== 'linux') {
    return false;
  }
  try {
    const { stdout } = await execFileAsync('systemctl', ['--user', 'cat', LLAMA_SERVICE], {
      timeout: 3000,
    });
    return Boolean(stdout && stdout.trim());
  } catch {
    return false;
  }
}

async function getLlamaSystemdActive() {
  if (!(await hasLlamaSystemdService())) {
    return false;
  }
  try {
    const { stdout } = await execFileAsync('systemctl', ['--user', 'is-active', LLAMA_SERVICE], {
      timeout: 3000,
    });
    return stdout.trim() === 'active';
  } catch {
    return false;
  }
}

/**
 * Control the llama-server systemd user service (start | stop | restart).
 * Throws a 400 error if the unit is not installed or action is invalid.
 */
export async function controlLlamaService(action) {
  if (!['start', 'stop', 'restart'].includes(action)) {
    const err = new Error('Invalid action');
    err.statusCode = 400;
    throw err;
  }
  if (!(await hasLlamaSystemdService())) {
    const err = new Error(
      'llama-server.service is not installed on this system. Start llama-server manually on port 8083 (e.g. llama-server --models-preset ~/llama.cpp/model-configs.ini --port 8083).'
    );
    err.statusCode = 400;
    throw err;
  }
  await execFileAsync('systemctl', ['--user', action, LLAMA_SERVICE]);
}

// --- Download & Auto-Setup ---

function serialiseDownloadJob(job) {
  const { proc, pollTimer, ...rest } = job;
  return rest;
}

export function listDownloads() {
  return Array.from(activeDownloads.values()).map(serialiseDownloadJob);
}

function runCurlDownload({ url, destPath, expectedBytes, job, label }) {
  return new Promise((resolve, reject) => {
    job.currentFileLabel = label;
    job.bytesDownloaded = 0;
    job.totalBytes = expectedBytes || 0;
    job.percent = 0;

    const args = ['-fL', '-C', '-', '--retry', '3', '-o', destPath, url];
    const proc = spawn('curl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    job.proc = proc;

    let lastBytes = 0;
    let lastTime = Date.now();
    let stderrTail = '';

    proc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
    });

    const timer = setInterval(async () => {
      if (job.status !== 'downloading') return;
      try {
        const st = await fs.stat(destPath);
        const now = Date.now();
        const dt = Math.max(0.1, (now - lastTime) / 1000);
        const speedBps = Math.max(0, (st.size - lastBytes) / dt);
        lastBytes = st.size;
        lastTime = now;
        job.bytesDownloaded = st.size;
        job.speedBps = Math.round(speedBps);
        if (job.totalBytes > 0) {
          job.percent = Math.min(100, +((st.size / job.totalBytes) * 100).toFixed(1));
        }
      } catch {
        // File may not exist yet in first 500ms
      }
    }, 500);
    job.pollTimer = timer;

    proc.on('close', (code) => {
      clearInterval(timer);
      job.pollTimer = null;
      job.proc = null;
      if (job.cancelled) {
        return reject(new Error('Cancelled by user'));
      }
      if (code === 0) {
        job.bytesDownloaded = job.totalBytes || job.bytesDownloaded;
        job.percent = 100;
        resolve();
      } else {
        reject(new Error(`curl exited with code ${code}: ${stderrTail.trim()}`));
      }
    });

    proc.on('error', (err) => {
      clearInterval(timer);
      job.pollTimer = null;
      job.proc = null;
      reject(err);
    });
  });
}

export async function applyOptimisedPreset({
  repoId,
  filename,
  sizeBytes,
  mmprojFilename = null,
  mmprojBytes = 0,
  setAsDefault = true,
  restartServer = true,
  targetCtx = 'auto',
  allowSpill = false,
}) {
  const hw = await getHardwareInfo();
  const presetRef = await lookupPresetReference(repoId || '', filename);
  let readmeText = '';
  if (repoId && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repoId)) {
    readmeText = await fetch(`https://huggingface.co/${repoId}/raw/main/README.md`, {
      headers: hfHeaders(),
      signal: AbortSignal.timeout(4000),
    })
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => '');
  }

  const opt = buildOptimisedPresets({
    repoId: repoId || filename,
    filename,
    sizeBytes,
    mmprojFilename,
    mmprojBytes,
    hw,
    readmeText,
    presetRef,
    targetCtx,
    allowSpill,
  });

  const ini = await readPresetsIni();
  const newNames = new Set(opt.sections.map((s) => s.name));
  const targetModelPath = path.resolve(path.join(MODELS_DIR, filename));

  // Remove old presets for the same model file or same preset name
  ini.sections = ini.sections.filter((s) => {
    if (s.name === '*') return true;
    if (newNames.has(s.name)) return false;
    const mp = getEntry(s, 'model');
    if (mp && path.resolve(mp) === targetModelPath) return false;
    return true;
  });

  if (setAsDefault) {
    for (const s of ini.sections) {
      if (s.name !== '*') removeEntry(s, 'load-on-startup');
    }
  } else {
    removeEntry(opt.sections[0], 'load-on-startup');
  }

  ini.sections.push(...opt.sections);
  await fs.mkdir(LLAMA_DIR, { recursive: true });
  await fs.writeFile(PRESETS_FILE, serialisePresetsIni(ini), 'utf8');

  if (setAsDefault) {
    const currentSettings = await readSettings();
    const patch = {
      defaultModel: opt.primaryPresetId,
      temperature: opt.sampler.temp,
      topP: opt.sampler.topP,
      topK: opt.sampler.topK,
      minP: opt.sampler.minP,
      reasoningEffort: opt.sampler.reasoningEffort,
      enableThinking: opt.sampler.reasoningEffort !== 'off',
    };
    if (/^You are (Loom|GemCode), a capable local coding, research, and creative assistant running on /.test(currentSettings.systemPrompt || '')) {
      patch.systemPrompt = `You are Loom, a capable local coding, research, and creative assistant running on ${opt.primaryPresetId}. Be direct, accurate, and practical.`;
    }
    await writeSettings(patch);
  }

  const systemdAvailable = await hasLlamaSystemdService();
  if (restartServer && systemdAvailable) {
    const isRunning = await getLlamaSystemdActive();
    if (setAsDefault || isRunning) {
      await controlLlamaService('restart');
    }
  }

  return systemdAvailable ? opt : { ...opt, systemdSkipped: true };
}

export async function startModelDownload({
  repoId,
  rfilename,
  shardRfilenames = null,
  sizeBytes = 0,
  mmprojRfilename = null,
  mmprojSizeBytes = 0,
  setAsDefault = true,
  autoOptimise = true,
  targetCtx = 'auto',
  allowSpill = false,
}) {
  if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(String(repoId || ''))) {
    throw new Error('Invalid Hugging Face repository ID');
  }
  const filename = sanitiseFilename(rfilename);
  const shardList = Array.isArray(shardRfilenames) && shardRfilenames.length > 0
    ? shardRfilenames
    : [rfilename];
  const mmprojFilename = mmprojRfilename ? sanitiseFilename(mmprojRfilename) : null;

  for (const job of activeDownloads.values()) {
    if (job.status === 'downloading' && job.filename === filename) {
      throw new Error(`Already downloading ${filename}`);
    }
  }

  const hw = await getHardwareInfo();
  const neededBytes = Number(sizeBytes) + Number(mmprojSizeBytes) + 1.5 * GIB;
  if (hw.diskFreeBytes > 0 && neededBytes > hw.diskFreeBytes) {
    throw new Error(
      `Insufficient disk space: need ${(neededBytes / GIB).toFixed(1)} GiB free, have ${hw.diskFreeGiB} GiB`
    );
  }

  await fs.mkdir(MODELS_DIR, { recursive: true });

  const jobId = `dl_${Date.now()}`;
  const job = {
    id: jobId,
    repoId,
    filename,
    rfilename,
    sizeBytes: Number(sizeBytes) || 0,
    mmprojFilename,
    mmprojRfilename,
    mmprojSizeBytes: Number(mmprojSizeBytes) || 0,
    status: 'downloading',
    stage: 'Downloading model',
    currentFileLabel: filename,
    bytesDownloaded: 0,
    totalBytes: Number(sizeBytes) || 0,
    percent: 0,
    speedBps: 0,
    error: null,
    presetId: null,
    startedAt: Date.now(),
    finishedAt: null,
    cancelled: false,
    proc: null,
    pollTimer: null,
  };
  activeDownloads.set(jobId, job);

  // Run pipeline asynchronously
  (async () => {
    try {
      const destMain = path.join(MODELS_DIR, filename);
      let totalDownloadedBytes = 0;
      for (let idx = 0; idx < shardList.length; idx++) {
        const shardRf = shardList[idx];
        const shardName = sanitiseFilename(shardRf);
        const destShard = path.join(MODELS_DIR, shardName);
        const urlShard = `https://huggingface.co/${repoId}/resolve/main/${shardRf}`;
        if (shardList.length > 1) {
          job.stage = `Downloading shard ${idx + 1}/${shardList.length}`;
        }
        await runCurlDownload({
          url: urlShard,
          destPath: destShard,
          expectedBytes: shardList.length === 1 ? job.sizeBytes : 0,
          job,
          label: shardName,
        });
        const validShard = await verifyGgufHeader(destShard);
        if (!validShard) {
          throw new Error(`Downloaded file ${shardName} is not a valid GGUF binary`);
        }
        const st = await fs.stat(destShard).catch(() => null);
        if (st) totalDownloadedBytes += st.size;
      }

      if (mmprojRfilename && mmprojFilename) {
        job.stage = 'Downloading vision projector';
        const destMmproj = path.join(MODELS_DIR, mmprojFilename);
        const urlMmproj = `https://huggingface.co/${repoId}/resolve/main/${mmprojRfilename}`;
        await runCurlDownload({
          url: urlMmproj,
          destPath: destMmproj,
          expectedBytes: job.mmprojSizeBytes,
          job,
          label: mmprojFilename,
        });
        const validMm = await verifyGgufHeader(destMmproj);
        if (!validMm) {
          throw new Error(`Downloaded file ${mmprojFilename} is not a valid GGUF binary`);
        }
      }

      const statMm = mmprojFilename
        ? await fs.stat(path.join(MODELS_DIR, mmprojFilename)).catch(() => null)
        : null;

      if (autoOptimise) {
        job.stage = 'Configuring optimised presets & restarting llama-server';
        const opt = await applyOptimisedPreset({
          repoId,
          filename,
          sizeBytes: totalDownloadedBytes || job.sizeBytes,
          mmprojFilename,
          mmprojBytes: statMm ? statMm.size : 0,
          setAsDefault,
          restartServer: true,
          targetCtx,
          allowSpill,
        });
        job.presetId = opt.primaryPresetId;
      }

      job.status = 'completed';
      job.stage = 'Ready';
      job.percent = 100;
      job.finishedAt = Date.now();
    } catch (err) {
      job.status = job.cancelled ? 'cancelled' : 'error';
      job.error = err?.message || String(err);
      job.finishedAt = Date.now();
    }
  })();

  return serialiseDownloadJob(job);
}

export async function cancelDownload(jobId) {
  const job = activeDownloads.get(jobId);
  if (!job) throw new Error('Download job not found');
  if (job.status !== 'downloading') {
    activeDownloads.delete(jobId);
    return { removed: true };
  }
  job.cancelled = true;
  if (job.proc) {
    job.proc.kill('SIGTERM');
  }
  return serialiseDownloadJob(job);
}

// --- Full Model Removal ---

export async function deleteModelCompletely(filenameInput) {
  const filename = sanitiseFilename(filenameInput);
  const targetPath = path.resolve(path.join(MODELS_DIR, filename));
  const ini = await readPresetsIni();

  // Check if any active download is using this file
  for (const job of activeDownloads.values()) {
    if (job.status === 'downloading' && (job.filename === filename || job.mmprojFilename === filename)) {
      await cancelDownload(job.id);
    }
  }

  // Determine which presets reference this file and which mmproj files belong to it
  const removedPresets = [];
  const candidateMmprojs = new Set();
  const keptSections = [];

  for (const sec of ini.sections) {
    if (sec.name === '*') {
      keptSections.push(sec);
      continue;
    }
    const mp = getEntry(sec, 'model');
    const mm = getEntry(sec, 'mmproj');
    if (mp && path.resolve(mp) === targetPath) {
      removedPresets.push(sec.name);
      if (mm) candidateMmprojs.add(path.resolve(mm));
    } else {
      keptSections.push(sec);
    }
  }

  // Stop llama-server first if running, so file handles & 8+ GiB RAM/VRAM are released cleanly
  const systemdAvailable = await hasLlamaSystemdService();
  const wasRunning = systemdAvailable ? await getLlamaSystemdActive() : false;
  if (systemdAvailable && wasRunning) {
    await controlLlamaService('stop');
  }

  const deletedFiles = [];
  if (await fileExists(targetPath)) {
    await fs.rm(targetPath, { force: true });
    deletedFiles.push(filename);
  }

  // Only delete mmproj files that are not referenced by any remaining preset
  const stillReferencedMmprojs = new Set();
  for (const sec of keptSections) {
    if (sec.name === '*') continue;
    const mm = getEntry(sec, 'mmproj');
    if (mm) stillReferencedMmprojs.add(path.resolve(mm));
  }
  for (const mmPath of candidateMmprojs) {
    if (!stillReferencedMmprojs.has(mmPath) && mmPath.startsWith(path.resolve(MODELS_DIR))) {
      if (await fileExists(mmPath)) {
        await fs.rm(mmPath, { force: true });
        deletedFiles.push(path.basename(mmPath));
      }
    }
  }

  // Ensure a remaining preset is marked load-on-startup = true if any remain
  const remainingModelSections = keptSections.filter((s) => s.name !== '*');
  let nextDefaultPreset = null;
  if (remainingModelSections.length > 0) {
    let startupSec = remainingModelSections.find((s) => getEntry(s, 'load-on-startup') === 'true');
    if (!startupSec) {
      startupSec = remainingModelSections[0];
      setEntry(startupSec, 'load-on-startup', 'true');
    }
    nextDefaultPreset = startupSec.name;
  }

  ini.sections = keptSections;
  await fs.mkdir(LLAMA_DIR, { recursive: true });
  await fs.writeFile(PRESETS_FILE, serialisePresetsIni(ini), 'utf8');

  // Update Loom defaultModel if it pointed to one of the removed presets
  const currentSettings = await readSettings();
  if (removedPresets.includes(currentSettings.defaultModel) && nextDefaultPreset) {
    await writeSettings({ defaultModel: nextDefaultPreset });
  }

  // Restart llama-server only if there are remaining presets to serve
  const serverRestarted = systemdAvailable && wasRunning && remainingModelSections.length > 0;
  if (serverRestarted) {
    await controlLlamaService('start');
  }

  return {
    deletedFiles,
    removedPresets,
    nextDefaultPreset,
    serverRestarted,
    ...(systemdAvailable ? {} : { systemdSkipped: true }),
  };
}
