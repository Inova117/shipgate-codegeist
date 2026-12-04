/**
 * ShipGate Deterministic Context-Readiness Scoring Engine
 *
 * Pure module (zero Forge runtime dependencies) so every scoring gate,
 * negation guard, fingerprint invalidation, provenance rule, and formatter
 * is exhaustively verified via `npm test`.
 */

const DONE_STATUS_CATEGORIES = new Set(['done']);
const DONE_STATUS_NAMES = new Set([
  'done',
  'closed',
  'resolved',
  'released',
  'complete',
  'completed',
  'shipped',
  "won't do",
  'cancelled',
  'canceled',
]);

const SEVERE_RISK_MARKERS = [
  { pattern: /\bSECURITY\s+REVIEW\s+PENDING\b/gi, label: 'SECURITY REVIEW PENDING', severe: true },
  { pattern: /\bOPEN\s+QUESTION\b/gi, label: 'OPEN QUESTION', severe: true },
  { pattern: /\bDECISION\s+NEEDED\b/gi, label: 'DECISION NEEDED', severe: true },
];

const GENERAL_RISK_MARKERS = [
  ...SEVERE_RISK_MARKERS,
  { pattern: /\bUNRESOLVED\b/gi, label: 'UNRESOLVED', severe: false },
  { pattern: /\bBLOCKED\b/gi, label: 'BLOCKED', severe: false },
  { pattern: /\bTBD\b/gi, label: 'TBD', severe: false },
  { pattern: /\bTODO\b/gi, label: 'TODO', severe: false },
];

const NEGATED_SIGN_OFF_PATTERNS = [
  /\b(not|never|no|don't|do not|cannot|can't|pending|awaiting|needs|without|unapproved|rejected|blocked from)\s+(yet\s+|being\s+)?(lgtm|approved|approval|sign[-\s]?off|ready to ship|qa passed|verified|security approved)\b/i,
  /\b(lgtm|approved|sign[-\s]?off|ready to ship|qa passed)\s+(is\s+)?(not|pending|blocked|failed|rejected|denied)\b/i,
];

const SIGN_OFF_PATTERNS = [
  /\b(lgtm|approved|sign[-\s]?off|ready to ship|qa passed|verified in staging|security approved)\b/i,
];

const ACCEPTANCE_PATTERNS = [
  /\b(acceptance criteria|definition of done|verification|test plan|rollout plan|rollback)\b/i,
];

const POSTMORTEM_KEYWORDS = [
  'postmortem',
  'post-mortem',
  'incident',
  'outage',
  'retrospective',
  'sev1',
  'sev-1',
  'sev2',
  'rca',
  'root cause',
];

const ADR_KEYWORDS = [
  'adr',
  'architecture',
  'rfc',
  'design doc',
  'spec',
  'runbook',
  'release',
  'decision',
  'security',
];

const DIRECT_PROVENANCE = new Set(['Teamwork Graph', 'Jira Remote Link', 'Issue Key Mention']);

/**
 * Recursively extracts plain text from Jira Atlassian Document Format (ADF)
 * or falls back cleanly for plain strings.
 */
export function extractAdfText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(extractAdfText).filter(Boolean).join(' ');
  const parts = [];
  if (typeof node.text === 'string') parts.push(node.text);
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      const childText = extractAdfText(child);
      if (childText) parts.push(childText);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Strips Confluence storage XHTML tags into normalized plain text.
 */
export function stripHtml(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks whether a Jira status object represents a completed/terminal state.
 */
export function isStatusDone(status) {
  if (!status) return false;
  const catKey = (status.statusCategory?.key || '').toLowerCase();
  if (DONE_STATUS_CATEGORIES.has(catKey)) return true;
  const name = (status.name || '').toLowerCase().trim();
  return DONE_STATUS_NAMES.has(name);
}

/**
 * Checks whether a comment is a genuine positive QA/review sign-off,
 * rejecting negated phrasing ("not approved", "pending approval") and ShipGate's own comments.
 */
export function isPositiveSignOffComment(text) {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (trimmed.startsWith('ShipGate Readiness Audit')) return false;

  // Evaluate sentence-by-sentence so a negated sentence doesn't mask an unrelated positive sentence,
  // while "Not approved yet" is cleanly rejected.
  const sentences = trimmed.split(/[.!?\n]+/).map((s) => s.trim()).filter(Boolean);
  for (const sentence of sentences) {
    if (NEGATED_SIGN_OFF_PATTERNS.some((neg) => neg.test(sentence))) {
      continue;
    }
    if (SIGN_OFF_PATTERNS.some((pos) => pos.test(sentence))) {
      return true;
    }
  }
  return false;
}

/**
 * Scans text for unresolved risk markers.
 * Direct-linked pages check all markers; weaker CQL keyword matches only check severe markers
 * to avoid noisy false positives on general company docs.
 */
export function detectUnresolvedMarkers(text, { strictDirectLink = true } = {}) {
  if (!text || typeof text !== 'string') return [];
  const list = strictDirectLink ? GENERAL_RISK_MARKERS : SEVERE_RISK_MARKERS;
  const findings = [];
  for (const { pattern, label, severe } of list) {
    const matches = text.match(pattern);
    if (matches && matches.length > 0) {
      findings.push({ marker: label, count: matches.length, severe });
    }
  }
  return findings;
}

/**
 * Extracts high-signal domain tokens from a Jira issue for cross-product matching.
 */
export function extractIssueKeywords(issue) {
  const fields = issue?.fields || {};
  const tokens = new Set();

  if (issue?.key) tokens.add(issue.key.toUpperCase());

  for (const label of fields.labels || []) {
    const clean = String(label).trim().toLowerCase();
    if (clean.length >= 3 && !clean.startsWith('shipgate-')) tokens.add(clean);
  }
  for (const comp of fields.components || []) {
    const clean = String(comp?.name || '').trim().toLowerCase();
    if (clean.length >= 3) tokens.add(clean);
  }

  const stopWords = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'when',
    'will', 'have', 'been', 'are', 'was', 'were', 'not', 'can', 'use',
    'add', 'fix', 'update', 'create', 'new', 'issue', 'task', 'story',
    'bug', 'feature', 'test', 'work', 'item', 'jira', 'confluence',
  ]);

  const summaryWords = String(fields.summary || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stopWords.has(w));

  for (const word of summaryWords.slice(0, 6)) {
    tokens.add(word);
  }

  return Array.from(tokens);
}

