/**
 * Forge Key-Value Storage (@forge/kvs) Layer (v3 — Bar Raiser Hardened)
 *
 * Uses per-entry immutable KVS keys for the Decision Ledger (no read-modify-write race,
 * no 40-item truncation), persists verdict transitions for real-time trigger drift,
 * tracks canonical Confluence Brief page IDs per issue, and stores idempotent seed markers.
 */
import { kvs, WhereConditions } from '@forge/kvs';

const SNAPSHOT_PREFIX = 'snapshot:';
const DECISION_LATEST_PREFIX = 'decision-latest:';
const LEDGER_ENTRY_PREFIX = 'ledger-entry:';
const BRIEF_PAGE_PREFIX = 'brief-page:';
const SEED_RECORD_PREFIX = 'seed-record:';

export async function saveSnapshot(issueKey, report) {
  try {
    await kvs.set(`${SNAPSHOT_PREFIX}${issueKey}`, {
      issueKey: report.issueKey,
      projectKey: report.projectKey,
      score: report.score,
      verdict: report.verdict,
      stateFingerprint: report.stateFingerprint,
      lastTransition: report.lastTransition || null,
      evaluatedAt: report.evaluatedAt,
      summary: report.summary,
      contextSummary: report.contextSummary,
    });
  } catch (err) {
    console.warn(`KVS saveSnapshot failed for ${issueKey}: ${err.message}`);
  }
}

export async function getSnapshot(issueKey) {
  try {
    return (await kvs.get(`${SNAPSHOT_PREFIX}${issueKey}`)) || null;
  } catch (err) {
    console.warn(`KVS getSnapshot failed for ${issueKey}: ${err.message}`);
    return null;
  }
}

export async function getLatestDecision(issueKey) {
  try {
    return (await kvs.get(`${DECISION_LATEST_PREFIX}${issueKey}`)) || null;
  } catch (err) {
    console.warn(`KVS getLatestDecision failed for ${issueKey}: ${err.message}`);
    return null;
  }
}

/**
 * Appends an immutable audit entry under its own KVS key (zero overwrite/race)
 * and updates the fast latest-decision pointer for the issue.
 */
export async function saveDecision({
  issueKey,
  projectKey,
  decision,
  rationale,
  actor,
  source = 'ui',
  stateFingerprint = '',
}) {
  const ts = Date.now();
  const cleanProject = String(projectKey || issueKey.split('-')[0] || '').toUpperCase();
  const entry = {
    id: `${ts}-${issueKey}`,
    issueKey,
    projectKey: cleanProject,
    decision: String(decision).toUpperCase(),
    rationale: String(rationale || '').trim(),
    actor: actor || 'Team Member',
    source,
    stateFingerprint,
    recordedAt: new Date(ts).toISOString(),
  };

  // Reverse-chronological sortable suffix (9999999999999 - ts) so prefix queries surface newest first
  const revTs = String(9999999999999 - ts).padStart(13, '0');
  const entryKey = `${LEDGER_ENTRY_PREFIX}${cleanProject}:${revTs}:${issueKey}`;

  await Promise.all([
    kvs.set(entryKey, entry),
    kvs.set(`${DECISION_LATEST_PREFIX}${issueKey}`, entry),
  ]);

  return entry;
}

/**
 * Lists immutable ledger entries via KVS prefix query (scoped to project when given).
 */
export async function listRecentDecisions(projectKey = null, limit = 50) {
  try {
    const prefix = projectKey
      ? `${LEDGER_ENTRY_PREFIX}${String(projectKey).toUpperCase()}:`
      : LEDGER_ENTRY_PREFIX;
    const res = await kvs
      .query()
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(limit)
      .getMany();
    const items = (res?.results || []).map((r) => r.value).filter(Boolean);
    items.sort((a, b) => Date.parse(b.recordedAt || 0) - Date.parse(a.recordedAt || 0));
    return items;
  } catch (err) {
    console.warn(`KVS listRecentDecisions failed: ${err.message}`);
    return [];
  }
}

export async function getCanonicalBriefPage(issueKey) {
  try {
    return (await kvs.get(`${BRIEF_PAGE_PREFIX}${issueKey}`)) || null;
  } catch {
    return null;
  }
}

export async function saveCanonicalBriefPage(issueKey, pageInfo) {
  try {
    await kvs.set(`${BRIEF_PAGE_PREFIX}${issueKey}`, {
      ...pageInfo,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn(`KVS saveCanonicalBriefPage failed for ${issueKey}: ${err.message}`);
  }
}

export async function getSeedRecord(projectKey) {
  try {
    return (await kvs.get(`${SEED_RECORD_PREFIX}${String(projectKey).toUpperCase()}`)) || null;
  } catch {
    return null;
  }
}

export async function saveSeedRecord(projectKey, record) {
  try {
    await kvs.set(`${SEED_RECORD_PREFIX}${String(projectKey).toUpperCase()}`, {
      ...record,
      seededAt: new Date().toISOString(),
    });
  } catch (err) {
    console.warn(`KVS saveSeedRecord failed for ${projectKey}: ${err.message}`);
  }
}
