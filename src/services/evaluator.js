/**
 * ShipGate Orchestration Service
 *
 * Single source of truth used identically by Jira Issue Panel,
 * Project Control Tower, Rovo Agent, Atlassian MCP, and Jira Triggers.
 */
import {
  buildConfluenceBriefHtml,
  buildJiraCommentAdf,
  evaluateIssueContext,
  extractIssueKeywords,
  getBaseVerdict,
  mergeGovernanceState,
} from '../engine/scoring.js';
import {
  checkProjectApproverPermission,
  createConfluencePage,
  createJiraBlockLink,
  createJiraIssue,
  createJiraRemoteLink,
  fetchConfluencePageById,
  fetchCurrentUser,
  fetchJiraGovernanceState,
  fetchJiraIssue,
  fetchLinkedConfluencePages,
  fetchRelatedBugs,
  fetchSiteBaseUrl,
  listConfluenceSpaces,
  postJiraComment,
  queryTeamworkGraphContext,
  saveJiraGovernanceState,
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
 * Upper-cases an issue key and turns typographic hyphens back into ASCII, because the
 * Control Tower renders keys with a non-breaking hyphen that users may copy and paste.
 */
function normalizeIssueKey(issueKey) {
  return String(issueKey || '')
    .replace(/[\u2010-\u2015]/g, '-')
    .trim()
    .toUpperCase();
}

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
  const cleanKey = normalizeIssueKey(issueKey || preloadedIssue?.key);
  if (!cleanKey) {
    throw new Error('Missing required issueKey');
  }

  const [issue, siteUrl] = await Promise.all([
    preloadedIssue ? Promise.resolve(preloadedIssue) : fetchJiraIssue(cleanKey, { useAppAuth }),
    fetchSiteBaseUrl({ useAppAuth, fallbackUrl: siteUrlHint }),
  ]);
  const keywords = extractIssueKeywords(issue);

  const [
    directPages,
    cqlPages,
    relatedBugs,
    kvsDecision,
    kvsProposal,
    mirroredGov,
    previousSnapshot,
  ] = await Promise.all([
    fetchLinkedConfluencePages(cleanKey, { useAppAuth, siteUrl }),
    searchConfluencePages(keywords, { useAppAuth, siteUrl }),
    fetchRelatedBugs(issue, { useAppAuth }),
    getLatestDecision(cleanKey),
    getPendingProposal(cleanKey),
    fetchJiraGovernanceState(cleanKey, { useAppAuth }),
    getSnapshot(cleanKey),
  ]);

  const { latestDecision, pendingProposal } = mergeGovernanceState(
    kvsDecision,
    kvsProposal,
    mirroredGov
  );

  const teamworkGraph = await queryTeamworkGraphContext({ useAppAuth, issue });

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
 * Scans active (non-Done) issues in a Jira project with the same evaluation pipeline
 * the Issue Panel uses.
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

  // Summarise Teamwork Graph with the most loaded release owner in the queue
  // (or query the current user's graph when the project has no active issues)
  const graphGates = results
    .map((r) => r.gates[4])
    .sort(
      (a, b) =>
        Number(b.details.workload.overloaded) - Number(a.details.workload.overloaded) ||
        Number(b.details.workload.evaluated) - Number(a.details.workload.evaluated) ||
        b.details.workload.openCount - a.details.workload.openCount ||
        b.details.teamworkGraph.nodeCount - a.details.teamworkGraph.nodeCount
    );
  const peakGraph = graphGates[0]?.details;
  const teamworkGraph = peakGraph
    ? {
        ...peakGraph.teamworkGraph,
        workload: peakGraph.workload,
        adjustedIssueCount: results.filter((r) => r.ownerWorkloadAdjustment < 0).length,
      }
    : await queryTeamworkGraphContext({ useAppAuth: false });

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
  const cleanKey = normalizeIssueKey(issueKey);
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

  // Mirror governance state onto the Jira issue property so external MCP (rovo:mcp)
  // and Jira UI stay in sync across Forge's per-product KVS partitions
  const existingMirror = await fetchJiraGovernanceState(cleanKey);
  const nextMirror = String(entry.decision || '').startsWith('PROPOSED_')
    ? {
        latestDecision: existingMirror?.latestDecision || currentReport.latestDecision || null,
        pendingProposal: entry,
      }
    : {
        latestDecision: entry,
        pendingProposal: null,
      };
  await saveJiraGovernanceState(cleanKey, nextMirror);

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
  // Compare base verdicts: the trigger cannot see the interactive-only workload signal
  const previousVerdict = getBaseVerdict(prev);
  const needsLabelSync =
    previousVerdict &&
    previousVerdict !== report.baseVerdict &&
    !(existingShipgate.length === 1 && existingShipgate[0] === report.recommendedLabel);

  if (needsLabelSync) {
    await syncJiraVerdictLabel(issueKey, currentLabels, report.recommendedLabel, {
      useAppAuth: true,
    });
  }

  return {
    issueKey,
    previousVerdict,
    verdict: report.verdict,
    score: report.score,
    labelSynced: Boolean(needsLabelSync),
  };
}

