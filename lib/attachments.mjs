import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAX_DOC_CHARS = 120000;

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml',
  'xml', 'html', 'htm', 'css', 'scss', 'js', 'mjs', 'cjs', 'ts', 'tsx',
  'jsx', 'py', 'sh', 'bash', 'zsh', 'sql', 'log', 'ini', 'toml', 'conf',
  'cfg', 'env', 'rs', 'go', 'c', 'cpp', 'cc', 'h', 'hpp', 'java', 'rb',
  'php', 'svg', 'mmd', 'diff', 'patch', 'gd', 'tscn',
]);

const DOCX_PY_SCRIPT = `
import sys, zipfile, xml.etree.ElementTree as ET
path = sys.argv[1]
with zipfile.ZipFile(path) as z:
    xml_bytes = z.read('word/document.xml')
root = ET.fromstring(xml_bytes)
ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
lines = []
for p in root.findall('.//w:p', ns):
    parts = [t.text for t in p.findall('.//w:t', ns) if t.text]
    if parts:
        lines.append(''.join(parts))
print('\\n'.join(lines))
`;

function clampExtractedText(rawText) {
  const clean = String(rawText || '').replace(/\0/g, '').trim();
  const totalChars = clean.length;
  const truncated = totalChars > MAX_DOC_CHARS;
  const text = truncated
    ? `${clean.slice(0, MAX_DOC_CHARS)}\n\n[Truncated to ${MAX_DOC_CHARS.toLocaleString()} chars from ${totalChars.toLocaleString()} chars]`
    : clean;
  const lines = text ? text.split(/\r?\n/).length : 0;
  return { text, chars: totalChars, lines, truncated };
}

export async function extractDocumentAttachment({ name, base64 }) {
  const safeName = path.basename(String(name || 'document.txt'));
  const ext = path.extname(safeName).replace(/^\./, '').toLowerCase() || 'txt';
  if (!base64 || typeof base64 !== 'string') {
    throw new Error('Missing file payload.');
  }

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) {
    throw new Error(`File "${safeName}" is empty.`);
  }
  if (buffer.length > 25 * 1024 * 1024) {
    throw new Error(`File "${safeName}" exceeds the 25 MB upload limit.`);
  }

  let extracted = '';

  if (ext === 'pdf') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-doc-'));
    const tmpPath = path.join(tmpDir, 'input.pdf');
    try {
      await fs.writeFile(tmpPath, buffer);
      try {
        const { stdout } = await execFileAsync('pdftotext', ['-layout', '-enc', 'UTF-8', tmpPath, '-'], {
          maxBuffer: 16 * 1024 * 1024,
          timeout: 20000,
        });
        extracted = stdout;
      } catch {
        const { stdout } = await execFileAsync('pdftotext', ['-enc', 'UTF-8', tmpPath, '-'], {
          maxBuffer: 16 * 1024 * 1024,
          timeout: 20000,
        });
        extracted = stdout;
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  } else if (ext === 'docx') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-doc-'));
    const tmpPath = path.join(tmpDir, 'input.docx');
    try {
      await fs.writeFile(tmpPath, buffer);
      const { stdout } = await execFileAsync('python3', ['-c', DOCX_PY_SCRIPT, tmpPath], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 20000,
      });
      extracted = stdout;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  } else if (TEXT_EXTENSIONS.has(ext)) {
    extracted = buffer.toString('utf8');
  } else {
    // Fallback: inspect first 4 KB for null bytes to see if it is plain UTF-8 text
    const sample = buffer.subarray(0, 4096);
    if (sample.includes(0)) {
      throw new Error(`Unsupported binary format ".${ext}". Supported formats: images, PDF, DOCX, and text/code files.`);
    }
    extracted = buffer.toString('utf8');
  }

  const stats = clampExtractedText(extracted);
  if (!stats.text) {
    throw new Error(`No readable text could be extracted from "${safeName}".`);
  }

  return {
    name: safeName,
    ext,
    sizeBytes: buffer.length,
    ...stats,
  };
}
