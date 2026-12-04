---
name: shipgate-context-mcp
description: Pre-merge and pre-release readiness gate for third-party coding agents (Claude Code, Cursor, Codex, Antigravity) connecting to Atlassian via ShipGate Context MCP (rovo:mcp). Audits Jira blockers, Confluence ADRs/postmortems, ownership, and Teamwork Graph before shipping code.
---

# ShipGate Context MCP Skill (External Coding Agents)

Add this `SKILL.md` to your coding agent (Claude Code, Cursor, Antigravity, or Codex) connected to your site's Atlassian MCP server with **ShipGate** installed.

## Purpose
Prevent external AI coding agents from opening PRs, merging release branches, or marking Jira tickets ready while hidden organizational risks exist in Jira, Confluence, or Atlassian Teamwork Graph.

## MCP Tools Exposed by `shipgate-mcp` (`rovo:mcp`)
1. `evaluate-issue-readiness({ issueKey })` — Runs ShipGate's deterministic 5-gate audit (0–100 score + `SHIP` / `CAUTION` / `BLOCK` verdict) across Jira blockers, Confluence ADR/RFC risk markers (`OPEN QUESTION`, `DECISION NEEDED`, `SECURITY REVIEW PENDING`, `TODO`, `TBD`), Confluence postmortems, ownership/QA sign-off, and the release owner's workload from Atlassian Teamwork Graph (`ownerWorkloadAdjustment`, `baseScore`, `baseVerdict` in the response).
2. `scan-project-release({ projectKey, maxIssues? })` — Scans an entire Jira project release queue and returns readiness scores, verdict counts, and top cross-product blockers.
3. `publish-readiness-brief({ issueKey, spaceKey? })` — Generates and publishes a formatted Confluence Release Readiness Brief page and links an audit comment back to Jira.
4. `record-ship-decision({ issueKey, decision, rationale })` — Governance enforced: external agents may issue a fail-safe `BLOCK`, while `APPROVE` / `WAIVE` are saved as `PROPOSED_APPROVE` / `PROPOSED_WAIVE` in a separate proposal slot (never overwriting a human `BLOCK`) requiring human approver confirmation in Jira (bound to the issue's deterministic `stateFingerprint`).

## Mandatory Pre-Ship Workflow
1. Whenever a branch, PR, or commit references a Jira key (e.g. `KAN-2`), invoke `evaluate-issue-readiness({ issueKey: "KAN-2" })`.
2. If `verdict === "BLOCK"`:
   - **STOP** before merging or marking the release ready.
   - Report the exact blocker keys, Confluence ADR risk markers, and matched postmortems to the engineer.
   - Offer to unblock the prerequisite or ask an authorized owner to record a formal waiver via `record-ship-decision`.
3. If `verdict === "CAUTION"`:
   - Surface the exact warnings and recommendations, and optionally publish a Confluence Readiness Brief via `publish-readiness-brief`.
4. If `verdict === "SHIP"`:
   - Proceed with confidence and cite the verified ShipGate score and timestamp in the PR description.