/**
 * Creates the seeder's postmortem page in the first Confluence space that accepts it
 * (global spaces first). Doubles as the write-permission preflight: if no space works,
 * it throws an actionable message and nothing has been created in Jira yet.
 */
async function createSeedPostmortem(projectKey) {
  const notStarted = 'Seeding not started, nothing was created in Jira.';
  let spaces = [];
  try {
    spaces = await listConfluenceSpaces();
  } catch (err) {
    throw new Error(
      `${notStarted} ShipGate could not read Confluence (${err.message}). Install ShipGate on Confluence on this same site, check that you have Confluence access, then click Seed again.`
    );
  }
  if (spaces.length === 0) {
    throw new Error(
      `${notStarted} No accessible Confluence space was found. Create a Confluence space (or ask for access to one), then click Seed again.`
    );
  }

  const candidates = [...spaces]
    .sort((a, b) => Number(b.type === 'global') - Number(a.type === 'global'))
    .slice(0, 3);
  const baseTitle = `Postmortem: Payments Webhook Retry Storm (${projectKey})`;
  // The second title covers a space that still holds a page from an earlier attempt
  const titles = [baseTitle, `${baseTitle} ${Date.now().toString(36)}`];
  let lastError = '';

  for (const space of candidates) {
    for (const title of titles) {
      try {
        const page = await createConfluencePage({
          spaceId: space.id,
          title,
          bodyHtml:
            `<h1>Incident Postmortem — Payments Webhook Retry Storm</h1>` +
            `<p>Component: <strong>payments</strong> / <strong>webhooks</strong>. Root cause: unthrottled retries overwhelmed DB pool during gateway switchover.</p>` +
            `<p>Mandatory regression checklist: enforce exponential backoff and circuit breaker before any payments cutover.</p>`,
        });
        return { space, page };
      } catch (err) {
        lastError = err.message;
      }
    }
  }

  throw new Error(
    `${notStarted} ShipGate could not create a page in any accessible Confluence space (${lastError}). Check that you can create pages in a space, then click Seed again.`
  );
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
  // Confluence is checked and written to BEFORE any Jira issue exists, so a site without a
  // usable space gets a clear message instead of a half-seeded project
  const { space, page: postmortemPage } = await createSeedPostmortem(cleanProject);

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

  const createdPages = [postmortemPage];
  const warnings = [];
  try {
    const adrPage = await createConfluencePage({
      spaceId: space.id,
      title: `ADR-014: Payment Gateway v3 Architecture (${cleanProject}-${primary.key})`,
      bodyHtml:
        `<h1>ADR-014: Payment Gateway v3 Cutover</h1>` +
        `<p>Covers Jira issue <strong>${primary.key}</strong> and payments webhook migration.</p>` +
        `<h2>Open Risks</h2>` +
        `<p><strong>OPEN QUESTION:</strong> Confirm idempotency key TTL for duplicate Stripe/PayPal webhook retries before 100% cutover.</p>` +
        `<p><strong>SECURITY REVIEW PENDING:</strong> Linked to ${blocker.key}.</p>`,
    });
    createdPages.unshift(adrPage);

    const linked =
      siteUrl &&
      adrPage.webui &&
      (await createJiraRemoteLink(primary.key, {
        url: `${siteUrl}/wiki${adrPage.webui}`,
        title: adrPage.title,
      }));
    if (!linked) {
      warnings.push(
        `ADR-014 was created but could not be remote-linked to ${primary.key}; ShipGate will find it through Confluence search instead.`
      );
    }
  } catch (err) {
    warnings.push(`Jira issues were created, but the ADR-014 page was not: ${err.message}`);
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
    spaceKey: space.key || '',
    warnings,
  };

  await saveSeedRecord(cleanProject, record);
  return record;
}
