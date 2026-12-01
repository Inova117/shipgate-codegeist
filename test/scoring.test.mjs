import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeConfluencePage,
  buildConfluenceBriefHtml,
  buildJiraCommentAdf,
  computeStateFingerprint,
  detectUnresolvedMarkers,
  evaluateIssueContext,
  extractAdfText,
  extractIssueKeywords,
  isPositiveSignOffComment,
  isStatusDone,
  stripHtml,
} from '../src/engine/scoring.js';

function makeIssue(overrides = {}) {
  return {
    key: 'PAY-101',
    fields: {
      summary: 'Payment Gateway v3 Production Cutover',
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      priority: { name: 'High' },
      assignee: { displayName: 'Elena Vance', accountId: 'acc-1' },
      labels: ['payments', 'webhooks'],
      components: [{ name: 'checkout' }],
      project: { key: 'PAY' },
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Cut over checkout traffic to v3 gateway. Acceptance Criteria: Canary 5% -> 100% with rollback threshold < 0.5%.',
              },
            ],
          },
        ],
      },
      issuelinks: [],
      subtasks: [],
      comment: {
        comments: [
          {
            body: {
              type: 'doc',
              version: 1,
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'QA passed and verified in staging. LGTM.' }],
                },
              ],
            },
          },
        ],
      },
      ...overrides,
    },
  };
}

describe('ShipGate Pure Parsing & Negation Guards', () => {
  it('extracts nested ADF text cleanly', () => {
    const adf = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Rollout plan:' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Canary 5%.' }] },
      ],
    };
    assert.equal(extractAdfText(adf), 'Rollout plan: Canary 5%.');
    assert.equal(extractAdfText('plain string'), 'plain string');
    assert.equal(extractAdfText(null), '');
  });

  it('strips Confluence XHTML storage markup safely', () => {
    const html = '<h1>ADR-14</h1><p>Status:&nbsp;<strong>OPEN QUESTION</strong> &amp; TBD</p>';
    assert.equal(stripHtml(html), 'ADR-14 Status: OPEN QUESTION & TBD');
  });

  it('rejects negated sign-off comments ("not approved", "pending approval", "not ready to ship")', () => {
    assert.equal(isPositiveSignOffComment('Security not approved yet.'), false);
    assert.equal(isPositiveSignOffComment('This change is pending approval from SRE.'), false);
    assert.equal(isPositiveSignOffComment('Do not ship, not ready to ship until load test passes.'), false);
    assert.equal(isPositiveSignOffComment('QA passed is not verified.'), false);
    assert.equal(isPositiveSignOffComment('ShipGate Readiness Audit — BLOCK (64/100) Verified'), false);
    assert.equal(isPositiveSignOffComment('QA passed and verified in staging. LGTM!'), true);
    assert.equal(isPositiveSignOffComment('Security approved for 5% canary rollout.'), true);
  });

  it('distinguishes strict direct-link markers vs weaker CQL keyword markers', () => {
    const noisyText = 'General notes: TODO update footer. BLOCKED by vendor email.';
    assert.equal(detectUnresolvedMarkers(noisyText, { strictDirectLink: true }).length, 2);
    assert.equal(detectUnresolvedMarkers(noisyText, { strictDirectLink: false }).length, 0);

    const severeText = 'SECURITY REVIEW PENDING and OPEN QUESTION on key TTL.';
    assert.equal(detectUnresolvedMarkers(severeText, { strictDirectLink: false }).length, 2);
  });

  it('recognizes done vs non-done statuses across categories and names', () => {
    assert.equal(isStatusDone({ name: 'In Review', statusCategory: { key: 'done' } }), true);
    assert.equal(isStatusDone({ name: 'Resolved', statusCategory: { key: 'indeterminate' } }), true);
    assert.equal(isStatusDone({ name: 'In Progress', statusCategory: { key: 'indeterminate' } }), false);
  });

  it('extracts issue keywords while filtering shipgate-* labels and stopwords', () => {
    const issue = makeIssue({ labels: ['payments', 'shipgate-blocked', 'v3'] });
    const kws = extractIssueKeywords(issue);
    assert.ok(kws.includes('PAY-101'));
    assert.ok(kws.includes('payments'));
    assert.ok(kws.includes('checkout'));
    assert.ok(!kws.includes('shipgate-blocked'));
  });

  it('produces deterministic state fingerprints sensitive to blocker/ADR changes', () => {
    const f1 = computeStateFingerprint({ openBlockerKeys: ['KAN-1'], adrRiskTokens: ['10:OPEN QUESTION'] });
    const f2 = computeStateFingerprint({ openBlockerKeys: ['KAN-1'], adrRiskTokens: ['10:OPEN QUESTION'] });
    const f3 = computeStateFingerprint({ openBlockerKeys: ['KAN-1', 'KAN-9'], adrRiskTokens: ['10:OPEN QUESTION'] });
    assert.equal(f1, f2);
    assert.notEqual(f1, f3);
    assert.ok(f1.startsWith('sg-'));
  });
});

