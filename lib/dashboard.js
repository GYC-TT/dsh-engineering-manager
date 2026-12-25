export const DASHBOARD_RPC_CHANNEL = '/dsh-engineering-manager';

const asArray = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (value === undefined || value === null ? '' : String(value));

function slimBreakdown(breakdown) {
  return asArray(breakdown).map((item) => ({
    key: text(item?.key),
    label: text(item?.label),
    points: Number.isFinite(item?.points) ? item.points : 0,
    max: Number.isFinite(item?.max) ? item.max : 0,
    evidence: text(item?.evidence),
  }));
}

function slimAssessment(assessment) {
  if (!assessment) return null;
  return {
    id: text(assessment.id),
    createdAt: assessment.createdAt || null,
    git: {
      verdict: assessment.git?.verdict || null,
      label: text(assessment.git?.label),
      score: Number.isFinite(assessment.git?.score) ? assessment.git.score : 0,
      reasons: asArray(assessment.git?.reasons).map(text),
      cautions: asArray(assessment.git?.cautions).map(text),
      breakdown: slimBreakdown(assessment.git?.breakdown),
    },
    github: {
      verdict: assessment.github?.verdict || null,
      label: text(assessment.github?.label),
      reasons: asArray(assessment.github?.reasons).map(text),
    },
    nextSteps: asArray(assessment.suggestions?.nextSteps).map(text),
  };
}

function slimDownload(download) {
  return {
    id: text(download?.id),
    projectId: download?.projectId || null,
    repo: text(download?.repo),
    kind: text(download?.kind),
    ref: text(download?.ref),
    status: text(download?.status),
    entryCount: Number.isFinite(download?.entryCount) ? download.entryCount : 0,
    appliedCount: asArray(download?.applied).length,
    createdAt: download?.createdAt || null,
  };
}

function slimGit(git) {
  return {
    initialized: Boolean(git?.initialized),
    branch: git?.branch || null,
    clean: git?.clean ?? null,
    head: git?.head
      ? {
        shortHash: text(git.head.shortHash),
        subject: text(git.head.subject),
        date: git.head.date || null,
      }
      : null,
    remoteUrl: git?.remoteUrl || null,
    upstream: git?.upstream || null,
    ahead: Number(git?.ahead) || 0,
    behind: Number(git?.behind) || 0,
    commitCount: Number(git?.commitCount) || 0,
    staged: Number(git?.staged) || 0,
    unstaged: Number(git?.unstaged) || 0,
    untracked: Number(git?.untracked) || 0,
    checkedAt: git?.checkedAt || null,
  };
}

/**
 * Build the deliberately small, plain-data snapshot consumed by the sidebar
 * dashboard. It contains no tool results, credentials, or raw registry state.
 */
export function buildDashboardSnapshot(registry, now = () => new Date().toISOString()) {
  const state = registry?.state || {};
  const rawProjects = asArray(state.projects);
  const allDownloads = asArray(state.downloads);

  const projects = rawProjects.map((project) => {
    const detail = typeof registry?.details === 'function' ? registry.details(project) : {};
    return {
      id: text(project.id),
      title: text(project.title || project.id),
      path: text(project.path),
      kind: text(project.kind),
      origin: text(project.origin),
      workspaceName: project.workspaceName || null,
      description: text(project.description),
      tags: asArray(project.tags).map(text),
      sessionIds: asArray(project.sessionIds).map(text),
      missing: Boolean(project.missing),
      createdAt: project.createdAt || null,
      updatedAt: project.updatedAt || null,
      git: slimGit(detail.git || project.git),
      assessment: slimAssessment(detail.assessment),
      need: detail.needAssessment
        ? {
          verdict: detail.needAssessment.verdict || null,
          label: text(detail.needAssessment.label || detail.needAssessment.verdict),
          createdAt: detail.needAssessment.createdAt || null,
        }
        : null,
    };
  });

  const downloads = allDownloads.slice(-50).reverse().map(slimDownload);
  const active = projects.filter((project) => !project.missing);

  return {
    schemaVersion: 1,
    generatedAt: now(),
    updatedAt: state.updatedAt || null,
    root: state.root || registry?.root || null,
    workspacesDir: state.workspacesDir || registry?.workspacesDir || null,
    registryDir: state.registryDir || registry?.registryDir || null,
    stats: {
      total: projects.length,
      active: active.length,
      git: active.filter((project) => project.git.initialized).length,
      remote: active.filter((project) => project.git.remoteUrl).length,
      downloads: allDownloads.length,
    },
    projects,
    downloads,
  };
}

export async function handleDashboardRpc(registry, endpoint) {
  if (endpoint === 'snapshot') {
    try {
      return { ok: true, value: buildDashboardSnapshot(registry) };
    } catch (error) {
      return {
        ok: false,
        error: { code: 'snapshot-failed', message: error?.message || String(error) },
      };
    }
  }
  return {
    ok: false,
    error: { code: 'unsupported-endpoint', message: `Unsupported dashboard endpoint: ${String(endpoint)}` },
  };
}
