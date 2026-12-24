import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGitService } from '../lib/git.js';
import { parseGithubRemote } from '../lib/github-api.js';

test('GitHub remote parser accepts only GitHub HTTPS/SSH repository addresses', () => {
  assert.deepEqual(parseGithubRemote('https://github.com/GYC-TT/example.git'), { owner: 'GYC-TT', repo: 'example', full: 'GYC-TT/example', htmlUrl: 'https://github.com/GYC-TT/example' });
  assert.equal(parseGithubRemote('git@github.com:GYC-TT/example.git').full, 'GYC-TT/example');
  assert.equal(parseGithubRemote('https://gitlab.com/GYC-TT/example.git'), null);
  assert.equal(parseGithubRemote('https://github.com/only-owner'), null);
});

test('plugin commits use verbatim messages without an appended newline so API-created commit objects can match local SHA', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-verbatim-')));
  try {
    fs.writeFileSync(path.join(root, 'README.md'), '# Verbatim\n');
    const git = createGitService();
    await git.initGit(root, { writeGitignore: false });
    const message = 'test: keep commit message verbatim — with UTF-8 中文';
    const result = await git.commitGit(root, message);
    assert.equal(result.committed, true);
    const raw = (await git.raw(root, ['cat-file', 'commit', 'HEAD'])).stdout;
    assert.notEqual(raw[raw.length - 1], 0x0a, 'commit message must not gain an appended newline');
    assert.ok(raw.toString('utf8').endsWith(message));
    assert.equal(raw.toString('utf8').split('\n\n').slice(1).join('\n\n'), message);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