/**
 * Computes a deterministic state fingerprint for an issue's risk posture.
 * Used to bind APPROVE / WAIVE decisions to the exact known risks so any new
 * blocker, ADR risk marker, or high-priority bug automatically invalidates stale waivers.
 */
export function computeStateFingerprint({
  openBlockerKeys = [],
  adrRiskTokens = [],
  openHighBugKeys = [],
}) {
  const norm = (arr) =>
    Array.from(new Set(arr.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)))
      .sort()
      .join(',');
  const raw = `B:[${norm(openBlockerKeys)}]|A:[${norm(adrRiskTokens)}]|R:[${norm(openHighBugKeys)}]`;
  // Lightweight deterministic FNV-1a 32-bit hex digest (zero external deps)
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `sg-${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Classifies a Confluence page as 'postmortem', 'adr', or 'doc', detects provenance,
 * and parses unresolved risk markers.
 */
export function analyzeConfluencePage(page, nowMs = Date.now(), issueKey = '') {
  const title = String(page?.title || 'Untitled Page');
  const titleLower = title.toLowerCase();
  const bodyHtml = page?.bodyHtml || page?.body?.storage?.value || '';
  const bodyText = stripHtml(bodyHtml);
  const combined = `${title} ${bodyText}`;

  const isPostmortem = POSTMORTEM_KEYWORDS.some((kw) => titleLower.includes(kw));
  const isAdr = !isPostmortem && ADR_KEYWORDS.some((kw) => titleLower.includes(kw));
  const kind = isPostmortem ? 'postmortem' : isAdr ? 'adr' : 'doc';

  let matchSource = page?.matchSource || 'Confluence CQL';
  if (
    matchSource === 'Confluence CQL' &&
    issueKey &&
    combined.toUpperCase().includes(String(issueKey).toUpperCase())
  ) {
    matchSource = 'Issue Key Mention';
  }

  const isDirectMatch = DIRECT_PROVENANCE.has(matchSource);
  const unresolvedMarkers = detectUnresolvedMarkers(combined, {
    strictDirectLink: isDirectMatch,
  });

  const updatedAt = page?.updatedAt || page?.version?.createdAt || null;
  let ageDays = null;
  let isStale = false;
  if (updatedAt) {
    const ts = Date.parse(updatedAt);
    if (!Number.isNaN(ts)) {
      ageDays = Math.max(0, Math.floor((nowMs - ts) / (1000 * 60 * 60 * 24)));
      isStale = ageDays > 90;
    }
  }

  return {
    id: String(page?.id || ''),
    title,
    url: page?.url || '',
    spaceKey: page?.spaceKey || '',
    kind,
    matchSource,
    isDirectMatch,
    updatedAt,
    ageDays,
    isStale,
    unresolvedMarkers,
    unresolvedCount: unresolvedMarkers.reduce((acc, m) => acc + m.count, 0),
    hasSevereMarker: unresolvedMarkers.some((m) => m.severe),
    excerpt: bodyText.slice(0, 220),
  };
}

/**
 * Evaluates Gate 1: Dependency & Blocker Gate (weight: 30 points).
 */
function evaluateBlockerGate(issue, siteUrl = '') {
  const fields = issue?.fields || {};
  const issuelinks = fields.issuelinks || [];
  const subtasks = fields.subtasks || [];
  const base = siteUrl ? siteUrl.replace(/\/$/, '') : '';

  const openBlockers = [];
  const resolvedBlockers = [];
  const linkedRelated = [];

  for (const link of issuelinks) {
    const inwardType = (link?.type?.inward || '').toLowerCase();
    const outwardType = (link?.type?.outward || '').toLowerCase();

    if (link.inwardIssue) {
      const target = link.inwardIssue;
      const done = isStatusDone(target.fields?.status);
      const item = {
        key: target.key,
        url: base ? `${base}/browse/${target.key}` : '',
        summary: target.fields?.summary || '',
        status: target.fields?.status?.name || 'Unknown',
        priority: target.fields?.priority?.name || 'Medium',
        relation: link.type?.inward || 'relates to',
        done,
      };
      if (inwardType.includes('block') || inwardType.includes('depend')) {
        if (done) resolvedBlockers.push(item);
        else openBlockers.push(item);
      } else {
        linkedRelated.push(item);
      }
    }

    if (link.outwardIssue) {
      const target = link.outwardIssue;
      const done = isStatusDone(target.fields?.status);
      const item = {
        key: target.key,
        url: base ? `${base}/browse/${target.key}` : '',
        summary: target.fields?.summary || '',
        status: target.fields?.status?.name || 'Unknown',
        priority: target.fields?.priority?.name || 'Medium',
        relation: link.type?.outward || 'relates to',
        done,
      };
      if (outwardType.includes('is blocked by') || outwardType.includes('depends on')) {
        if (done) resolvedBlockers.push(item);
        else openBlockers.push(item);
      } else {
        linkedRelated.push(item);
      }
    }
  }

  const openSubtasks = [];
  for (const st of subtasks) {
    if (!isStatusDone(st.fields?.status)) {
      openSubtasks.push({
        key: st.key,
        url: base ? `${base}/browse/${st.key}` : '',
        summary: st.fields?.summary || '',
        status: st.fields?.status?.name || 'Open',
      });
    }
  }

  const maxPoints = 30;
  let score = maxPoints;
  score -= openBlockers.length * 16;
  score -= openSubtasks.length * 5;
  score = Math.max(0, score);

  let status = 'PASS';
  if (openBlockers.length > 0) status = 'FAIL';
  else if (openSubtasks.length > 0) status = 'WARN';

  const summary =
    openBlockers.length > 0
      ? `${openBlockers.length} open blocker(s): ${openBlockers.map((b) => `${b.key} (${b.status})`).join(', ')}`
      : openSubtasks.length > 0
      ? `0 blockers, but ${openSubtasks.length} open subtask(s) remain`
      : resolvedBlockers.length > 0
      ? `All ${resolvedBlockers.length} blocker(s) resolved and 0 open subtasks`
      : 'No open blockers or unfinished subtasks';

  return {
    id: 'blockers',
    name: 'Dependencies & Blockers',
    maxPoints,
    score,
    status,
    hardBlock: openBlockers.length > 0,
    summary,
    details: {
      openBlockers,
      resolvedBlockers,
      openSubtasks,
      linkedRelatedCount: linkedRelated.length,
    },
  };
}

/**
 * Evaluates Gate 2: Confluence ADR & Spec Alignment Gate (weight: 25 points).
 * Calibrated so an active severe ADR risk (5/25 FAIL) scores strictly lower
 * than having no spec yet (15/25 WARN).
 */
function evaluateAdrGate(analyzedPages) {
  const maxPoints = 25;
  const specPages = analyzedPages.filter(
    (p) =>
      (p.kind === 'adr' || p.kind === 'doc') &&
      !String(p.title || '').toLowerCase().startsWith('shipgate readiness brief')
  );

  if (specPages.length === 0) {
    return {
      id: 'adr_alignment',
      name: 'Confluence ADR & Spec Alignment',
      maxPoints,
      score: 15,
      status: 'WARN',
      hardBlock: false,
      summary: 'No linked Confluence ADR, RFC, or spec found for this issue/component',
      details: {
        matchedPages: [],
        pagesWithOpenRisks: [],
        stalePages: [],
      },
    };
  }

  // Only penalize open risks on ADR/spec pages or directly linked pages (prevents noisy CQL wiki docs from failing releases)
  const riskEligiblePages = specPages.filter((p) => p.kind === 'adr' || p.isDirectMatch);
  const pagesWithOpenRisks = riskEligiblePages.filter((p) => p.unresolvedCount > 0);
  const severePages = pagesWithOpenRisks.filter((p) => p.hasSevereMarker);
  const nonSevereRiskPages = pagesWithOpenRisks.filter((p) => !p.hasSevereMarker);
  const stalePages = riskEligiblePages.filter((p) => p.isStale);

  let score = maxPoints;
  // Severe markers (SECURITY REVIEW PENDING, OPEN QUESTION, DECISION NEEDED) heavily penalize (25 -> 5)
  score -= severePages.length * 20;
  score -= nonSevereRiskPages.length * 8;
  // Cap stale-doc penalty at -8 so legacy wiki pages never dominate readiness
  score -= Math.min(8, stalePages.length * 4);
  score = Math.max(0, score);

  let status = 'PASS';
  if (severePages.length > 0) status = 'FAIL';
  else if (nonSevereRiskPages.length > 0 || stalePages.length > 0) status = 'WARN';

  const summary =
    pagesWithOpenRisks.length > 0
      ? `${pagesWithOpenRisks.length} Confluence doc(s) with unresolved markers (${pagesWithOpenRisks
          .map(
            (p) =>
              `${p.title} [${p.matchSource}]: ${p.unresolvedMarkers.map((m) => m.marker).join('/')}`
          )
          .join('; ')})`
      : stalePages.length > 0
      ? `${specPages.length} spec(s) matched, but ${stalePages.length} stale (>90d)`
      : `${specPages.length} aligned Confluence spec/ADR page(s) (${specPages
          .map((p) => `${p.title} [${p.matchSource}]`)
          .join(', ')})`;

  return {
    id: 'adr_alignment',
    name: 'Confluence ADR & Spec Alignment',
    maxPoints,
    score,
    status,
    hardBlock: false,
    summary,
    details: {
      matchedPages: specPages,
      pagesWithOpenRisks,
      stalePages,
    },
  };
}

/**
 * Evaluates Gate 3: Incident & Regression Memory Gate (weight: 15 points).
 */
function evaluateIncidentGate(analyzedPages, relatedBugs = [], siteUrl = '') {
  const maxPoints = 15;
  const base = siteUrl ? siteUrl.replace(/\/$/, '') : '';
  const postmortems = analyzedPages.filter((p) => p.kind === 'postmortem');
  const openHighBugs = relatedBugs.filter(
    (b) =>
      !isStatusDone(b.fields?.status) &&
      ['highest', 'high', 'critical', 'blocker'].includes(
        String(b.fields?.priority?.name || '').toLowerCase()
      )
  );

  let score = maxPoints;
  if (openHighBugs.length > 0) {
    const bugPenalty = openHighBugs.reduce((acc, b) => {
      const p = String(b.fields?.priority?.name || '').toLowerCase();
      return acc + (['highest', 'critical', 'blocker'].includes(p) ? 12 : 7);
    }, 0);
    score -= Math.min(15, bugPenalty);
  }
  if (postmortems.some((p) => p.unresolvedCount > 0)) score -= 5;
  else if (postmortems.length > 0) score -= 2;
  score = Math.max(0, score);

  let status = 'PASS';
  if (openHighBugs.length > 0) status = 'FAIL';
  else if (postmortems.length > 0) status = 'WARN';

  const summary =
    openHighBugs.length > 0
      ? `${openHighBugs.length} open high-priority bug(s) on same component/labels (${openHighBugs
          .map((b) => b.key)
          .join(', ')})`
      : postmortems.length > 0
      ? `${postmortems.length} historical postmortem(s) matched (${postmortems
          .map((p) => `${p.title} [${p.matchSource}]`)
          .join(', ')}) — verify regression checklist`
      : 'No open high-priority regressions or unresolved postmortems matched';

  return {
    id: 'incident_memory',
    name: 'Incident & Regression Memory',
    maxPoints,
    score,
    status,
    hardBlock: false,
    summary,
    details: {
      postmortems,
      openHighBugs: openHighBugs.map((b) => ({
        key: b.key,
        url: base ? `${base}/browse/${b.key}` : '',
        summary: b.fields?.summary || '',
        priority: b.fields?.priority?.name || 'High',
        status: b.fields?.status?.name || 'Open',
      })),
    },
  };
}

/**
 * Evaluates Gate 4: Ownership & Verification Gate (weight: 15 points).
 */
function evaluateOwnershipGate(issue) {
  const maxPoints = 15;
  const fields = issue?.fields || {};
  const hasAssignee = Boolean(fields.assignee?.displayName || fields.assignee?.accountId);
  const descText = extractAdfText(fields.description);
  const hasRichDescription = descText.length >= 40;
  const hasAcceptanceCriteria = ACCEPTANCE_PATTERNS.some((p) => p.test(descText));

  const comments = fields.comment?.comments || [];
  const hasSignOffComment = comments.some((c) => isPositiveSignOffComment(extractAdfText(c.body)));

  let score = 0;
  if (hasAssignee) score += 5;
  if (hasRichDescription) score += 3;
  if (hasAcceptanceCriteria) score += 4;
  if (hasSignOffComment) score += 3;

  const missing = [];
  if (!hasAssignee) missing.push('unassigned');
  if (!hasRichDescription) missing.push('sparse description');
  if (!hasAcceptanceCriteria) missing.push('no acceptance/rollout criteria');
  if (!hasSignOffComment) missing.push('no positive review/QA sign-off comment');

  let status = 'PASS';
  if (!hasAssignee) status = 'FAIL';
  else if (missing.length > 0) status = 'WARN';

  const summary =
    missing.length === 0
      ? `Owned by ${fields.assignee.displayName} with acceptance criteria and positive review sign-off`
      : `Owner: ${fields.assignee?.displayName || 'Unassigned'} — missing: ${missing.join(', ')}`;

  return {
    id: 'ownership_verification',
    name: 'Ownership & Verification',
    maxPoints,
    score,
    status,
    hardBlock: false,
    summary,
    details: {
      assignee: fields.assignee?.displayName || null,
      hasRichDescription,
      hasAcceptanceCriteria,
      hasSignOffComment,
      missing,
    },
  };
}

/**
 * Gate 5 owner workload limits. The release owner is considered overloaded when live
 * Teamwork Graph data shows at least `openItems` other unfinished Jira work items
 * assigned to them, or at least `inProgressItems` of those in progress at the same time.
 */
export const OWNER_WORKLOAD_LIMITS = Object.freeze({
  openItems: 5,
  inProgressItems: 3,
  penalty: 4,
});

/**
 * Converts raw `atlassianUserAssignedJiraWorkItems` edges into flat work-item records.
 * Every field is optional: when the graph only returns `__typename` (minimal fallback
 * query, or a withheld scope) the record stays valid and its status is simply unknown.
 */
export function normalizeTeamworkGraphEdges(edges = []) {
  return (Array.isArray(edges) ? edges : [])
    .filter((edge) => edge?.node)
    .map((edge) => {
      const node = edge.node;
      const webUrl = String(node.webUrl || '');
      return {
        key: String(node.key || '').toUpperCase(),
        summary: String(node.summary || ''),
        status: String(node.status?.name || ''),
        statusCategory: String(node.status?.statusCategory?.key || '').toLowerCase(),
        url: webUrl.startsWith('https://') ? webUrl : '',
        type: String(node.__typename || 'JiraWorkItem'),
      };
    });
}

/**
 * Deterministically measures the release owner's concurrent workload from Teamwork Graph.
 * Returns `evaluated: false` (and therefore no penalty) whenever the data cannot honestly
 * be attributed to the owner: graph unavailable (e.g. background trigger), issue
 * unassigned, or work item statuses not returned.
 */
export function assessOwnerWorkload(teamworkGraph, { issueKey = '', hasAssignee = true, siteUrl = '' } = {}) {
  const base = siteUrl ? siteUrl.replace(/\/$/, '') : '';
  const notEvaluated = (reason) => ({
    evaluated: false,
    reason,
    openCount: 0,
    inProgressCount: 0,
    sampledCount: 0,
    truncated: false,
    overloaded: false,
    penalty: 0,
    openItems: [],
  });

  if (!teamworkGraph?.connected) return notEvaluated('graph-unavailable');
  if (!hasAssignee || teamworkGraph.subject === 'current-user') return notEvaluated('issue-unassigned');

  const ownKey = String(issueKey || '').toUpperCase();
  const seenKeys = new Set();
  const withStatus = [];
  for (const node of teamworkGraph.nodes || []) {
    const key = String(node?.key || '').toUpperCase();
    // The audited issue is the work being shipped, so it never counts against its owner
    if (!key || key === ownKey || seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (node.statusCategory || node.status) withStatus.push({ ...node, key });
  }

  const hasAnyStatus = (teamworkGraph.nodes || []).some((n) => n?.key && (n.statusCategory || n.status));
  if (!hasAnyStatus) return notEvaluated('status-unavailable');

  const open = withStatus
    .filter((n) => !isStatusDone({ name: n.status, statusCategory: { key: n.statusCategory } }))
    // Stable ordering (in-progress first, then by key) keeps evidence identical across runs
    .sort(
      (a, b) =>
        Number(b.statusCategory === 'indeterminate') - Number(a.statusCategory === 'indeterminate') ||
        a.key.localeCompare(b.key, 'en', { numeric: true })
    );
  const inProgressCount = open.filter((n) => n.statusCategory === 'indeterminate').length;
  const overloaded =
    open.length >= OWNER_WORKLOAD_LIMITS.openItems ||
    inProgressCount >= OWNER_WORKLOAD_LIMITS.inProgressItems;

  return {
    evaluated: true,
    reason: overloaded ? 'overloaded' : 'within-limits',
    openCount: open.length,
    inProgressCount,
    sampledCount: withStatus.length,
    truncated: Boolean(teamworkGraph.hasMore),
    overloaded,
    penalty: overloaded ? OWNER_WORKLOAD_LIMITS.penalty : 0,
    openItems: open.slice(0, 8).map((n) => ({
      key: n.key,
      summary: n.summary || '',
      status: n.status || n.statusCategory || 'Open',
      url: base ? `${base}/browse/${n.key}` : n.url || '',
    })),
  };
}

/**
 * Returns the verdict a snapshot would have without the interactive-only workload signal.
 * The background trigger cannot query Teamwork Graph, so drift and label sync compare this.
 */
export function getBaseVerdict(snapshotOrReport) {
  return snapshotOrReport?.baseVerdict || snapshotOrReport?.verdict || null;
}

/**
 * Evaluates Gate 5: Governance Decision Ledger & Owner Work Graph (weight: 15 points).
 * Enforces:
 * - Owner workload: live Teamwork Graph data showing an overloaded release owner
 *   subtracts a fixed penalty and raises WARN. Without that data nothing is subtracted
 *   and the gate summary says the workload was not scored.
 * - State-fingerprint binding: WAIVE/APPROVE becomes STALE if risk posture changed.
 *   Workload is deliberately outside the fingerprint, so it never expires a waiver.
 * - Human-in-the-loop governance: PROPOSED_* proposals from external MCP agents live in a
 *   separate slot and can NEVER overwrite or bypass a confirmed human BLOCK.
 */
function evaluateGraphAndDecisionGate(
  teamworkGraph,
  latestDecision,
  currentFingerprint,
  pendingProposalInput = null,
  workloadContext = {}
) {
  const maxPoints = 15;
  let score = 11;

  const twgNodeCount = Number(teamworkGraph?.nodeCount || 0);
  const twgConnected = Boolean(teamworkGraph?.connected) && twgNodeCount > 0;

  let decisionNote = 'No formal ship decision recorded yet';
  let status = 'PASS';
  let forceBlock = false;
  let waiverActive = false;
  let decisionStale = false;
  let pendingProposal = pendingProposalInput || null;

  // Backwards-compatible handling if a caller passes a PROPOSED_* entry directly as latestDecision
  let confirmedDecision = latestDecision || null;
  if (confirmedDecision && String(confirmedDecision.decision || '').toUpperCase().startsWith('PROPOSED_')) {
    if (!pendingProposal) pendingProposal = confirmedDecision;
    confirmedDecision = null;
  }

  if (confirmedDecision) {
    const dec = String(confirmedDecision.decision || '').toUpperCase();
    const matchesFingerprint =
      !confirmedDecision.stateFingerprint || confirmedDecision.stateFingerprint === currentFingerprint;

    if (dec === 'BLOCK') {
      score = 0;
      forceBlock = true;
      status = 'FAIL';
      decisionNote = `Explicitly BLOCKED by ${confirmedDecision.actor || 'team'}: ${confirmedDecision.rationale}`;
    } else if (!matchesFingerprint && (dec === 'APPROVE' || dec === 'WAIVE')) {
      decisionStale = true;
      status = 'WARN';
      score = Math.max(0, score - 2);
      decisionNote = `STALE ${dec} invalidated (risks changed since ${confirmedDecision.recordedAt || 'prior review'}; re-approval required)`;
    } else if (dec === 'APPROVE') {
      score = maxPoints;
      decisionNote = `Confirmed APPROVE by ${confirmedDecision.actor || 'team'} (${confirmedDecision.rationale})`;
    } else if (dec === 'WAIVE') {
      score = Math.min(maxPoints, score + 2);
      waiverActive = true;
      status = 'WARN';
      decisionNote = `Confirmed WAIVE (bound to ${currentFingerprint}) by ${confirmedDecision.actor || 'team'}: ${confirmedDecision.rationale}`;
    }
  }

  if (pendingProposal) {
    const propDec = String(pendingProposal.decision || 'PROPOSED_ACTION').toUpperCase();
    const proposalNote = `Pending human confirmation: ${propDec} proposed via ${pendingProposal.source || 'MCP'} by ${pendingProposal.actor || 'agent'} ("${pendingProposal.rationale}")`;
    if (forceBlock) {
      decisionNote = `${decisionNote} | ${proposalNote} (cannot override active human BLOCK)`;
    } else {
      status = 'WARN';
      decisionNote = confirmedDecision ? `${decisionNote} | ${proposalNote}` : proposalNote;
    }
  }

  const workload = assessOwnerWorkload(teamworkGraph, workloadContext);
  const ledgerScore = Math.max(0, Math.min(maxPoints, score));
  const finalScore = Math.max(0, ledgerScore - workload.penalty);
  if (workload.overloaded && status === 'PASS') status = 'WARN';

  // `twgCounts` is safe to persist; `twgDetail` adds issue keys the current viewer may see
  let twgCounts;
  let twgDetail = '';
  if (workload.evaluated) {
    const sample = workload.truncated ? ' in the first page of results' : '';
    twgCounts = `Teamwork Graph: owner has ${workload.openCount} other open assigned item(s)${sample}, ${workload.inProgressCount} in progress`;
    twgCounts += workload.overloaded
      ? ` (overload: limit is ${OWNER_WORKLOAD_LIMITS.openItems} open or ${OWNER_WORKLOAD_LIMITS.inProgressItems} in progress; ${finalScore - ledgerScore} points)`
      : ' (within limits)';
    if (workload.openItems.length > 0) {
      twgDetail = `: ${workload.openItems.map((i) => `${i.key} (${i.status})`).join(', ')}`;
    }
  } else if (workload.reason === 'issue-unassigned' && teamworkGraph?.connected) {
    twgCounts = 'Teamwork Graph: issue is unassigned, owner workload not scored';
  } else if (twgConnected) {
    twgCounts = `Teamwork Graph: ${twgNodeCount} assigned work edge(s), item status unavailable, workload not scored`;
  } else {
    twgCounts = `Teamwork Graph: ${teamworkGraph?.diagnostic || 'no edges queried'} Workload not scored.`;
  }

  return {
    id: 'graph_decision_ledger',
    name: 'Governance Ledger & Owner Work Graph',
    maxPoints,
    score: finalScore,
    // Zero or negative: how much the live workload signal changed this gate
    workloadAdjustment: finalScore - ledgerScore,
    status,
    hardBlock: forceBlock,
    waiverActive,
    decisionStale,
    pendingProposal,
    summary: `${twgCounts}${twgDetail} | ${decisionNote}`,
    // Used by Jira comments and Confluence briefs, which other people can read
    shareableSummary: `${twgCounts} | ${decisionNote}`,
    details: {
      teamworkGraph: {
        connected: twgConnected,
        nodeCount: twgNodeCount,
        source: teamworkGraph?.source || 'none',
        diagnostic: teamworkGraph?.diagnostic || '',
        nodes: (teamworkGraph?.nodes || []).slice(0, 8),
      },
      workload,
      latestDecision: confirmedDecision || null,
      stateFingerprint: currentFingerprint,
      decisionStale,
      pendingProposal,
    },
  };
}

/**
 * Maps a numeric score plus gate states onto SHIP / CAUTION / BLOCK.
 */
function deriveVerdict(score, gates) {
  const blockerGate = gates[0];
  const governanceGate = gates[4];
  if (governanceGate.hardBlock) return 'BLOCK';
  if (blockerGate.hardBlock && !governanceGate.waiverActive) return 'BLOCK';
  if (score < 60 && !governanceGate.waiverActive) return 'BLOCK';
  if (
    score < 82 ||
    governanceGate.waiverActive ||
    governanceGate.decisionStale ||
    gates.some((g) => g.status === 'FAIL')
  ) {
    return 'CAUTION';
  }
  return 'SHIP';
}

/**
 * Full 5-gate deterministic readiness evaluation for a single Jira issue.
 */
export function evaluateIssueContext({
  issue,
  confluencePages = [],
  relatedBugs = [],
  teamworkGraph = {},
  latestDecision = null,
  pendingProposal = null,
  previousSnapshot = null,
  siteUrl = '',
  nowMs = Date.now(),
}) {
  const issueKey = issue?.key || 'UNKNOWN';
  const base = siteUrl ? siteUrl.replace(/\/$/, '') : '';
  const analyzedPages = confluencePages.map((p) => analyzeConfluencePage(p, nowMs, issueKey));

  const g1 = evaluateBlockerGate(issue, base);
  const g2 = evaluateAdrGate(analyzedPages);
  const g3 = evaluateIncidentGate(analyzedPages, relatedBugs, base);
  const g4 = evaluateOwnershipGate(issue);

  const stateFingerprint = computeStateFingerprint({
    openBlockerKeys: g1.details.openBlockers.map((b) => b.key),
    adrRiskTokens: g2.details.pagesWithOpenRisks.flatMap((p) =>
      p.unresolvedMarkers.map((m) => `${p.id}:${m.marker}`)
    ),
    openHighBugKeys: g3.details.openHighBugs.map((b) => b.key),
  });

  const g5 = evaluateGraphAndDecisionGate(
    teamworkGraph,
    latestDecision,
    stateFingerprint,
    pendingProposal,
    { issueKey, hasAssignee: Boolean(issue?.fields?.assignee), siteUrl: base }
  );

  const gates = [g1, g2, g3, g4, g5];
  const score = gates.reduce((sum, g) => sum + g.score, 0);

  const verdict = deriveVerdict(score, gates);
  // The same evaluation without the workload signal: exactly what the background trigger sees
  const baseScore = score - g5.workloadAdjustment;
  const baseVerdict = deriveVerdict(baseScore, gates);
  const workload = g5.details.workload;

  const recommendations = [];
  if (g5.decisionStale) {
    recommendations.push(
      'Prior approval/waiver was automatically invalidated because blockers or ADR risks changed — human re-approval required.'
    );
  }
  if (g5.pendingProposal) {
    recommendations.push(
      `Confirm or reject pending ${g5.pendingProposal.decision} proposal in the ShipGate panel.`
    );
  }
  if (g1.details.openBlockers.length > 0) {
    recommendations.push(
      `Resolve open blocker(s): ${g1.details.openBlockers.map((b) => b.key).join(', ')} before shipping.`
    );
  }
  if (g1.details.openSubtasks.length > 0) {
    recommendations.push(
      `Complete ${g1.details.openSubtasks.length} remaining subtask(s): ${g1.details.openSubtasks
        .map((s) => s.key)
        .join(', ')}.`
    );
  }
  if (g2.details.pagesWithOpenRisks.length > 0) {
    recommendations.push(
      `Close unresolved ADR/spec risk markers in: ${g2.details.pagesWithOpenRisks
        .map((p) => p.title)
        .join(', ')}.`
    );
  } else if (g2.details.matchedPages.length === 0) {
    recommendations.push(
      'Link or publish a Confluence ADR / Readiness Brief to preserve architectural context.'
    );
  }
  if (g3.details.openHighBugs.length > 0) {
    recommendations.push(
      `Triage open high-priority regression(s): ${g3.details.openHighBugs
        .map((b) => b.key)
        .join(', ')}.`
    );
  }
  if (g3.details.postmortems.length > 0) {
    recommendations.push(
      `Verify mitigation checklist from past postmortem(s): ${g3.details.postmortems
        .map((p) => p.title)
        .join(', ')}.`
    );
  }
  if (workload.overloaded) {
    recommendations.push(
      `Rebalance the release owner's workload or name a backup owner: Teamwork Graph shows ${workload.openCount} other open assigned item(s), ${workload.inProgressCount} in progress.`
    );
  }
  if (g4.details.missing.length > 0) {
    recommendations.push(`Complete ownership/verification gaps: ${g4.details.missing.join(', ')}.`);
  }
  if (recommendations.length === 0) {
    recommendations.push('All 5 ShipGate context gates passed. Ready to ship with confidence.');
  }

  const labelForVerdict =
    verdict === 'SHIP'
      ? 'shipgate-ready'
      : verdict === 'CAUTION'
      ? 'shipgate-caution'
      : 'shipgate-blocked';

  // Drift is tracked on the base verdict so that alternating between the interactive panel
  // (with Teamwork Graph) and the background trigger (without it) never fakes a transition
  let lastTransition = previousSnapshot?.lastTransition || null;
  const previousBaseVerdict = getBaseVerdict(previousSnapshot);
  if (previousBaseVerdict && previousBaseVerdict !== baseVerdict) {
    lastTransition = {
      from: previousBaseVerdict,
      to: baseVerdict,
      fromScore: previousSnapshot.baseScore ?? previousSnapshot.score,
      toScore: baseScore,
      changedAt: new Date(nowMs).toISOString(),
    };
  }

  const evidenceLinks = [
    ...g1.details.openBlockers.map((b) => ({
      kind: 'Blocker',
      label: `${b.key}: ${b.summary}`,
      url: b.url,
      provenance: 'Jira Issue Link',
    })),
    ...g2.details.matchedPages.map((p) => ({
      kind: p.kind === 'adr' ? 'ADR/Spec' : 'Confluence',
      label: p.title,
      url: p.url,
      provenance: p.matchSource,
    })),
    ...g3.details.postmortems.map((p) => ({
      kind: 'Postmortem',
      label: p.title,
      url: p.url,
      provenance: p.matchSource,
    })),
    ...g3.details.openHighBugs.map((b) => ({
      kind: 'Regression Bug',
      label: `${b.key}: ${b.summary}`,
      url: b.url,
      provenance: 'Jira Component/Label',
    })),
    ...(workload.overloaded ? workload.openItems.slice(0, 5) : []).map((item) => ({
      kind: 'Owner Workload',
      label: item.summary ? `${item.key}: ${item.summary} (${item.status})` : `${item.key} (${item.status})`,
      url: item.url,
      provenance: 'Teamwork Graph',
    })),
  ];

  return {
    issueKey,
    issueUrl: base ? `${base}/browse/${issueKey}` : '',
    summary: issue?.fields?.summary || '',
    issueStatus: issue?.fields?.status?.name || 'Unknown',
    priority: issue?.fields?.priority?.name || 'Medium',
    assignee: issue?.fields?.assignee?.displayName || 'Unassigned',
    projectKey: issue?.fields?.project?.key || issueKey.split('-')[0] || '',
    evaluatedAt: new Date(nowMs).toISOString(),
    score,
    verdict,
    baseScore,
    baseVerdict,
    ownerWorkloadAdjustment: g5.workloadAdjustment,
    recommendedLabel: labelForVerdict,
    stateFingerprint,
    lastTransition,
    pendingProposal: g5.pendingProposal,
    decisionStale: g5.decisionStale,
    keywordsUsed: extractIssueKeywords(issue),
    evidenceLinks,
    gates,
    recommendations,
    contextSummary: {
      openBlockersCount: g1.details.openBlockers.length,
      openSubtasksCount: g1.details.openSubtasks.length,
      confluenceSpecsCount: g2.details.matchedPages.length,
      adrOpenRisksCount: g2.details.pagesWithOpenRisks.length,
      postmortemsCount: g3.details.postmortems.length,
      openHighBugsCount: g3.details.openHighBugs.length,
      teamworkGraphConnected: g5.details.teamworkGraph.connected,
      teamworkGraphNodes: g5.details.teamworkGraph.nodeCount,
      ownerWorkloadEvaluated: workload.evaluated,
      ownerOpenItemsCount: workload.openCount,
      ownerInProgressCount: workload.inProgressCount,
    },
  };
}

