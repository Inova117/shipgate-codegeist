/**
 * ShipGate Orchestration Service (v3 — Bar Raiser Hardened)
 *
 * Single source of truth used identically by Jira Issue Panel,
 * Project Control Tower, Rovo Agent, Atlassian MCP, and Jira Triggers.
 */
import {
  buildConfluenceBriefHtml,
  buildJiraCommentAdf,
  evaluateIssueContext,
  extractIssueKeywords,
} from '../engine/scoring.js';
import {
  checkProjectApproverPermission,
  createConfluencePage,
  createJiraBlockLink,
  createJiraIssue,
  createJiraRemoteLink,
  fetchConfluencePageById,
  fetchCurrentUser,
  fetchJiraIssue,
  fetchLinkedConfluencePages,
  fetchRelatedBugs,
  fetchSiteBaseUrl,
  listConfluenceSpaces,
  postJiraComment,
  queryTeamworkGraphContext,
  searchConfluencePages,
  searchJiraIssues,
  syncJiraVerdictLabel,
  updateConfluencePage,
} from './atlassian.js';
import {
  getCanonicalBriefPage,
  getLatestDecision,
  getPendingProposal,
  getSeedRecord,
  getSnapshot,
  listRecentDecisions,
  saveCanonicalBriefPage,
  saveDecision,
  saveSeedRecord,
  saveSnapshot,
} from './storage.js';

/**
 * Merges directly-linked Confluence pages (Jira Remote Links) with CQL matches,
 * preserving highest-confidence provenance when a page appears in both sets.
 */
function mergeConfluencePages(directPages = [], cqlPages = []) {
  const byId = new Map();
  for (const p of directPages) {
    if (p?.id) byId.set(String(p.id), p);
  }
  for (const p of cqlPages) {
    if (p?.id && !byId.has(String(p.id))) {
      byId.set(String(p.id), p);
    }
  }
  return Array.from(byId.values());
}

/**
 * Evaluates a single Jira issue end-to-end across Jira, Remote Links, Confluence,
 * Teamwork Graph, and KVS (snapshots + governance ledger).
 */
export async function evaluateIssueEndToEnd(
  issueKey,
  { useAppAuth = false, preloadedIssue = null, siteUrl: siteUrlHint = '' } = {}
) {
  const cleanKey = String(issueKey || preloadedIssue?.key || '').trim().toUpperCase();
  if (!cleanKey) {
    throw new Error('Missing required issueKey');
  }

  const [issue, siteUrl] = await Promise.all([
    preloadedIssue ? Promise.resolve(preloadedIssue) : fetchJiraIssue(cleanKey, { useAppAuth }),
    fetchSiteBaseUrl({ useAppAuth, fallbackUrl: siteUrlHint }),
  ]);
  const keywords = extractIssueKeywords(issue);

  const [directPages, cqlPages, relatedBugs, latestDecision, pendingProposal, previousSnapshot] =
    await Promise.all([
      fetchLinkedConfluencePages(cleanKey, { useAppAuth, siteUrl }),
      searchConfluencePages(keywords, { useAppAuth, siteUrl }),
      fetchRelatedBugs(issue, { useAppAuth }),
      getLatestDecision(cleanKey),
      getPendingProposal(cleanKey),
      getSnapshot(cleanKey),
    ]);

  const teamworkGraph = await queryTeamworkGraphContext({
    useAppAuth,
    issue,
    remoteLinksCount: directPages.length,
  });

  const mergedPages = mergeConfluencePages(directPages, cqlPages);

  const report = evaluateIssueContext({
    issue,
    confluencePages: mergedPages,
    relatedBugs,
    teamworkGraph,
    latestDecision,
    pendingProposal,
    previousSnapshot,
    siteUrl,
  });

  await saveSnapshot(cleanKey, report);
  return report;
}

/**
 * Runs async tasks with bounded concurrency so project scans stay fast without hitting rate limits.
 */
async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Scans active (non-Done) issues in a Jira project using the EXACT SAME evaluation
 * pipeline as the Issue Panel so Control Tower and Panel scores always match 100%.
 */
