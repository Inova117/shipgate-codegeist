/**
 * Forge Key-Value Storage (@forge/kvs) Layer
 *
 * Uses per-entry append-only KVS keys for the Decision Ledger (no read-modify-write race,
 * no 40-item truncation), separates human-confirmed decisions (`decision-latest:`) from
 * external MCP proposals (`proposal-latest:`) so agents can never overwrite a human BLOCK,
 * persists verdict transitions for real-time trigger drift, tracks canonical Confluence
 * Brief page IDs per issue, and stores idempotent seed markers.
 */
import { kvs, WhereConditions } from '@forge/kvs';

const SNAPSHOT_PREFIX = 'snapshot:';
const DECISION_LATEST_PREFIX = 'decision-latest:';
const PROPOSAL_LATEST_PREFIX = 'proposal-latest:';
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
      baseScore: report.baseScore,
      baseVerdict: report.baseVerdict,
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

export async function getPendingProposal(issueKey) {
  try {
    return (await kvs.get(`${PROPOSAL_LATEST_PREFIX}${issueKey}`)) || null;
  } catch (err) {
    console.warn(`KVS getPendingProposal failed for ${issueKey}: ${err.message}`);
    return null;
  }
}

export async function clearPendingProposal(issueKey) {
  try {
    await kvs.delete(`${PROPOSAL_LATEST_PREFIX}${issueKey}`);
  } catch (err) {
    console.warn(`KVS clearPendingProposal failed for ${issueKey}: ${err.message}`);
  }
}

/**
 * Appends an audit entry under its own KVS key (append-only, zero overwrite/race).
 * - External MCP proposals (`PROPOSED_*`) are stored ONLY in `proposal-latest:` so they
 *   can never overwrite or clear a confirmed human `BLOCK` in `decision-latest:`.
 * - Confirmed human decisions (`APPROVE`, `WAIVE`, `BLOCK`) update `decision-latest:` and
 *   automatically clear any superseded pending proposal.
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
  const cleanDecision = String(decision).toUpperCase();
  const entry = {
    id: `${ts}-${issueKey}`,
    issueKey,
    projectKey: cleanProject,
    decision: cleanDecision,
    rationale: String(rationale || '').trim(),
    actor: actor || 'Team Member',
    source,
    stateFingerprint,
    recordedAt: new Date(ts).toISOString(),
  };

  // Reverse-chronological sortable suffix (9999999999999 - ts) so prefix queries surface newest first
  const revTs = String(9999999999999 - ts).padStart(13, '0');
  const entryKey = `${LEDGER_ENTRY_PREFIX}${cleanProject}:${revTs}:${issueKey}`;

  if (cleanDecision.startsWith('PROPOSED_')) {
    await Promise.all([
      kvs.set(entryKey, entry),
      kvs.set(`${PROPOSAL_LATEST_PREFIX}${issueKey}`, entry),
    ]);
  } else {
    await Promise.all([
      kvs.set(entryKey, entry),
      kvs.set(`${DECISION_LATEST_PREFIX}${issueKey}`, entry),
      clearPendingProposal(issueKey),
    ]);
  }

  return entry;
}

/**
 * Lists append-only ledger entries via KVS prefix query (scoped to project when given).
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