/**
 * Generates clean Confluence Storage XHTML for a Release Readiness Brief page.
 */
export function buildConfluenceBriefHtml(report) {
  const esc = (v) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const rows = report.gates
    .map(
      (g) =>
        `<tr><td><strong>${esc(g.name)}</strong></td><td>${esc(g.status)}</td><td>${g.score} / ${g.maxPoints}</td><td>${esc(g.shareableSummary || g.summary)}</td></tr>`
    )
    .join('');

  const recs = report.recommendations.map((r) => `<li>${esc(r)}</li>`).join('');

  return [
    `<h1>ShipGate Release Readiness Brief — ${esc(report.issueKey)}</h1>`,
    `<p><strong>Issue:</strong> ${esc(report.issueKey)} — ${esc(report.summary)}<br/>` +
      `<strong>Readiness Score:</strong> ${report.score} / 100 | <strong>Verdict:</strong> ${esc(report.verdict)} | <strong>State Fingerprint:</strong> <code>${esc(report.stateFingerprint)}</code><br/>` +
      `<strong>Owner:</strong> ${esc(report.assignee)} | <strong>Evaluated At:</strong> ${esc(report.evaluatedAt)}</p>`,
    `<h2>5-Gate Context Audit</h2>`,
    `<table><tbody><tr><th>Gate</th><th>Status</th><th>Score</th><th>Verified Evidence</th></tr>${rows}</tbody></table>`,
    `<h2>Actionable Recommendations</h2>`,
    `<ul>${recs}</ul>`,
    `<p><em>Canonical Readiness Brief maintained by ShipGate (Atlassian Forge + Rovo + Teamwork Graph + Atlassian MCP).</em></p>`,
  ].join('');
}