export async function scanProjectReleaseEndToEnd(projectKey, { maxIssues = 15, siteUrl = '' } = {}) {
  const cleanProject = String(projectKey || '').trim().toUpperCase();
  if (!cleanProject) {
    throw new Error('Missing required projectKey');
  }

  const limit = Math.min(25, Math.max(1, Number(maxIssues) || 15));
  const jql = `project = "${cleanProject}" AND statusCategory != Done ORDER BY updated DESC`;

  const [issues, recentDecisions, seedRecord, resolvedSiteUrl] = await Promise.all([
    searchJiraIssues(jql, { maxResults: limit }),
    listRecentDecisions(cleanProject, 50),
    getSeedRecord(cleanProject),
    fetchSiteBaseUrl({ useAppAuth: false, fallbackUrl: siteUrl }),
  ]);

  const results = await mapWithConcurrency(issues, 4, async (issue) =>
    evaluateIssueEndToEnd(issue.key, { preloadedIssue: issue, siteUrl: resolvedSiteUrl })
  );

  const counts = { SHIP: 0, CAUTION: 0, BLOCK: 0 };
  let totalScore = 0;
  for (const r of results) {
    counts[r.verdict] = (counts[r.verdict] || 0) + 1;
    totalScore += r.score;
  }

  const avgScore = results.length > 0 ? Math.round(totalScore / results.length) : 0;

  // Use Teamwork Graph status from the first evaluated issue (or run fresh if project has 0 active issues)
  const teamworkGraph =
    results[0]?.gates?.[4]?.details?.teamworkGraph ||
    (await queryTeamworkGraphContext({ useAppAuth: false }));

  return {
    projectKey: cleanProject,
    scannedAt: new Date().toISOString(),
    issueCount: results.length,
    averageScore: avgScore,
    verdictCounts: counts,
    teamworkGraph,
    recentDecisions,
    seedRecord,
    issues: results,
  };
}

/**
 * Publishes or updates ONE canonical Confluence Release Readiness Brief per Jira issue.
 * Repeated clicks bump the Confluence page version instead of creating duplicate pages.
 */
export async function publishReadinessBriefEndToEnd(issueKey, spaceKey = '') {
  const report = await evaluateIssueEndToEnd(issueKey);
  const spaces = await listConfluenceSpaces();
  if (spaces.length === 0) {
    throw new Error('No accessible Confluence space found to publish the readiness brief.');
  }

  const targetSpace =
    (spaceKey &&
      spaces.find((s) => String(s.key || '').toUpperCase() === String(spaceKey).toUpperCase())) ||
    spaces[0];

  const canonicalTitle = `ShipGate Readiness Brief — ${report.issueKey}`;
  const bodyHtml = buildConfluenceBriefHtml(report);
  const existingRecord = await getCanonicalBriefPage(report.issueKey);

  let pageResult = null;
  let actionTaken = 'created';

  if (existingRecord?.pageId) {
    const livePage = await fetchConfluencePageById(existingRecord.pageId);
    if (livePage) {
      pageResult = await updateConfluencePage({
        pageId: existingRecord.pageId,
        title: canonicalTitle,
        bodyHtml,
        nextVersionNumber: (livePage.versionNumber || 1) + 1,
      });
      actionTaken = 'updated';
    }
  }

  if (!pageResult) {
    pageResult = await createConfluencePage({
      spaceId: targetSpace.id,
      title: canonicalTitle,
      bodyHtml,
    });
    actionTaken = 'created';
  }

  await saveCanonicalBriefPage(report.issueKey, {
    pageId: pageResult.id,
    spaceKey: targetSpace.key,
    title: pageResult.title,
    versionNumber: pageResult.versionNumber,
    webui: pageResult.webui,
  });

  const commentAdf = buildJiraCommentAdf(
    report,
    `Canonical Confluence Readiness Brief ${actionTaken} (v${pageResult.versionNumber}) in space ${targetSpace.key}: "${pageResult.title}".`
  );
  await postJiraComment(report.issueKey, commentAdf);

  return {
    issueKey: report.issueKey,
    score: report.score,
    verdict: report.verdict,
    spaceKey: targetSpace.key,
    pageId: pageResult.id,
    pageTitle: pageResult.title,
    versionNumber: pageResult.versionNumber,
    actionTaken,
    webui: pageResult.webui,
  };
}

/**
 * Syncs the computed verdict label and audit comment onto a Jira issue.
 */
export async function syncIssueToJiraEndToEnd(issueKey) {
  const issue = await fetchJiraIssue(issueKey);
  const report = await evaluateIssueEndToEnd(issueKey, { preloadedIssue: issue });
  const updatedLabels = await syncJiraVerdictLabel(
    report.issueKey,
    issue.fields?.labels || [],
    report.recommendedLabel
  );
  await postJiraComment(report.issueKey, buildJiraCommentAdf(report));

  return {
    issueKey: report.issueKey,
    verdict: report.verdict,
    score: report.score,
    labels: updatedLabels,
  };
}

