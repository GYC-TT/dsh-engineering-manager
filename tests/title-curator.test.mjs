import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ProjectTitleCurator, buildTitlePrompt, collectNamingEvidence, extractVisibleText, normalizeCuratedTitle,
} from '../lib/title-curator.js';

function eventsFixture() {
  return [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请把工程管理器发布到插件市场，并给出可信的验证证据。' }] } },
    { type: 'user/message', data: { source: { kind: 'working-directory' }, content: [{ type: 'text', text: '工作目录已改变' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '这里是内部推理，不应送入命名模型' }, { type: 'text', text: '已发布 v1.4.0，并更新了市场收录 PR，所有测试通过。' }] } } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请为下一版记录命名原则。' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已将信达雅的命名原则与验证步骤写入文档，并补全了回归测试。' }] } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'pwsh', arguments: '{}' }] } } },
  ];
}

test('naming evidence is bounded, redacted and keeps only human/assistant visible text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-em-name-'));
  try {
    fs.writeFileSync(path.join(dir, 'README.md'), '# 工程');
    fs.mkdirSync(path.join(dir, 'output'));
    fs.mkdirSync(path.join(dir, '.git'));
    const session = { ownEvents: () => eventsFixture() };
    const project = {
      title: '旧标题', workspaceName: 'DSH-日常-G', path: dir,
      description: '把插件发布到市场并记录全过程。', detail: '核心成果是发布包、发布记录和可复现验证。',
      outcomes: [{ label: '查看发布记录' }],
    };
    const evidence = collectNamingEvidence(session, project);
    assert.equal(evidence.existingTitle, '旧标题');
    assert.equal(evidence.userRequests.length, 2);
    assert.equal(evidence.assistantConclusions.length, 2);
    assert.equal(evidence.assistantConclusions[0], '已发布 v1.4.0，并更新了市场收录 PR，所有测试通过。');
    assert.deepEqual(evidence.topLevelFiles.sort(), ['README.md', 'output/']);
    assert.ok(!JSON.stringify(evidence).includes('内部推理'));
    assert.ok(!JSON.stringify(evidence).includes('工作目录已改变'));
    assert.match(buildTitlePrompt(evidence).system, /信.*达.*雅/s);
    assert.match(buildTitlePrompt(evidence).user, /查看发布记录/);
    assert.deepEqual(extractVisibleText([{ type: 'reasoning', text: 'x' }, { type: 'text', text: '可见' }]), '可见');
    assert.equal(collectNamingEvidence(session, { title: '旧', path: dir, description: '独立会话 session-x 的文件夹。' }).brief, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('curated titles are cleaned and unsafe or oversized candidates are rejected', () => {
  assert.equal(normalizeCuratedTitle('标题：「工程管理器上架与发布」\n这是解释'), '工程管理器上架与发布');
  assert.equal(normalizeCuratedTitle('**《弈境 · 象棋对弈与推演》**'), '弈境 · 象棋对弈与推演');
  assert.equal(normalizeCuratedTitle('- Title: "Tank Front"'), 'Tank Front');
  assert.equal(normalizeCuratedTitle('工程名：好标题。'), '好标题');
  assert.equal(normalizeCuratedTitle('a/b'), '');
  assert.equal(normalizeCuratedTitle('一行\n二行'), '一行');
  assert.equal(normalizeCuratedTitle('一行字过长'.repeat(10)), '');
  assert.equal(normalizeCuratedTitle('无'), '');
});

function harness({ titleSource = 'provider', title = '旧标题' } = {}) {
  let snapshot = { title, source: { kind: titleSource } };
  let updatedPatch = null;
  let generate = 0;
  const renamed = [];
  const afterRenamed = [];
  const project = { id: 'demo-project', title, description: '一个用于演示命名润色的工程说明，已经足够长，能表达真实的核心内容。', detail: '核心成果是发布包和验证记录。', outcomes: [], sessionIds: ['session-demo'], primarySessionId: 'session-demo', path: '' };
  const registry = {
    state: { projects: [project] },
    async updateProject(id, patch) { updatedPatch = patch; Object.assign(project, patch); return { ok: true, changed: true }; },
  };
  const session = { id: 'session-demo', header: {}, ownEvents: () => eventsFixture(), requestHeader: () => ({ config: { provider: 'example-provider', model: 'example-model' } }) };
  const titleService = {
    get: () => snapshot,
    rename(_session, next) { renamed.push(next); snapshot = { title: next, source: { kind: 'user' } }; return snapshot; },
  };
  const llm = {
    prepareCall: async (config, signal, configure) => {
      const controls = configure({ maxTokens: 1 }, { reasoning: { efforts: [{ id: 'low' }] } });
      return {
        config: { ...config, ...controls },
        async *stream(options) {
          generate += 1;
          assert.equal(options.system, buildTitlePrompt(collectNamingEvidence(session, project)).system);
          assert.equal(options.messages[0].role, 'user');
          assert.equal(options.purpose, 'session-title');
          yield { type: 'text-delta', text: '「工程发布与可复现验证」\n说明应被忽略' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
  const curator = new ProjectTitleCurator({
    registry, agents: { get: () => undefined }, logger: { info() {}, warn() {} },
    getSessions: () => ({ get: (id) => (id === session.id ? session : undefined) }),
    getSessionTitle: () => titleService, getLlm: () => llm,
    delayMs: 0, timeoutMs: 3000, afterRename: async (id, next) => { afterRenamed.push([id, next]); },
  });
  return { curator, project, registry, session, titleService, llm, renamed, afterRenamed, get updatedPatch() { return updatedPatch; }, get generate() { return generate; } };
}

test('curateSession generates with the current route, applies via sessionTitle.rename, records and reconciles', async () => {
  const h = harness();
  try {
    const result = await h.curator.curateSession('session-demo');
    assert.equal(result.status, 'curated');
    assert.equal(result.title, '工程发布与可复现验证');
    assert.equal(result.previousTitle, '旧标题');
    assert.equal(result.changed, true);
    assert.deepEqual(h.renamed, ['工程发布与可复现验证']);
    assert.equal(h.project.titleCuration.title, '工程发布与可复现验证');
    assert.equal(h.project.titleCuration.previousTitle, '旧标题');
    assert.equal(h.project.titleCuration.model.provider, 'example-provider');
    assert.deepEqual(h.afterRenamed, [['session-demo', '工程发布与可复现验证']]);
    assert.equal((await h.curator.curateSession('session-demo')).status, 'already-curated');
    assert.equal(h.generate, 1);
  } finally { h.curator.dispose(); }
});

test('manual names and dry-run are not overwritten automatically; force is explicit', async () => {
  const manual = harness({ titleSource: 'user', title: '我亲手起的名' });
  try {
    const skipped = await manual.curator.curateSession('session-demo');
    assert.equal(skipped.status, 'user-named');
    assert.equal(manual.generate, 0);
    const dry = await manual.curator.curateSession('session-demo', { force: true, dryRun: true });
    assert.equal(dry.status, 'suggested');
    assert.equal(dry.changed, true);
    assert.equal(dry.title, '工程发布与可复现验证');
    assert.equal(manual.renamed.length, 0);
    assert.equal(manual.project.titleCuration, undefined);
    const applied = await manual.curator.curateSession('session-demo', { force: true });
    assert.equal(applied.status, 'curated');
    assert.deepEqual(manual.renamed, ['工程发布与可复现验证']);
    const explicit = await manual.curator.curateSession('session-demo', { requestedTitle: '人工指定的正式工程名' });
    assert.equal(explicit.status, 'curated');
    assert.equal(explicit.title, '人工指定的正式工程名');
    assert.equal(manual.generate, 2);
  } finally { manual.curator.dispose(); }
});

test('automatic curation waits for one completed turn and runs once; unchanged candidate is recorded', async () => {
  const h = harness();
  try {
    h.curator.noteSessionEvent(h.session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } });
    assert.equal(h.generate, 0);
    h.curator.noteSessionEvent(h.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    h.curator.noteSessionEvent(h.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await h.curator.drain();
    assert.equal(h.generate, 1);
    assert.deepEqual(h.renamed, ['工程发布与可复现验证']);
    assert.equal(h.project.titleCuration.reason, 'auto');
    assert.equal(h.project.titleCuration.changed, true);
  } finally { h.curator.dispose(); }
});

test('invalid model output preserves the original title and writes no curation marker', async () => {
  const h = harness();
  try {
    h.curator.getLlm = () => ({
      prepareCall: async (config) => ({ config, async *stream() { yield { type: 'text-delta', text: 'bad/path' }; yield { type: 'finish', reason: { kind: 'stop' } }; } }),
    });
    await assert.rejects(() => h.curator.curateSession('session-demo'), /没有返回可用的单行标题/);
    assert.equal(h.renamed.length, 0);
    assert.equal(h.updatedPatch, null);
  } finally { h.curator.dispose(); }
});
