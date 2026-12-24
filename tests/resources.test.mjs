import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseRepo, extractGitHubRefs, assessNeed, extractTarGz, GitHubResourceManager } from '../lib/resources.js';
import { sha256 } from '../lib/util.js';

function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function projectAt(root, extra = {}) { return { id: 'p-test', title: 'Test project', path: root, ...extra }; }

test('repository names are strict owner/name and GitHub references are extracted with context', () => {
  assert.equal(parseRepo('octocat/Hello-World').full, 'octocat/Hello-World');
  assert.throws(() => parseRepo('https://github.com/octocat/Hello-World'), /owner\/name/);
  assert.throws(() => parseRepo('https://evil.example/a/b'), /owner\/name/);
  assert.throws(() => parseRepo('octocat'), /owner\/name/);
  assert.throws(() => parseRepo('octocat/Hello-World/extra'), /owner\/name/);
  assert.throws(() => parseRepo('octocat/..'), /owner\/name/);
  const refs = extractGitHubRefs('See https://github.com/octocat/Hello-World/blob/main/docs/a.md and https://github.com/octocat/Hello-World/releases/download/v1.2.3/tool.zip and github:foo/bar#v2 plus https://github.com/features/actions');
  assert.ok(refs.some(r => r.repo === 'octocat/Hello-World' && r.kind === 'raw' && r.ref === 'main' && r.path === 'docs/a.md'));
  assert.ok(refs.some(r => r.repo === 'octocat/Hello-World' && r.kind === 'release' && r.tag === 'v1.2.3' && r.asset === 'tool.zip'));
  assert.ok(refs.some(r => r.repo === 'foo/bar' && r.ref === 'v2'));
  assert.ok(!refs.some(r => r.repo.startsWith('features/')));
});

