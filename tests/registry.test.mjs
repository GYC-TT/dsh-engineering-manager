import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EngineeringRegistry } from '../lib/registry.js';
import { createGitService } from '../lib/git.js';

function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-registry-')));
  const workspacesDir = path.join(root, 'workspaces');
  const registryDir = path.join(root, 'engineering-registry');
  const ws = path.join(workspacesDir, 'DSH-Test');
  fs.mkdirSync(ws, { recursive: true });
  write(path.join(ws, 'sample-app', 'package.json'), JSON.stringify({ name: 'sample-app', description: 'A sample project', scripts: { test: 'node --test' }, devDependencies: {} }));
  write(path.join(ws, 'sample-app', 'src', 'index.js'), 'export const x = 1;\n');
  write(path.join(ws, 'sample-app', 'tests', 'index.test.js'), '// test\n');
  write(path.join(ws, 'legacy-game', 'dsh-game.json'), JSON.stringify({ id: 'legacy-game', title: '历史游戏', tagline: 'A game', tags: ['棋类'] }));
  write(path.join(ws, 'legacy-game', 'package.json'), JSON.stringify({ name: 'legacy-game', scripts: { start: 'node index.js' } }));
  write(path.join(ws, 'legacy-game', 'desktop', 'package.json'), JSON.stringify({ name: 'embedded-shell', scripts: { start: 'electron .' } }));
  write(path.join(ws, 'legacy-game', 'desktop', 'main.js'), '// desktop shell\n');
  write(path.join(ws, 'legacy-game', 'subgame', 'dsh-game.json'), JSON.stringify({ id: 'subgame', title: '独立子游戏' }));
  write(path.join(ws, 'legacy-game', 'subgame', 'package.json'), JSON.stringify({ name: 'subgame' }));
  const workspaces = [{ id: 'ws-test', title: 'DSH-Test', path: ws }];
  return { root, workspacesDir, registryDir, ws, workspaces };
}

function fakeAgent(id, cwd, extra = {}) {
  const session = {
    id,
    header: { cwd, createdAt: Date.now(), isSeeded: false, ...extra.header },
    inheritedEventCount: extra.inheritedEventCount || 0,
  };
  const agent = { id, session };
  let current = cwd;
  const wd = {
    get: () => current,
    set: async (_agent, target) => { current = path.resolve(target); return current; },
    current: () => current,
  };
  return { agent, wd };
}

