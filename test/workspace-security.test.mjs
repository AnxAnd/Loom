import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
  writeWorkspaceFile,
  appendWorkspaceFile,
  editWorkspaceFile,
  readWorkspaceFile,
  listWorkspaceTree,
} from '../lib/workspace.mjs';

describe('lib/workspace.mjs CRUD and path security', () => {
  let baseTempDir;
  let workspaceDir;
  let outsideDir;
  let outsideSecretPath;

  beforeEach(async () => {
    baseTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-ws-test-'));
    workspaceDir = path.join(baseTempDir, 'workspace');
    outsideDir = path.join(baseTempDir, 'outside');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    outsideSecretPath = path.join(outsideDir, 'secret.txt');
    await fs.writeFile(outsideSecretPath, 'TOP_SECRET\n', 'utf8');
  });

  afterEach(async () => {
    if (baseTempDir) {
      await fs.rm(baseTempDir, { recursive: true, force: true });
    }
  });

  it('supports writeWorkspaceFile, appendWorkspaceFile, editWorkspaceFile, readWorkspaceFile, and listWorkspaceTree', async () => {
    const written = await writeWorkspaceFile(workspaceDir, 'src/hello.txt', 'line1\nline2\n');
    assert.deepEqual(written, { path: 'src/hello.txt', bytes: 12 });

    const appended = await appendWorkspaceFile(workspaceDir, 'src/hello.txt', 'line3\nline4');
    assert.deepEqual(appended, {
      path: 'src/hello.txt',
      appendedBytes: 11,
      totalBytes: 23,
    });

    const edited = await editWorkspaceFile(workspaceDir, 'src/hello.txt', 'line2', 'lineTwo');
    assert.deepEqual(edited, { path: 'src/hello.txt', replaced: true });

    // Edit error paths: empty target, missing target, ambiguous target
    await assert.rejects(() => editWorkspaceFile(workspaceDir, 'src/hello.txt', '', 'x'), /cannot be empty/i);
    await assert.rejects(() => editWorkspaceFile(workspaceDir, 'src/hello.txt', 'missing', 'x'), /not found/i);
    await assert.rejects(() => editWorkspaceFile(workspaceDir, 'src/hello.txt', 'line', 'L'), /matched 4 times/i);

    const readAll = await readWorkspaceFile(workspaceDir, 'src/hello.txt');
    assert.equal(readAll.path, 'src/hello.txt');
    assert.equal(readAll.totalLines, 4);
    assert.equal(readAll.shownRange, '1-4');
    assert.equal(readAll.rawContent, 'line1\nlineTwo\nline3\nline4');
    assert.equal(readAll.content, '1: line1\n2: lineTwo\n3: line3\n4: line4');

    const readSlice = await readWorkspaceFile(workspaceDir, 'src/hello.txt', 2, 3);
    assert.equal(readSlice.shownRange, '2-3');
    assert.equal(readSlice.content, '2: lineTwo\n3: line3');

    // Ignored directories should be omitted by listWorkspaceTree
    await fs.mkdir(path.join(workspaceDir, '.git'), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    await fs.mkdir(path.join(workspaceDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, 'node_modules', 'pkg', 'index.js'), '', 'utf8');
    await fs.writeFile(path.join(workspaceDir, 'README.md'), '# Loom', 'utf8');

    const tree = await listWorkspaceTree(workspaceDir, '.', 3);
    assert.deepEqual(
      tree.map((e) => ({ path: e.path, type: e.type })),
      [
        { path: 'src', type: 'dir' },
        { path: 'src/hello.txt', type: 'file' },
        { path: 'README.md', type: 'file' },
      ]
    );
  });

  it('blocks lexical ../ traversal and sibling prefix collisions across all operations', async () => {
    const siblingDir = path.join(baseTempDir, 'workspace-sibling');
    await fs.mkdir(siblingDir, { recursive: true });
    await fs.writeFile(path.join(siblingDir, 'leak.txt'), 'sibling', 'utf8');

    const traversalPaths = [
      '../outside/secret.txt',
      'sub/../../outside/secret.txt',
      '../workspace-sibling/leak.txt',
    ];

    for (const p of traversalPaths) {
      await assert.rejects(() => readWorkspaceFile(workspaceDir, p), /outside the workspace/i);
      await assert.rejects(() => writeWorkspaceFile(workspaceDir, p, 'pwn'), /outside the workspace/i);
      await assert.rejects(() => appendWorkspaceFile(workspaceDir, p, 'pwn'), /outside the workspace/i);
      await assert.rejects(() => editWorkspaceFile(workspaceDir, p, 'TOP', 'BOT'), /outside the workspace/i);
      await assert.rejects(() => listWorkspaceTree(workspaceDir, p), /outside the workspace/i);
    }
  });

  it('blocks absolute paths outside the workspace', async () => {
    const outsidePaths = [outsideSecretPath, outsideDir, '/etc/passwd'];

    for (const p of outsidePaths) {
      await assert.rejects(() => readWorkspaceFile(workspaceDir, p), /outside the workspace/i);
      await assert.rejects(() => writeWorkspaceFile(workspaceDir, p, 'pwn'), /outside the workspace/i);
      await assert.rejects(() => appendWorkspaceFile(workspaceDir, p, 'pwn'), /outside the workspace/i);
      await assert.rejects(() => editWorkspaceFile(workspaceDir, p, 'a', 'b'), /outside the workspace/i);
      await assert.rejects(() => listWorkspaceTree(workspaceDir, p), /outside the workspace/i);
    }
  });

  it('blocks symlinked file and directory escapes outside the workspace', async () => {
    const fileLink = path.join(workspaceDir, 'link-to-secret.txt');
    await fs.symlink(outsideSecretPath, fileLink);

    await assert.rejects(() => readWorkspaceFile(workspaceDir, 'link-to-secret.txt'), /outside the workspace/i);
    await assert.rejects(() => writeWorkspaceFile(workspaceDir, 'link-to-secret.txt', 'overwrite'), /outside the workspace/i);
    await assert.rejects(() => appendWorkspaceFile(workspaceDir, 'link-to-secret.txt', 'append'), /outside the workspace/i);
    await assert.rejects(() => editWorkspaceFile(workspaceDir, 'link-to-secret.txt', 'TOP_SECRET', 'HACKED'), /outside the workspace/i);

    const dirLink = path.join(workspaceDir, 'escape-dir');
    await fs.symlink(outsideDir, dirLink);

    await assert.rejects(() => listWorkspaceTree(workspaceDir, 'escape-dir'), /outside the workspace/i);
    await assert.rejects(() => readWorkspaceFile(workspaceDir, 'escape-dir/secret.txt'), /outside the workspace/i);
    await assert.rejects(() => writeWorkspaceFile(workspaceDir, 'escape-dir/new-file.txt', 'created'), /outside the workspace/i);
    await assert.rejects(() => appendWorkspaceFile(workspaceDir, 'escape-dir/new-file.txt', 'appended'), /outside the workspace/i);
    await assert.rejects(() => editWorkspaceFile(workspaceDir, 'escape-dir/secret.txt', 'TOP_SECRET', 'NOPE'), /outside the workspace/i);

    // Ensure outside files remained untouched
    const secretAfter = await fs.readFile(outsideSecretPath, 'utf8');
    assert.equal(secretAfter, 'TOP_SECRET\n');
    await assert.rejects(() => fs.stat(path.join(outsideDir, 'new-file.txt')), { code: 'ENOENT' });
  });

  it('blocks dangling symlinks pointing outside the workspace', async () => {
    const danglingTarget = path.join(outsideDir, 'does-not-exist-yet.txt');
    const danglingLink = path.join(workspaceDir, 'dangling-outside.txt');
    await fs.symlink(danglingTarget, danglingLink);

    await assert.rejects(() => readWorkspaceFile(workspaceDir, 'dangling-outside.txt'), /outside the workspace/i);
    await assert.rejects(() => writeWorkspaceFile(workspaceDir, 'dangling-outside.txt', 'hijack'), /outside the workspace/i);
    await assert.rejects(() => appendWorkspaceFile(workspaceDir, 'dangling-outside.txt', 'hijack'), /outside the workspace/i);
    await assert.rejects(() => editWorkspaceFile(workspaceDir, 'dangling-outside.txt', 'a', 'b'), /outside the workspace/i);
    await assert.rejects(() => listWorkspaceTree(workspaceDir, 'dangling-outside.txt'), /outside the workspace/i);

    // Also test a path nested through a dangling directory symlink pointing outside
    const danglingDirTarget = path.join(outsideDir, 'missing-subdir');
    const danglingDirLink = path.join(workspaceDir, 'dangling-dir');
    await fs.symlink(danglingDirTarget, danglingDirLink);

    await assert.rejects(() => writeWorkspaceFile(workspaceDir, 'dangling-dir/payload.txt', 'hijack'), /outside the workspace/i);

    // Confirm nothing was created at either target
    await assert.rejects(() => fs.stat(danglingTarget), { code: 'ENOENT' });
    await assert.rejects(() => fs.stat(danglingDirTarget), { code: 'ENOENT' });
  });
});