describe('ShipGate Confluence Analyzer & Provenance', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');

  it('upgrades provenance to Issue Key Mention when CQL doc cites the issue key', () => {
    const analyzed = analyzeConfluencePage(
      {
        id: '10',
        title: 'ADR-014: Payment Gateway v3 Architecture (PAY-101)',
        bodyHtml: '<p>OPEN QUESTION: idempotency key TTL? TODO: check timeout.</p>',
        updatedAt: '2026-11-25T00:00:00Z',
        matchSource: 'Confluence CQL',
      },
      now,
      'PAY-101'
    );
    assert.equal(analyzed.kind, 'adr');
    assert.equal(analyzed.matchSource, 'Issue Key Mention');
    assert.equal(analyzed.isDirectMatch, true);
    assert.equal(analyzed.unresolvedCount, 2);
  });

  it('avoids false-positive TODO flags on indirect CQL component docs', () => {
    const analyzed = analyzeConfluencePage(
      {
        id: '12',
        title: 'Payments Team Runbook',
        bodyHtml: '<p>TODO: update Slack channel link.</p>',
        updatedAt: '2026-11-25T00:00:00Z',
        matchSource: 'Confluence CQL',
      },
      now,
      'PAY-101'
    );
    assert.equal(analyzed.matchSource, 'Confluence CQL');
    assert.equal(analyzed.isDirectMatch, false);
    assert.equal(analyzed.unresolvedCount, 0);
  });

  it('classifies Postmortem and detects stale docs (>90 days)', () => {
    const analyzed = analyzeConfluencePage(
      {
        id: '11',
        title: 'Postmortem: Payments Webhook Outage',
        bodyHtml: '<p>Root cause: retry storm.</p>',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      now
    );
    assert.equal(analyzed.kind, 'postmortem');
    assert.equal(analyzed.isStale, true);
    assert.ok(analyzed.ageDays > 150);
  });
});