test('registry discovers projects once, excludes embedded package shells, and renders its catalog', async () => {
  const f = fixture();
  try {
    const git = createGitService();
    const registry = new EngineeringRegistry({ ...f, git, workspaceSource: () => f.workspaces });
    await registry.init();
    assert.equal(registry.state.projects.length, 3);
    const ids = registry.state.projects.map(p => p.id).sort();
    assert.deepEqual(ids, ['legacy-game', 'sample-app', 'subgame']);
    const game = registry.resolveProjectRef('legacy-game');
    assert.equal(game.title, '历史游戏');
    assert.equal(game.kind, 'game');
    assert.equal(game.workspaceName, 'DSH-Test');
    assert.ok(!registry.state.projects.some(p => p.title === 'embedded-shell'));
    await registry.sync('again');
    assert.equal(registry.state.projects.length, 3, 'resync must be idempotent');
    const found = registry.searchProjects('棋类');
    assert.equal(found.total, 1);
    assert.equal(found.projects[0].id, 'legacy-game');
    const html = fs.readFileSync(path.join(f.registryDir, 'index.html'), 'utf8');
    assert.match(html, /DSH 工程管理台/);
    assert.ok(html.includes('历史游戏'));
    assert.match(html, /id="last-updated"/, 'dashboard must state the last update time at the top');
    assert.match(html, /id="auto-refresh"/, 'dashboard must expose an auto-refresh frequency control');
    assert.match(html, /每 1 分钟/, 'dashboard must offer a one-minute refresh interval');
    assert.match(html, /id="refresh-now"/, 'dashboard must allow refreshing immediately');
    assert.match(html, /setInterval\(function \(\) \{ checkForFreshData\(false\); \}/, 'dashboard must schedule automatic refresh checks');
    for (const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      assert.doesNotThrow(() => new Function(match[1]), 'embedded dashboard JavaScript must parse');
    }
    const md = fs.readFileSync(path.join(f.registryDir, 'PROJECTS.md'), 'utf8');
    assert.match(md, /历史游戏/);
    assert.ok(fs.existsSync(path.join(f.registryDir, 'registry.json')));
    assert.ok(fs.existsSync(path.join(f.registryDir, 'README.md')));
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('updateProject stores a 50–100 character card brief, detail and validated outcome links', async () => {
  const f = fixture();
  try {
    const registry = new EngineeringRegistry({ ...f, workspaceSource: () => f.workspaces });
    await registry.init();
    const description = '这是一个用于验证工程卡片核心内容简介的测试工程，长度保持在五十到一百个字符之间，并包含足够清楚的工程主题描述。';
    const result = await registry.updateProject('sample-app', {
      description,
      detail: '项目核心内容及成果简介。',
      outcomes: [
        { label: '测试报告', path: 'tests/index.test.js' },
        { label: '发布页', url: 'https://example.com/sample-app' },
      ],
    });
    assert.equal(result.ok, true);
    assert.equal(result.project.description, description);
    assert.equal(result.project.detail, '项目核心内容及成果简介。');
    assert.deepEqual(result.project.outcomes, [
      { label: '测试报告', path: 'tests/index.test.js' },
      { label: '发布页', url: 'https://example.com/sample-app' },
    ]);
    await assert.rejects(() => registry.updateProject('sample-app', { outcomes: [{ label: '越界', path: '../outside.txt' }] }), /相对路径|非法片段/);
    await assert.rejects(() => registry.updateProject('sample-app', { outcomes: [{ label: '坏链接', url: 'javascript:alert(1)' }] }), /http\(s\) URL/);
    await assert.rejects(() => registry.updateProject('sample-app', { outcomes: [{ label: '两个来源', path: 'README.md', url: 'https://example.com' }] }), /必须且只能/);
    await registry.updateProject('sample-app', { outcomes: [] });
    const stored = JSON.parse(fs.readFileSync(path.join(f.registryDir, 'registry.json'), 'utf8'));
    assert.equal(stored.projects.find(p => p.id === 'sample-app').outcomes.length, 0);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('new top-level sessions get one independent folder and derived/resumed sessions are skipped', async () => {
  const f = fixture();
  try {
    const registry = new EngineeringRegistry({ ...f, workspaceSource: () => f.workspaces });
    await registry.init();
    const initial = registry.state.projects.length;
    let { agent, wd } = fakeAgent('session-new-1', f.ws);
    let result = await registry.provisionSession(agent, { source: 'startup', workingDirectory: wd });
    assert.equal(result.status, 'created');
    const created = registry.resolveProjectRef(result.projectId);
    assert.ok(created.path.startsWith(path.join(f.ws, 'projects') + path.sep));
    assert.equal(wd.current(), created.path);
    assert.equal(wsDirMatch(created.path), true);
    assert.ok(fs.existsSync(path.join(created.path, '.dsh-project.json')));
    assert.ok(fs.existsSync(path.join(created.path, 'README.md')));
    assert.ok(fs.existsSync(path.join(created.path, '.gitignore')));
    assert.ok(created.primarySessionId === 'session-new-1');
    assert.equal(registry.state.projects.length, initial + 1);
    const repeat = await registry.provisionSession(agent, { source: 'startup', workingDirectory: wd });
    assert.equal(repeat.status, 'already-linked');
    assert.equal(registry.state.projects.length, initial + 1);

    ({ agent, wd } = fakeAgent('session-resume', f.ws));
    assert.equal((await registry.provisionSession(agent, { source: 'resume', workingDirectory: wd })).status, 'skipped');
    ({ agent, wd } = fakeAgent('session-fork', f.ws, { inheritedEventCount: 12 }));
    assert.equal((await registry.provisionSession(agent, { source: 'startup', workingDirectory: wd })).status, 'skipped');
    ({ agent, wd } = fakeAgent('session-sub', f.ws, { header: { origin: 'subagent', parentSession: 'parent' } }));
    assert.equal((await registry.provisionSession(agent, { source: 'startup', workingDirectory: wd })).status, 'skipped');

    ({ agent, wd } = fakeAgent('session-in-project', created.path));
    const separate = await registry.provisionSession(agent, { source: 'startup', workingDirectory: wd });
    assert.equal(separate.status, 'created');
    assert.notEqual(separate.projectId, created.id);
    assert.notEqual(wd.current(), created.path);
    assert.ok(wd.current().startsWith(path.join(f.ws, 'projects') + path.sep));
    assert.equal(created.sessionIds.includes('session-in-project'), false);

    const outside = path.join(f.root, 'elsewhere');
    fs.mkdirSync(outside);
    ({ agent, wd } = fakeAgent('session-outside', outside));
    const inbox = await registry.provisionSession(agent, { source: 'startup', workingDirectory: wd });
    assert.equal(inbox.status, 'created');
    assert.ok(inbox.path.startsWith(path.join(f.workspacesDir, '_inbox') + path.sep));

    await registry.updateProject(created.id, { title: '重命名后的工程', tags: ['governance'] });
    assert.equal(registry.resolveProjectRef(created.id).title, '重命名后的工程');
    await registry.linkCurrent('sample-app', 'session-new-1');
    assert.equal(registry.resolveProjectRef('sample-app').primarySessionId, 'session-new-1');
    assert.equal(registry.resolveProjectRef(created.id).primarySessionId, null);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

function wsDirMatch(p) { return path.basename(path.dirname(p)) === 'projects'; }

test('registerExisting enforces the workspace boundary and rejects duplicate nesting', async () => {
  const f = fixture();
  try {
    const registry = new EngineeringRegistry({ ...f, workspaceSource: () => f.workspaces });
    await registry.init();
    const extra = path.join(f.ws, 'extra-docs');
    fs.mkdirSync(extra, { recursive: true });
    fs.writeFileSync(path.join(extra, 'README.md'), '# Extra\n');
    const res = await registry.registerExisting({ path: extra, title: '额外资料', kind: 'documents', tags: ['notes'] });
    assert.equal(res.ok, true);
    assert.equal(registry.resolveProjectRef('额外资料').kind, 'documents');
    await assert.rejects(() => registry.registerExisting({ path: path.join(f.root, 'outside') }), /只能登记|不存在/);
    await assert.rejects(() => registry.registerExisting({ path: path.join(f.ws, 'sample-app', 'src') }), /位于已登记工程/);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