test('need assessment distinguishes no need, package manager, explicit GitHub need, offline and local alternatives', () => {
  const root = tmp('dsh-em-need-');
  try {
    const project = projectAt(root);
    write(path.join(root, 'README.md'), '# Nothing external here\n');
    let a = assessNeed(project, { need: '工程推进是否需要连接 GitHub 下载资源？' });
    assert.equal(a.verdict, 'not_needed');
    assert.equal(a.shouldConnectGithub, false);
    a = assessNeed(project, { need: '需要下载某个 GitHub 资源' });
    assert.equal(a.verdict, 'uncertain');
    assert.equal(a.shouldConnectGithub, false);
    a = assessNeed(project, { need: '需要下载某个 GitHub 资源', offline: true });
    assert.equal(a.verdict, 'blocked');
    assert.equal(a.shouldConnectGithub, false);
    a = assessNeed(project, { need: '需要下载某 GitHub 资源，但本地已有副本', localAlternative: true });
    assert.equal(a.verdict, 'not_needed');
    a = assessNeed(project, { need: '先看看这个仓库是否可用于工程', repo: 'octocat/Hello-World' });
    assert.equal(a.verdict, 'uncertain');
    assert.equal(a.shouldConnectGithub, false);
    a = assessNeed(project, { need: '明确需要获取 octocat/Hello-World 的 README', repo: 'octocat/Hello-World', explicitResource: true });
    assert.equal(a.verdict, 'github_required');
    assert.equal(a.shouldConnectGithub, true);
    assert.ok(a.candidates.some(c => c.repo === 'octocat/Hello-World'));
    write(path.join(root, 'package.json'), JSON.stringify({ name: 'plain', dependencies: { 'left-pad': '^1.3.0' } }));
    a = assessNeed(project, { need: '工程推进是否需要连接 GitHub 下载资源？' });
    assert.equal(a.verdict, 'package_registry_preferred');
    assert.equal(a.shouldConnectGithub, false);
    assert.ok(a.evidence.missingDependencies.includes('left-pad'));
    write(path.join(root, 'README.md'), '# Docs\nSee https://github.com/octocat/Hello-World\n');
    fs.unlinkSync(path.join(root, 'package.json'));
    a = assessNeed(project, { need: '先看看这个工程需要什么' });
    assert.equal(a.verdict, 'uncertain');
    assert.equal(a.shouldConnectGithub, false);
    a = assessNeed(project, { need: '需要参考一个 GitHub 仓库的文档来实现' });
    assert.equal(a.verdict, 'github_recommended');
    assert.equal(a.shouldConnectGithub, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('manifest-declared GitHub dependencies are a clear GitHub requirement', () => {
  const root = tmp('dsh-em-manifest-');
  try {
    write(path.join(root, 'package.json'), JSON.stringify({ name: 'gh-dep', dependencies: { custom: 'github:foo/bar#v1.0.0' } }));
    const a = assessNeed(projectAt(root), { need: '' });
    assert.equal(a.verdict, 'github_required');
    assert.equal(a.shouldConnectGithub, true);
    assert.ok(a.reasons.some(r => r.includes('依赖清单')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function makeTar(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data || '', 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(100, Buffer.byteLength(entry.name)), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write(sizeOctal(data.length), 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write(entry.type || '0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0; for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    parts.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}
function sizeOctal(n) { return n.toString(8).padStart(11, '0') + '\0'; }

test('safe tar.gz extraction accepts regular files, strips top folder, and enforces limits', () => {
  const root = tmp('dsh-em-tar-');
  try {
    const archive = zlib.gzipSync(makeTar([
      { name: 'owner-repo-abc123/README.md', data: 'hello archive\n' },
      { name: 'owner-repo-abc123/src/a.txt', data: 'A' },
      { name: 'owner-repo-abc123/empty', type: '5', data: '' },
    ]));
    const out = path.join(root, 'repo');
    const res = extractTarGz(archive, out, { maxExtractedBytes: 1024 * 1024, maxFiles: 10 });
    assert.equal(res.totalFiles, 2);
    assert.equal(fs.readFileSync(path.join(out, 'README.md'), 'utf8'), 'hello archive\n');
    assert.equal(fs.readFileSync(path.join(out, 'src', 'a.txt'), 'utf8'), 'A');
    assert.equal(res.files[0].sha256, sha256('hello archive\n'));
    assert.throws(() => extractTarGz(zlib.gzipSync(makeTar([{ name: 'root/../evil.txt', data: 'bad' }])), path.join(root, 'bad1')), /上级目录/);
    assert.equal(fs.existsSync(path.join(root, 'evil.txt')), false);
    assert.throws(() => extractTarGz(zlib.gzipSync(makeTar([{ name: 'root/link', type: '2', data: '' }])), path.join(root, 'bad2')), /符号链接|硬链接/);
    assert.throws(() => extractTarGz(zlib.gzipSync(makeTar([{ name: 'root/a.txt', data: '1' }, { name: 'root/b.txt', data: '2' }])), path.join(root, 'bad3'), { maxFiles: 1 }), /文件数量超过限制/);
    assert.throws(() => extractTarGz(zlib.gzipSync(makeTar([{ name: 'root/a.txt', data: 'x'.repeat(2000) }])), path.join(root, 'bad4'), { maxExtractedBytes: 500 }), /大小超过限制|超过限制/);
    assert.throws(() => extractTarGz(zlib.gzipSync(makeTar([{ name: '/absolute.txt', data: 'bad' }])), path.join(root, 'bad5')), /路径非法/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('quarantine apply verifies hashes, constrains targets, and never overwrites by default', async () => {
  const root = tmp('dsh-em-apply-');
  try {
    const projectRoot = path.join(root, 'project'); fs.mkdirSync(projectRoot);
    const dlDir = path.join(root, 'downloads', 'p-test', 'dl-test'); fs.mkdirSync(dlDir, { recursive: true });
    const data = 'downloaded content\n';
    write(path.join(dlDir, 'files', 'vendor.txt'), data);
    const hash = sha256(data);
    const manifestFile = path.join(dlDir, 'manifest.json');
    fs.writeFileSync(manifestFile, JSON.stringify({ files: [{ path: 'files/vendor.txt', size: Buffer.byteLength(data), sha256: hash }] }));
    const record = { id: 'dl-test', projectId: 'p-test', directory: dlDir, manifestFile, status: 'quarantined', applied: [] };
    const fakeRegistry = {
      registryDir: root,
      getDownloadRecord: id => id === record.id ? record : null,
      updateDownloadRecord: async (id, patch) => { Object.assign(record, patch); return record; },
    };
    const rm = new GitHubResourceManager({ registry: fakeRegistry, gh: {} });
    const project = projectAt(projectRoot);
    await assert.rejects(() => rm.apply(project, { downloadId: 'dl-test', target: '../escape.txt' }), /不在允许|非法片段|非法/);
    const r = await rm.apply(project, { downloadId: 'dl-test', target: 'vendor/vendor.txt' });
    assert.equal(r.ok, true);
    assert.equal(fs.readFileSync(path.join(projectRoot, 'vendor', 'vendor.txt'), 'utf8'), data);
    assert.equal(record.applied.length, 1);
    await assert.rejects(() => rm.apply(project, { downloadId: 'dl-test', target: 'vendor/vendor.txt' }), /目标文件已存在/);
    write(path.join(dlDir, 'files', 'vendor.txt'), 'tampered\n');
    await assert.rejects(() => rm.apply(project, { downloadId: 'dl-test', target: 'other.txt', overwrite: true }), /哈希不匹配|大小已变化/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fetch refuses to bypass the need assessment gate before making any network call', async () => {
  const root = tmp('dsh-em-gate-');
  try {
    const project = projectAt(root);
    const assessments = {
      'need-negative': { id: 'need-negative', projectId: 'p-test', shouldConnectGithub: false, verdict: 'not_needed', label: '不需要连接 GitHub 下载', nextSteps: ['使用本地资源'] },
      'need-other-project': { id: 'need-other-project', projectId: 'other-project', shouldConnectGithub: true, verdict: 'github_required', label: '需要' },
    };
    let networkCalls = 0;
    const gh = { async apiJson() { networkCalls++; throw new Error('network must not be reached'); }, async apiBuffer() { networkCalls++; throw new Error('network must not be reached'); } };
    const registry = {
      registryDir: root,
      getNeedAssessment: id => assessments[id] || null,
      getDownloadRecord: () => null,
      addDownloadRecord: async record => record,
    };
    const rm = new GitHubResourceManager({ registry, gh });
    const base = { repo: 'octocat/Hello-World', kind: 'raw', path: 'README' };
    await assert.rejects(() => rm.fetch(project, base), /必须先调用 engineering_resource 的 assess/);
    await assert.rejects(() => rm.fetch(project, { ...base, assessmentId: 'need-missing' }), /找不到资源评审记录/);
    await assert.rejects(() => rm.fetch(project, { ...base, assessmentId: 'need-negative' }), /不允许下载/);
    await assert.rejects(() => rm.fetch(project, { ...base, assessmentId: 'need-other-project' }), /属于另一个工程/);
    assert.equal(networkCalls, 0, 'no GitHub request may be made when the gate rejects');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
