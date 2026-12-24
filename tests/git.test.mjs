import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assessGit, scanProject } from '../lib/assessment.js';
import { createGitService, GitSafetyError, prepareGitignore, secretFileReason, findSecretInText } from '../lib/git.js';

function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function makeProject() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-git-')));
  write(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-app', version: '1.0.0', scripts: { test: 'node --test', start: 'node src/a.js' }, dependencies: {} }, null, 2));
  write(path.join(root, 'src', 'a.js'), 'export const a = 1;\n'.repeat(40));
  write(path.join(root, 'src', 'b.js'), 'export const b = 2;\n'.repeat(40));
  write(path.join(root, 'tests', 'a.test.js'), 'import test from "node:test";\n');
  write(path.join(root, 'README.md'), '# Fixture\n\nA small but real project used for Git assessment tests.\n');
  write(path.join(root, 'node_modules', 'x', 'index.js'), '// ignored dependency\n');
  write(path.join(root, 'artifacts', 'huge.bin'), Buffer.alloc(1024, 1));
  return root;
}

test('Git assessment is explainable and recommends version management for a real software project', () => {
  const root = makeProject();
  try {
    const evidence = scanProject(root);
    assert.equal(evidence.codeFiles, 3);
    assert.equal(evidence.manifestCount, undefined);
    assert.ok(evidence.excludedPresent.includes('node_modules/'));
    assert.ok(evidence.excludedPresent.includes('artifacts/'));
    const project = { id: 'fixture', title: 'Fixture', path: root, kind: 'software' };
    const a = assessGit(project, { horizon: 'long', versionHistory: true, collaboration: true });
    assert.ok(a.git.score >= 60, `unexpected score ${a.git.score}`);
    assert.equal(a.git.verdict, 'strongly_recommended');
    assert.equal(a.git.breakdown.reduce((n, f) => n + f.points, 0), a.git.score);
    assert.match(a.git.label, /Git/);
    assert.ok(a.git.reasons.some(r => /工程实质|依赖清单/.test(r)));
    assert.ok(a.git.cautions.some(r => /node_modules|artifacts/.test(r)));
    assert.ok(a.suggestions.gitignore.includes('node_modules/'));
    assert.ok(a.suggestions.gitignore.includes('artifacts/'));
    assert.equal(a.github.recommended, true);
    assert.equal(a.github.suggestedVisibility, 'private');
    const temp = assessGit({ ...project, path: root }, { deliverable: 'temporary', horizon: 'one_off' });
    assert.equal(temp.git.verdict, 'not_needed');
    assert.equal(temp.git.score, 0);
    assert.equal(temp.github.verdict, 'not_needed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Git assessment does not force Git onto a tiny scratch note', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-scratch-'));
  try {
    write(path.join(root, 'notes.md'), '# Temporary notes\n');
    const a = assessGit({ id: 'scratch', title: 'Scratch', path: root, kind: 'documents' }, { horizon: 'one_off', plan: '一次性临时记录，用完即弃' });
    assert.equal(a.git.verdict, 'not_needed');
    assert.ok(a.git.score < 18);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('init, ignore, commit and post-commit status work; ignored artifacts never enter Git', async () => {
  const root = makeProject();
  try {
    const git = createGitService();
    const result = await git.initGit(root, { extraIgnore: ['node_modules/', 'artifacts/'] });
    assert.equal(result.alreadyInitialized, false);
    assert.equal(result.gitignore.created, true);
    assert.equal(result.status.initialized, true);
    const commit = await git.commitGit(root, 'chore: initial baseline');
    assert.equal(commit.committed, true);
    assert.match(commit.commit.hash, /^[0-9a-f]{40}$/);
    const tracked = (await git.git(root, ['ls-files'])).stdout.toString('utf8').split(/\r?\n/).filter(Boolean);
    assert.ok(tracked.includes('src/a.js'));
    assert.ok(tracked.includes('tests/a.test.js'));
    assert.ok(tracked.includes('README.md'));
    assert.ok(tracked.includes('.gitignore'));
    assert.ok(!tracked.some(p => p.startsWith('node_modules/') || p.startsWith('artifacts/')));
    const after = await git.gitStatus(root);
    assert.equal(after.initialized, true);
    assert.equal(after.clean, true);
    assert.equal(after.commitCount, 1);
    assert.equal(after.head.subject, 'chore: initial baseline');
    const second = await git.commitGit(root, 'should be clean');
    assert.equal(second.committed, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('secret files, secret content, and oversized files block before staging', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-secret-'));
  try {
    const git = createGitService({ maxFileBytes: 2000, maxCommitBytes: 100000 });
    await git.initGit(root, { writeGitignore: false });
    const credentials = path.join(root, 'credentials.json');
    write(credentials, '{"user":"demo"}');
    await assert.rejects(() => git.commitGit(root, 'must not commit credentials'), (error) => error instanceof GitSafetyError && error.code === 'UNSAFE_COMMIT' && error.issues.some(i => i.code === 'SECRET_FILE' && i.path === 'credentials.json'));
    assert.equal((await git.git(root, ['diff', '--cached', '--name-only'])).stdout.length, 0, 'blocked commit must not stage the secret file');
    fs.unlinkSync(credentials);
    const secret = ['ghp_', 'A'.repeat(36)].join('');
    write(path.join(root, 'notes.txt'), `token = '${secret}'\n`);
    await assert.rejects(() => git.commitGit(root, 'must not commit token'), (error) => error instanceof GitSafetyError && error.issues.some(i => i.code === 'SECRET_CONTENT' && i.path === 'notes.txt'));
    assert.equal((await git.git(root, ['diff', '--cached', '--name-only'])).stdout.length, 0);
    fs.unlinkSync(path.join(root, 'notes.txt'));
    write(path.join(root, 'big.txt'), 'x'.repeat(2500));
    await assert.rejects(() => git.commitGit(root, 'must not commit huge file'), (error) => error instanceof GitSafetyError && error.issues.some(i => i.code === 'LARGE_FILE' && i.path === 'big.txt'));
    assert.equal((await git.git(root, ['diff', '--cached', '--name-only'])).stdout.length, 0);
    fs.unlinkSync(path.join(root, 'big.txt'));
    write(path.join(root, 'safe.txt'), 'ordinary content\n');
    const ok = await git.commitGit(root, 'docs: add a small safe file');
    assert.equal(ok.committed, true);
    const tracked = (await git.git(root, ['log', '--all', '--pretty=format:', '--name-only'])).stdout.toString('utf8');
    assert.ok(!tracked.includes('credentials.json'));
    assert.ok(!tracked.includes('notes.txt'));
    assert.ok(tracked.includes('safe.txt'));
    assert.equal(findSecretInText(secret).startsWith('github-token'), true);
    assert.equal(secretFileReason('.env.example'), null);
    assert.equal(secretFileReason('.env'), 'env-file');
    assert.equal(findSecretInText(`token = '${['ghp_', 'B'.repeat(36)].join('')}'`), 'github-token');
    assert.equal(findSecretInText('api_key = "YOUR_API_KEY_GOES_HERE_EXAMPLE_1234567890"'), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('nested repository creation is refused by default', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-nested-'));
  try {
    const git = createGitService();
    await git.initGit(root);
    const child = path.join(root, 'child-project');
    fs.mkdirSync(child);
    fs.writeFileSync(path.join(child, 'package.json'), '{"name":"child"}\n');
    await assert.rejects(() => git.initGit(child), (error) => error instanceof GitSafetyError && error.code === 'NESTED_REPOSITORY');
    assert.equal(fs.existsSync(path.join(child, '.git')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('prepareGitignore writes only when missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-ignore-'));
  try {
    const first = prepareGitignore(root, ['dist/', 'artifacts/']);
    assert.equal(first.created, true);
    const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    assert.match(text, /node_modules\//);
    assert.match(text, /dist\//);
    fs.appendFileSync(path.join(root, '.gitignore'), '# user customization\n');
    const second = prepareGitignore(root, ['coverage/']);
    assert.equal(second.created, false);
    assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /user customization/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