/**
 * Builds an Atlassian Document Format (ADF) comment for Jira issue audit sync.
 */
export function buildJiraCommentAdf(report, extraNote = '') {
  const lines = [
    `ShipGate Readiness Audit — ${report.verdict} (${report.score}/100 · ${report.stateFingerprint})`,
    ...report.gates.map(
      (g) => `• [${g.status}] ${g.name} (${g.score}/${g.maxPoints}): ${g.shareableSummary || g.summary}`
    ),
    ...(report.recommendations.length > 0
      ? [`Next steps: ${report.recommendations.join(' ')}`]
      : []),
  ];
  if (extraNote) lines.push(extraNote);

  return {
    type: 'doc',
    version: 1,
    content: lines.map((text, idx) => ({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text,
          ...(idx === 0 ? { marks: [{ type: 'strong' }] } : {}),
        },
      ],
    })),
  };
}

function pickNewestGovernanceRecord(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const aMs = Date.parse(a.recordedAt || '') || 0;
  const bMs = Date.parse(b.recordedAt || '') || 0;
  return bMs > aMs ? b : a;
}

/**
 * Reconciles Forge KVS governance state with the Jira Issue Property mirror so
 * external Atlassian MCP proposals (rovo:mcp) and Jira UI confirmations stay in sync
 * even when Forge partitions KVS across multi-product installations.
 */
export function mergeGovernanceState(kvsDecision, kvsProposal, mirroredState = null) {
  const latestDecision = pickNewestGovernanceRecord(
    kvsDecision || null,
    mirroredState?.latestDecision || null
  );
  const rawProposal = pickNewestGovernanceRecord(
    kvsProposal || null,
    mirroredState?.pendingProposal || null
  );

  let pendingProposal = rawProposal;
  if (latestDecision && rawProposal) {
    const decMs = Date.parse(latestDecision.recordedAt || '') || 0;
    const propMs = Date.parse(rawProposal.recordedAt || '') || 0;
    if (decMs >= propMs) {
      pendingProposal = null;
    }
  }

  return { latestDecision, pendingProposal };
}