describe('ShipGate 5-Gate Readiness & Governance Engine', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');

  it('scores an ADR with SECURITY REVIEW PENDING strictly worse than having no spec yet', () => {
    const noSpecReport = evaluateIssueContext({
      issue: makeIssue(),
      confluencePages: [],
      teamworkGraph: { connected: true, nodeCount: 3, issueEdgeCount: 1 },
      nowMs: now,
    });
    const riskyAdrReport = evaluateIssueContext({
      issue: makeIssue(),
      confluencePages: [
        {
          id: '100',
          title: 'ADR-014: Payment Gateway v3 (PAY-101)',
          bodyHtml: '<p>SECURITY REVIEW PENDING</p>',
          updatedAt: '2026-11-29T00:00:00Z',
          matchSource: 'Jira Remote Link',
        },
      ],
      teamworkGraph: { connected: true, nodeCount: 3, issueEdgeCount: 1 },
      nowMs: now,
    });

    assert.equal(noSpecReport.gates[1].score, 15);
    assert.equal(riskyAdrReport.gates[1].score, 5);
    assert.ok(riskyAdrReport.gates[1].score < noSpecReport.gates[1].score);
    assert.equal(riskyAdrReport.gates[1].status, 'FAIL');
  });

  it('returns SHIP (>=95) when all 5 gates pass cleanly with live Teamwork Graph', () => {
    const report = evaluateIssueContext({
      issue: makeIssue(),
      confluencePages: [
        {
          id: '100',
          title: 'ADR-014: Payment Gateway v3 Spec (PAY-101)',
          bodyHtml: '<p>Approved architecture for PAY-101 with zero open issues.</p>',
          updatedAt: '2026-11-28T00:00:00Z',
          matchSource: 'Jira Remote Link',
        },
      ],
      relatedBugs: [],
      teamworkGraph: { connected: true, nodeCount: 4, issueEdgeCount: 2, source: 'requestTeamworkGraph' },
      siteUrl: 'https://117mgd.atlassian.net',
      nowMs: now,
    });

    assert.equal(report.verdict, 'SHIP');
    assert.ok(report.score >= 95);
    assert.equal(report.recommendedLabel, 'shipgate-ready');
    assert.equal(report.issueUrl, 'https://117mgd.atlassian.net/browse/PAY-101');
  });

  it('prevents MCP PROPOSED_WAIVE from bypassing a BLOCK until human confirms', () => {
    const issue = makeIssue({
      issuelinks: [
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: {
            key: 'SEC-9',
            fields: { summary: 'HMAC audit', status: { name: 'Open', statusCategory: { key: 'new' } } },
          },
        },
      ],
    });

    const fp = computeStateFingerprint({ openBlockerKeys: ['SEC-9'] });
    const report = evaluateIssueContext({
      issue,
      teamworkGraph: { connected: true, nodeCount: 2, issueEdgeCount: 1 },
      latestDecision: {
        decision: 'PROPOSED_WAIVE',
        actor: 'External Coding Agent',
        source: 'mcp',
        rationale: 'Agent wants to merge anyway',
        stateFingerprint: fp,
      },
      nowMs: now,
    });

    assert.equal(report.verdict, 'BLOCK');
    assert.ok(report.pendingProposal);
    assert.equal(report.pendingProposal.decision, 'PROPOSED_WAIVE');
  });

  it('automatically invalidates a confirmed WAIVE when a new blocker changes stateFingerprint', () => {
    const issue = makeIssue({
      issuelinks: [
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: {
            key: 'SEC-9',
            fields: { summary: 'HMAC audit', status: { name: 'Open', statusCategory: { key: 'new' } } },
          },
        },
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: {
            key: 'SEC-10',
            fields: { summary: 'NEW SQLi finding', status: { name: 'Open', statusCategory: { key: 'new' } } },
          },
        },
      ],
    });

    // Old waiver only covered SEC-9!
    const staleFp = computeStateFingerprint({ openBlockerKeys: ['SEC-9'] });
    const report = evaluateIssueContext({
      issue,
      teamworkGraph: { connected: true, nodeCount: 2, issueEdgeCount: 2 },
      latestDecision: {
        decision: 'WAIVE',
        actor: 'Martin Garcia',
        source: 'ui',
        rationale: 'Waived SEC-9 for canary',
        stateFingerprint: staleFp,
        recordedAt: '2026-12-01T10:00:00Z',
      },
      nowMs: now,
    });

    assert.equal(report.decisionStale, true);
    assert.equal(report.verdict, 'BLOCK');
  });

  it('honors a confirmed WAIVE when stateFingerprint matches current risks', () => {
    const issue = makeIssue({
      issuelinks: [
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: {
            key: 'SEC-9',
            fields: { summary: 'HMAC audit', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
          },
        },
      ],
    });

    const exactFp = computeStateFingerprint({ openBlockerKeys: ['SEC-9'] });
    const report = evaluateIssueContext({
      issue,
      teamworkGraph: { connected: true, nodeCount: 1, issueEdgeCount: 1 },
      latestDecision: {
        decision: 'WAIVE',
        actor: 'Martin Garcia',
        source: 'ui',
        rationale: 'Limited 5% internal canary only; external traffic gated by feature flag.',
        stateFingerprint: exactFp,
      },
      nowMs: now,
    });

    assert.equal(report.decisionStale, false);
    assert.equal(report.verdict, 'CAUTION');
    assert.equal(report.recommendedLabel, 'shipgate-caution');
  });

  it('tracks verdict transition drift from previousSnapshot (CAUTION -> BLOCK)', () => {
    const issue = makeIssue({
      issuelinks: [
        {
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: {
            key: 'SEC-9',
            fields: { summary: 'Blocker added', status: { name: 'Open', statusCategory: { key: 'new' } } },
          },
        },
      ],
    });

    const report = evaluateIssueContext({
      issue,
      previousSnapshot: { verdict: 'CAUTION', score: 80, evaluatedAt: '2026-12-01T11:00:00Z' },
      siteUrl: 'https://117mgd.atlassian.net',
      nowMs: now,
    });

    assert.equal(report.verdict, 'BLOCK');
    assert.ok(report.lastTransition);
    assert.equal(report.lastTransition.from, 'CAUTION');
    assert.equal(report.lastTransition.to, 'BLOCK');
    assert.ok(report.evidenceLinks.some((e) => e.url === 'https://117mgd.atlassian.net/browse/SEC-9'));
  });

  it('forces BLOCK when a formal BLOCK decision is recorded even on an otherwise clean issue', () => {
    const report = evaluateIssueContext({
      issue: makeIssue(),
      confluencePages: [
        {
          id: '100',
          title: 'ADR-014: Spec (PAY-101)',
          bodyHtml: '<p>Clean spec.</p>',
          updatedAt: '2026-11-30T00:00:00Z',
        },
      ],
      teamworkGraph: { connected: true, nodeCount: 3, issueEdgeCount: 1 },
      latestDecision: {
        decision: 'BLOCK',
        actor: 'Release Manager',
        rationale: 'Freeze window for holiday traffic peak.',
      },
      nowMs: now,
    });

    assert.equal(report.verdict, 'BLOCK');
    assert.equal(report.gates[4].score, 0);
  });

  it('ignores ShipGate own Readiness Briefs and negated comments (zero self-feedback)', () => {
    const issue = makeIssue({
      comment: {
        comments: [
          {
            body: {
              type: 'doc',
              version: 1,
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ShipGate Readiness Audit — BLOCK (64/100) Verified' }] }],
            },
          },
          {
            body: {
              type: 'doc',
              version: 1,
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Security review not approved yet.' }] }],
            },
          },
        ],
      },
    });

    const report = evaluateIssueContext({
      issue,
      confluencePages: [
        {
          id: '999',
          title: 'ShipGate Readiness Brief — PAY-101',
          bodyHtml: '<p>OPEN QUESTION / SECURITY REVIEW PENDING</p>',
          updatedAt: '2026-12-01T00:00:00Z',
        },
      ],
      nowMs: now,
    });

    assert.equal(report.contextSummary.confluenceSpecsCount, 0);
    assert.equal(report.contextSummary.adrOpenRisksCount, 0);
    assert.equal(report.gates[3].details.hasSignOffComment, false);
  });

  it('penalizes unassigned issues with open highest-priority related bugs into BLOCK', () => {
    const report = evaluateIssueContext({
      issue: makeIssue({ assignee: null, description: 'short', comment: { comments: [] } }),
      relatedBugs: [
        {
          key: 'PAY-99',
          fields: {
            summary: 'Duplicate charge on webhook timeout',
            priority: { name: 'Highest' },
            status: { name: 'Open', statusCategory: { key: 'new' } },
          },
        },
      ],
      nowMs: now,
    });

    assert.equal(report.gates[2].status, 'FAIL');
    assert.equal(report.gates[3].status, 'FAIL');
    assert.ok(report.score < 60);
    assert.equal(report.verdict, 'BLOCK');
  });

  it('preserves human BLOCK even when an external MCP agent subsequently sends PROPOSED_APPROVE (anti-bypass P0)', () => {
    const cleanIssue = makeIssue();
    const fp = computeStateFingerprint({});
    const report = evaluateIssueContext({
      issue: cleanIssue,
      confluencePages: [
        {
          id: '100',
          title: 'ADR-014: Clean Spec (PAY-101)',
          bodyHtml: '<p>Approved architecture.</p>',
          updatedAt: '2026-11-30T00:00:00Z',
          matchSource: 'Jira Remote Link',
        },
      ],
      teamworkGraph: { connected: true, nodeCount: 3 },
      latestDecision: {
        decision: 'BLOCK',
        actor: 'Release Manager',
        source: 'ui',
        rationale: 'Holiday code freeze active.',
        stateFingerprint: fp,
      },
      pendingProposal: {
        decision: 'PROPOSED_APPROVE',
        actor: 'External Coding Agent',
        source: 'mcp',
        rationale: 'Tests are green, approve merge.',
        stateFingerprint: fp,
      },
      nowMs: now,
    });

    assert.equal(report.verdict, 'BLOCK');
    assert.equal(report.gates[4].score, 0);
    assert.equal(report.gates[4].status, 'FAIL');
    assert.ok(report.pendingProposal);
    assert.equal(report.pendingProposal.decision, 'PROPOSED_APPROVE');
  });

  it('guarantees exact score parity between interactive Issue Panel (TWG live) and background Trigger (TWG unavailable)', () => {
    const issue = makeIssue();
    const pages = [
      {
        id: '100',
        title: 'ADR-014: Clean Spec (PAY-101)',
        bodyHtml: '<p>Approved architecture.</p>',
        updatedAt: '2026-11-30T00:00:00Z',
        matchSource: 'Jira Remote Link',
      },
    ];
    const panelReport = evaluateIssueContext({
      issue,
      confluencePages: pages,
      teamworkGraph: { connected: true, nodeCount: 4, source: 'requestTeamworkGraph' },
      nowMs: now,
    });
    const triggerReport = evaluateIssueContext({
      issue,
      confluencePages: pages,
      teamworkGraph: { connected: false, nodeCount: 0, source: 'trigger-no-user-context' },
      nowMs: now,
    });

    assert.equal(panelReport.score, triggerReport.score);
    assert.equal(panelReport.verdict, triggerReport.verdict);
  });

  it('prevents indirect CQL wiki docs mentioning "unresolved" or many stale docs from causing false ADR failures', () => {
    const cleanIssue = makeIssue();
    const indirectUnresolvedDoc = {
      id: '201',
      title: 'General Payments Onboarding Notes',
      bodyHtml: '<p>Legacy FAQ: some customer tickets remain unresolved in Zendesk.</p>',
      updatedAt: '2026-11-20T00:00:00Z',
      matchSource: 'Confluence CQL',
    };
    const reportUnresolved = evaluateIssueContext({
      issue: cleanIssue,
      confluencePages: [indirectUnresolvedDoc],
      nowMs: now,
    });
    assert.equal(reportUnresolved.gates[1].score, 25);
    assert.equal(reportUnresolved.gates[1].status, 'PASS');
    assert.equal(reportUnresolved.verdict, 'SHIP');

    // 6 stale ADR pages should cap stale penalty at -8 (25 - 8 = 17, never collapsing to 1/25)
    const sixStaleAdrs = Array.from({ length: 6 }, (_, i) => ({
      id: String(300 + i),
      title: `ADR-00${i + 1}: Historical Payments Architecture`,
      bodyHtml: '<p>Completed architecture spec.</p>',
      updatedAt: '2025-01-01T00:00:00Z',
      matchSource: 'Confluence CQL',
    }));
    const reportStale = evaluateIssueContext({
      issue: cleanIssue,
      confluencePages: sixStaleAdrs,
      nowMs: now,
    });
    assert.equal(reportStale.gates[1].score, 17);
    assert.equal(reportStale.verdict, 'SHIP');
  });
});

describe('ShipGate Formatters (Confluence Brief & Jira ADF)', () => {
  it('escapes HTML cleanly and includes stateFingerprint in Confluence Brief', () => {
    const report = evaluateIssueContext({
      issue: makeIssue({ summary: 'Fix <script> & webhook "retry"' }),
      nowMs: Date.parse('2026-12-01T12:00:00Z'),
    });
    const html = buildConfluenceBriefHtml(report);
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes(report.stateFingerprint));
  });

  it('builds valid Jira ADF document with fingerprint and extra note', () => {
    const report = evaluateIssueContext({
      issue: makeIssue(),
      nowMs: Date.parse('2026-12-01T12:00:00Z'),
    });
    const adf = buildJiraCommentAdf(report, 'Brief updated (v2).');
    assert.equal(adf.type, 'doc');
    assert.equal(adf.version, 1);
    assert.ok(adf.content[0].content[0].text.includes(report.stateFingerprint));
    assert.equal(adf.content[adf.content.length - 1].content[0].text, 'Brief updated (v2).');
  });
});