/**
 * Records a governance-enforced ship decision (APPROVE / BLOCK / WAIVE):
 * - External AI agents calling via MCP/Rovo (`source: 'mcp'`) can issue a fail-safe BLOCK,
 *   but APPROVE/WAIVE requests are recorded as `PROPOSED_APPROVE` / `PROPOSED_WAIVE` requiring
 *   human approver confirmation in Jira.
 * - Human APPROVE/WAIVE actions in the Jira UI verify project approver permissions via Jira API.
 * - Every decision is bound to the issue's current `stateFingerprint` so new blockers invalidate it.
 */
export async function recordShipDecisionEndToEnd({
  issueKey,
  decision,
  rationale,
  source = 'ui',
}) {
  const cleanKey = String(issueKey || '').trim().toUpperCase();
  const rawDecision = String(decision || '').trim().toUpperCase();
  if (!['APPROVE', 'BLOCK', 'WAIVE'].includes(rawDecision)) {
    throw new Error('Decision must be one of: APPROVE, BLOCK, or WAIVE.');
  }
  const cleanRationale = String(rationale || '').trim();
  if (cleanRationale.length < 5) {
    throw new Error('Please provide a clear rationale (at least 5 characters).');
  }

  const projectKey = cleanKey.split('-')[0] || '';
  const currentReport = await evaluateIssueEndToEnd(cleanKey);

  let effectiveDecision = rawDecision;
  if (source === 'mcp' && (rawDecision === 'APPROVE' || rawDecision === 'WAIVE')) {
    // External agents cannot unilaterally bypass a release gate
    effectiveDecision = `PROPOSED_${rawDecision}`;
  } else if (source === 'ui' && (rawDecision === 'APPROVE' || rawDecision === 'WAIVE')) {
    const perm = await checkProjectApproverPermission(projectKey);
    if (!perm.allowed) {
      throw new Error(
        `Permission denied: ${perm.reason}. Only project administrators or release approvers can confirm ${rawDecision}.`
      );
    }
  }

  const user = await fetchCurrentUser();
  const entry = await saveDecision({
    issueKey: cleanKey,
    projectKey,
    decision: effectiveDecision,
    rationale: cleanRationale,
    actor: user.displayName || 'Team Member',
    source,
    stateFingerprint: currentReport.stateFingerprint,
  });

  const updatedReport = await evaluateIssueEndToEnd(cleanKey);
  await postJiraComment(
    cleanKey,
    buildJiraCommentAdf(
      updatedReport,
      `ShipGate Governance Decision (${source.toUpperCase()}): ${entry.decision} by ${entry.actor} [fingerprint ${entry.stateFingerprint}] — "${entry.rationale}".`
    )
  );

  return {
    decision: entry,
    report: updatedReport,
  };
}

/**
 * Trigger handler for `avi:jira:updated:issue`:
 * Detects verdict transitions, records drift in KVS, and syncs the shipgate-* label
 * ONLY when the label actually changed (loop-guarded).
 */
export async function handleIssueUpdatedTrigger(issueKey) {
  const issue = await fetchJiraIssue(issueKey, { useAppAuth: true });
  const prev = await getSnapshot(issueKey);
  const report = await evaluateIssueEndToEnd(issueKey, {
    useAppAuth: true,
    preloadedIssue: issue,
  });

  const currentLabels = issue?.fields?.labels || [];
  const existingShipgate = currentLabels.filter((l) => String(l).startsWith('shipgate-'));
  const needsLabelSync =
    prev?.verdict &&
    prev.verdict !== report.verdict &&
    !(existingShipgate.length === 1 && existingShipgate[0] === report.recommendedLabel);

  if (needsLabelSync) {
    await syncJiraVerdictLabel(issueKey, currentLabels, report.recommendedLabel, {
      useAppAuth: true,
    });
  }

  return {
    issueKey,
    previousVerdict: prev?.verdict || null,
    verdict: report.verdict,
    score: report.score,
    labelSynced: Boolean(needsLabelSync),
  };
}

/**
 * Idempotent One-Click Judge Sandbox Seeder:
 * Creates a realistic cross-product software release scenario once per project
 * (Jira issues + Blocks link + Confluence ADR with remote link + SEV-1 Postmortem).
 */
