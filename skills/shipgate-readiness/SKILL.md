---
name: shipgate-readiness
description: Audits Jira issues and software releases for hidden cross-product context (blockers, Confluence ADRs, past incidents, ownership, and Teamwork Graph) before shipping or merging code.
---

# ShipGate Release Readiness Protocol

Use this skill whenever a developer, tech lead, release manager, or external coding agent (via Atlassian MCP) needs to verify whether a Jira issue or software release is truly safe to ship.

## When to Invoke
- Before approving a pull request, merging a release branch, or moving a Jira issue to Done/Released.
- When triaging hidden dependencies across Jira issues, Confluence ADRs/RFCs, and prior incident postmortems.
- When creating a formal Release Readiness Brief in Confluence or recording a risk waiver.

## Standard Operating Sequence
1. **Single-Issue Gate Audit:** Call `evaluate-issue-readiness` with the exact `issueKey` (e.g., `KAN-1`). Never guess readiness without running the tool.
2. **Release Control Tower Scan:** For project-wide visibility, call `scan-project-release` with `projectKey`.
3. **Present Structured Evidence:** Always report:
   - Exact **Readiness Score (0-100)** and **Verdict** (`SHIP`, `CAUTION`, or `BLOCK`)
   - All **5 Context Gates** (Blockers, Confluence ADRs/Specs, Incident Memory, Ownership & Sign-off, Teamwork Graph & Decision Ledger)
   - Concrete unblocking steps citing real issue keys and Confluence page titles.
4. **Close the Loop:**
   - To document readiness for stakeholders, invoke `publish-readiness-brief`.
   - To log an approval, block, or waiver with rationale, invoke `record-ship-decision` with `decision` (`APPROVE`, `BLOCK`, or `WAIVE`) and a specific `rationale`. Note: over MCP, `APPROVE` and `WAIVE` are recorded as `PROPOSED_*` pending confirmation by an authorized human approver in Jira.
