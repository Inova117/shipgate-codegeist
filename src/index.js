/**
 * ShipGate Forge Entrypoint (v3 — Bar Raiser Hardened)
 *
 * Exports:
 * - uiHandler: Forge Resolver for UI Kit Issue Panel & Project Control Tower
 * - actionEvaluateIssue / actionScanProject / actionPublishBrief / actionRecordDecision:
 *   Shared backend handlers for Rovo Agent, Rovo Skill, and Atlassian MCP (rovo:mcp)
 * - onIssueUpdated: Real-time Jira issue-update trigger with drift tracking & loop guard
 */
import Resolver from '@forge/resolver';
import {
  evaluateIssueEndToEnd,
  handleIssueUpdatedTrigger,
  publishReadinessBriefEndToEnd,
  recordShipDecisionEndToEnd,
  scanProjectReleaseEndToEnd,
  seedDemoWorkspaceEndToEnd,
  syncIssueToJiraEndToEnd,
} from './services/evaluator.js';
import { listRecentDecisions } from './services/storage.js';

const resolver = new Resolver();

resolver.define('evaluateIssue', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context?.extension?.issue?.key;
  return evaluateIssueEndToEnd(issueKey, { siteUrl: context?.siteUrl || '' });
});

resolver.define('scanProject', async ({ payload, context }) => {
  const projectKey = payload?.projectKey || context?.extension?.project?.key;
  return scanProjectReleaseEndToEnd(projectKey, {
    maxIssues: payload?.maxIssues || 15,
    siteUrl: context?.siteUrl || '',
  });
});

resolver.define('publishBrief', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context?.extension?.issue?.key;
  return publishReadinessBriefEndToEnd(issueKey, payload?.spaceKey || '');
});

resolver.define('syncToJira', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context?.extension?.issue?.key;
  return syncIssueToJiraEndToEnd(issueKey);
});

resolver.define('recordDecision', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context?.extension?.issue?.key;
  return recordShipDecisionEndToEnd({
    issueKey,
    decision: payload?.decision,
    rationale: payload?.rationale,
    source: 'ui',
  });
});

resolver.define('listDecisions', async ({ payload, context }) => {
  const projectKey = payload?.projectKey || context?.extension?.project?.key || null;
  return listRecentDecisions(projectKey, 50);
});

resolver.define('seedDemoWorkspace', async ({ payload, context }) => {
  const projectKey = payload?.projectKey || context?.extension?.project?.key;
  return seedDemoWorkspaceEndToEnd(projectKey);
});

export const uiHandler = resolver.getDefinitions();

/**
 * Rovo + Atlassian MCP Action 1: evaluate-issue-readiness
 */
export async function actionEvaluateIssue(payload) {
  const issueKey = payload?.issueKey || payload?.context?.jira?.issueKey;
  try {
    return await evaluateIssueEndToEnd(issueKey);
  } catch (err) {
    return { error: err.message, issueKey: issueKey || null };
  }
}

/**
 * Rovo + Atlassian MCP Action 2: scan-project-release
 */
export async function actionScanProject(payload) {
  const projectKey = payload?.projectKey || payload?.context?.jira?.projectKey;
  try {
    return await scanProjectReleaseEndToEnd(projectKey, {
      maxIssues: payload?.maxIssues || 15,
    });
  } catch (err) {
    return { error: err.message, projectKey: projectKey || null };
  }
}

/**
 * Rovo + Atlassian MCP Action 3: publish-readiness-brief
 */
export async function actionPublishBrief(payload) {
  const issueKey = payload?.issueKey || payload?.context?.jira?.issueKey;
  try {
    return await publishReadinessBriefEndToEnd(issueKey, payload?.spaceKey || '');
  } catch (err) {
    return { error: err.message, issueKey: issueKey || null };
  }
}

/**
 * Rovo + Atlassian MCP Action 4: record-ship-decision
 * Enforces human-in-the-loop governance: APPROVE/WAIVE over MCP are saved as proposals
 * requiring confirmation by an authorized human approver in the Jira ShipGate panel.
 */
export async function actionRecordDecision(payload) {
  const issueKey = payload?.issueKey || payload?.context?.jira?.issueKey;
  try {
    return await recordShipDecisionEndToEnd({
      issueKey,
      decision: payload?.decision,
      rationale: payload?.rationale,
      source: 'mcp',
    });
  } catch (err) {
    return { error: err.message, issueKey: issueKey || null };
  }
}

/**
 * Jira Event Trigger: Re-evaluates readiness, records verdict transitions,
 * and auto-syncs the shipgate-* label on verdict change (with loop guard).
 */
export async function onIssueUpdated(event) {
  const issueKey = event?.issue?.key;
  if (!issueKey) return;
  try {
    const res = await handleIssueUpdatedTrigger(issueKey);
    console.log(
      `[ShipGate Trigger] ${res.issueKey}: ${res.previousVerdict || 'INIT'} -> ${res.verdict} (${res.score}/100, labelSynced=${res.labelSynced})`
    );
  } catch (err) {
    console.warn(`[ShipGate Trigger] Failed for ${issueKey}: ${err.message}`);
  }
}