export async function seedDemoWorkspaceEndToEnd(projectKey) {
  const cleanProject = String(projectKey || '').trim().toUpperCase();
  const existingSeed = await getSeedRecord(cleanProject);
  if (existingSeed) {
    return {
      ...existingSeed,
      alreadySeeded: true,
    };
  }

  const user = await fetchCurrentUser();
  const spaces = await listConfluenceSpaces();

  const blocker = await createJiraIssue({
    projectKey: cleanProject,
    issueTypeName: 'Task',
    summary: 'PCI-DSS Webhook HMAC Signature Verification Audit',
    descriptionText:
      'Security engineering must validate HMAC-SHA256 replay protection on the payment webhook endpoint before v3 cutover.\n\nAcceptance Criteria: Replay window <= 300s verified in staging with automated negative tests.',
    labels: ['payments', 'security', 'release-v3'],
    priorityName: 'Highest',
    assigneeAccountId: user.accountId,
  });

  const primary = await createJiraIssue({
    projectKey: cleanProject,
    issueTypeName: 'Task',
    summary: 'Payment Gateway v3 Production Cutover',
    descriptionText:
      'Switch live checkout traffic from legacy gateway v2 to v3 async webhook pipeline.\n\nRollout Plan: Canary 5% -> 25% -> 100% with automated rollback if error rate > 0.5%.',
    labels: ['payments', 'webhooks', 'release-v3'],
    priorityName: 'High',
    assigneeAccountId: user.accountId,
  });

  const readyTask = await createJiraIssue({
    projectKey: cleanProject,
    issueTypeName: 'Task',
    summary: 'Structured Latency Telemetry for Checkout API',
    descriptionText:
      'Add p95/p99 OpenTelemetry latency histograms to checkout endpoints.\n\nAcceptance Criteria: Dashboards live in staging, zero memory regression, rollback flag verified.',
    labels: ['telemetry', 'release-v3'],
    priorityName: 'Medium',
    assigneeAccountId: user.accountId,
  });

  await postJiraComment(readyTask.key, {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'QA passed and verified in staging. LGTM — ready to ship.',
          },
        ],
      },
    ],
  });

  await createJiraBlockLink(blocker.key, primary.key);

  const siteUrl = await fetchSiteBaseUrl({ useAppAuth: false });

  const createdPages = [];
  if (spaces.length > 0) {
    const space = spaces[0];
    const uniqueSuffix = `${cleanProject}-${primary.key}`;
    const adrPage = await createConfluencePage({
      spaceId: space.id,
      title: `ADR-014: Payment Gateway v3 Architecture (${uniqueSuffix})`,
      bodyHtml:
        `<h1>ADR-014: Payment Gateway v3 Cutover</h1>` +
        `<p>Covers Jira issue <strong>${primary.key}</strong> and payments webhook migration.</p>` +
        `<h2>Open Risks</h2>` +
        `<p><strong>OPEN QUESTION:</strong> Confirm idempotency key TTL for duplicate Stripe/PayPal webhook retries before 100% cutover.</p>` +
        `<p><strong>SECURITY REVIEW PENDING:</strong> Linked to ${blocker.key}.</p>`,
    });
    createdPages.push(adrPage);

    if (siteUrl && adrPage.webui) {
      await createJiraRemoteLink(primary.key, {
        url: `${siteUrl}/wiki${adrPage.webui}`,
        title: adrPage.title,
      });
    }

    const postmortemPage = await createConfluencePage({
      spaceId: space.id,
      title: `Postmortem: Payments Webhook Retry Storm (${cleanProject})`,
      bodyHtml:
        `<h1>Incident Postmortem — Payments Webhook Retry Storm</h1>` +
        `<p>Component: <strong>payments</strong> / <strong>webhooks</strong>. Root cause: unthrottled retries overwhelmed DB pool during gateway switchover.</p>` +
        `<p>Mandatory regression checklist: enforce exponential backoff and circuit breaker before any payments cutover.</p>`,
    });
    createdPages.push(postmortemPage);
  }

  const record = {
    projectKey: cleanProject,
    alreadySeeded: false,
    createdIssues: [
      { key: primary.key, role: 'Blocked Release Cutover (BLOCK expected)' },
      { key: blocker.key, role: 'Open Security Blocker' },
      { key: readyTask.key, role: 'Verified Telemetry Task (SHIP expected)' },
    ],
    createdPages,
  };

  await saveSeedRecord(cleanProject, record);
  return record;
}
