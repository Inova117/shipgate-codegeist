# ShipGate — Context-Aware Release & Decision Readiness Engine

**Codegeist 2026 Submission · Category: Apps for Software Teams**  
**Bonus Targets:** Best Agents (`rovo:agent` + reusable `rovo:skill` & `action`) · Best App with Atlassian MCP (`rovo:mcp` + open-source `SKILL.md`) · Best Teamwork Graph Integration (`requestTeamworkGraph`)  
**Architecture:** **Runs on Atlassian** (Forge `nodejs24.x`, no external egress, `@forge/react` UI Kit, `@forge/kvs` append-only decision ledger)  
**Demo Video (4:39):** [Watch ShipGate Live Demo on YouTube](https://youtu.be/UwwCxvndpac)

---

## Why ShipGate?

> *"AI can think. But knowing what to do — really knowing — takes context."*

Software teams — and increasingly **external AI coding agents (Claude Code, Cursor, Codex, Antigravity)** — ship code without seeing critical organizational context buried across silos:
- An open **security or cross-team Jira blocker** (`is blocked by` / unfinished subtasks)
- A **Confluence ADR / RFC** linked to the ticket containing unresolved `SECURITY REVIEW PENDING`, `OPEN QUESTION`, or `DECISION NEEDED` markers
- A **Confluence SEV-1 Postmortem** or open high-priority regression bug on the same component
- Negated or missing QA/review sign-offs (`"not approved yet"` vs genuine `"LGTM / QA passed"`)
- Stale risk waivers that were approved *before* a new blocker appeared

**ShipGate** turns connected Jira, Confluence, and Teamwork Graph context into a **deterministic 0–100 Readiness Score**, **SHIP / CAUTION / BLOCK verdict**, **deterministic State Fingerprint**, and **human-in-the-loop Governance Gate** accessible inside Jira, Confluence, Rovo Chat, and external coding agents via Atlassian MCP (`rovo:mcp`).

---

## Architecture & Forge Modules

| Forge Module | Key | Purpose |
|---|---|---|
| `jira:issuePanel` | `shipgate-issue-panel` | Live 5-gate readiness audit panel inside every Jira issue with clickable evidence & provenance links, verdict drift alerts, canonical Confluence Brief updater, and permission-checked Decision/Waiver modal |
| `jira:projectPage` | `shipgate-project-dashboard` | **ShipGate Control Tower** — scans active (`statusCategory != Done`) Jira issues using the exact same shared 5-gate engine, verdict distribution chart, Append-Only Decision Ledger, Teamwork Graph owner workload, and a one-click sample scenario seeder |
| `rovo:agent` | `shipgate-guardian` | **ShipGate Guardian** — conversational Rovo Agent backed by 4 live Forge Actions and reusable Skill |
| `rovo:skill` | `shipgate-readiness-skill` | Reusable Rovo Skill ([skills/shipgate-readiness/SKILL.md](skills/shipgate-readiness/SKILL.md)) callable by any Rovo Agent |
| `rovo:mcp` | `shipgate-mcp` | **ShipGate Context MCP** — exposes all 4 governance-enforced tools over Atlassian's native MCP server, paired with open-source [SKILL.md](SKILL.md) for external coding agents |
| `action` (×4) | `evaluate-issue-readiness`, `scan-project-release`, `publish-readiness-brief`, `record-ship-decision` | Shared tools across Rovo Agent, Rovo Skill, and Atlassian MCP |
| `trigger` | `shipgate-issue-updated` | Real-time `avi:jira:updated:issue` listener that detects verdict drift (`CAUTION → BLOCK`), persists transitions in KVS, and loop-safely syncs `shipgate-*` labels |

### Teamwork Graph in Gate 5
`requestTeamworkGraph` (curated query `atlassianUserAssignedJiraWorkItems`, first 25 items) returns the issue assignee's work items with key, summary, and status.

| Situation | Gate 5 effect |
|---|---|
| 5 or more other open items, or 3 or more in progress | `WARN`, −4 points, items listed as evidence, rebalancing recommendation |
| Below those limits | No change; counts shown |
| Background trigger, unassigned issue, or status not returned | No change; the gate states that workload was not scored |

The audited issue and done items are never counted. The trigger cannot query Teamwork Graph, so each report also keeps a base score and verdict without the workload signal; drift detection and automatic label sync compare those. Issue keys from the graph appear in the live panel and tool responses, while Jira comments and Confluence briefs only receive counts.

### Governance Guarantees
1. **Human-in-the-Loop MCP Governance:** External AI agents invoking `record-ship-decision` over MCP can issue a fail-safe `BLOCK`, but `APPROVE` / `WAIVE` requests are recorded as **`PROPOSED_APPROVE` / `PROPOSED_WAIVE`** and **cannot bypass a `BLOCK`** until confirmed by a human approver in the Jira panel.
2. **Permission Verification:** Human `APPROVE` / `WAIVE` confirmations verify Jira project administrator permissions via `/rest/api/3/mypermissions` (`ADMINISTER_PROJECTS`).
3. **State-Fingerprint Auto-Invalidation:** Every confirmed approval/waiver is bound to a deterministic fingerprint (`sg-xxxxxxxx`) of open blockers, ADR risk markers, and high-priority bugs. If a new blocker or ADR risk appears later, the prior waiver automatically expires (`STALE`) and downgrades the verdict to `CAUTION` (or `BLOCK` when a hard blocker is active).
4. **No Self-Feedback:** ShipGate maintains **one canonical versioned Confluence Readiness Brief per issue**, excludes briefs inside CQL itself (`title !~ "ShipGate Readiness Brief"`), and ignores its own audit comments and negated sign-off phrasing (`"not approved yet"`).

---

## Judge Quick-Start (Install on BOTH Jira & Confluence)

> **Prerequisites:** an Atlassian Cloud site with **Jira, Confluence, and Rovo** enabled and a Confluence space where you can create pages; **organization admin** rights to install (required for Teamwork Graph scopes); and **Jira Project Admin** permission to test human `APPROVE` / `WAIVE`.
> Install ShipGate on **both Jira and Confluence** so ADR/postmortem scanning and Confluence Brief publishing work.

### Option A — Via Shareable Forge Installation Link (Production, Jira + Confluence)
1. Open the official **[ShipGate Production Installation Link](https://developer.atlassian.com/console/install/c9ad6f37-150b-433a-8c9b-a30d0b78191c?signature=AYABeAcHkqe8nPJJlWBn3BP5toUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB9tY49y8qakxHx0t8vxjAhQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDO2VNQEAo2fq6CDJaQIBEIA7XaUqX6%2Bgkcc3QkhDNHewPWE32gt7U2HImzL0r07cFcF%2FB0q1kIz2vwtNXWATJRp4uxgOGssbeD3yyl0AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHu8MWS%2B4hmvNhungUwKq7NAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM3YWlyqxSOqfHfoKAAgEQgDvfs%2FN4IuzC8EeEW9%2BlrYZY0Cch8vWjNWaoDa3s2LLBkD9%2FSgzxCsbAk14C9tIsj2ApsbvMPjN%2BV5EO9gAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEASlOj0CfQxxYVFFyw%2BwGQ74AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx1GNhH0oFGUcjHeI8CARCAO1zUyi83i7mh0%2BxKKCeYfz1ZppxNPV4jUuxYXQu2d2o3EvMigGkmKuIjd5x2a%2F11B7fH2QJ1VsB%2B4Xh4AgAAAAAMAAAQAAAAAAAAAAAAAAAAAHlBsvb2%2BHkUQMPOXe%2FWYBP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKXlqadKKB1z9FUDf2JInTD3c%2Fi1TWY2keAEsbDiOoDCjLvsqC%2B%2Bxzf2bLRcw5xJtiJQUX9ATForucFndIUj8L2Kmw%3D&product=jira&product=confluence)**.
2. Select your Atlassian Cloud test site and click **Install** (installs onto both **Jira** and **Confluence** automatically).
3. Repository & open-source MCP Skill: [github.com/Inova117/shipgate-codegeist](https://github.com/Inova117/shipgate-codegeist) · Privacy Policy: [PRIVACY.md](https://github.com/Inova117/shipgate-codegeist/blob/main/PRIVACY.md) · External Agent Skill: [SKILL.md](https://github.com/Inova117/shipgate-codegeist/blob/main/SKILL.md).

### Option B — Via Forge CLI (From Source)
```bash
npm install
npm test          # 36 unit & governance tests
forge lint        # 0 errors, 0 warnings
forge deploy --non-interactive -e production
forge install --non-interactive --site <your-site>.atlassian.net --product jira -e production
forge install --non-interactive --site <your-site>.atlassian.net --product confluence -e production
```

### End-to-End Test
1. Open any Jira Software project → click **ShipGate Control Tower** (in the project navigation bar / `More` menu).
2. Click **"Seed Sample Release Scenario"** (runs once per project). ShipGate creates:
   - `Payment Gateway v3 Production Cutover` (blocked by security task + remote-linked to `ADR-014` with `OPEN QUESTION` & `SECURITY REVIEW PENDING` + matched to `SEV-1 Postmortem`) → **`BLOCK`**
   - `PCI-DSS Webhook HMAC Signature Verification Audit` → **`CAUTION`**
   - `Structured Latency Telemetry for Checkout API` (with positive QA sign-off) → **`SHIP`**
3. **Wait ~30 seconds for Confluence search indexing, then click Rescan** ("Rescan Active Issues").
4. Click the BLOCKED issue (e.g., `KAN-2`) in the Control Tower table → open **View app actions → ShipGate Readiness**:
   - Inspect all 5 gates, clickable blocker & Confluence ADR links with provenance badges (`Jira Remote Link`, `Issue Key Mention`, `Confluence CQL`), and the **Teamwork Graph** owner workload in Gate 5.
   - Open **Actions → Publish / Update Confluence Brief** to create (and on a second click, version-update) the canonical Confluence Readiness Brief.
   - Click **Record Decision** → record a `WAIVE` with rationale → see the state fingerprint binding and Append-Only Decision Ledger entry in the Control Tower.
5. Open **Rovo Chat** → select **ShipGate Guardian** → ask *"Audit release readiness for <the BLOCKED issue key>"* or connect an MCP client (Claude Code / Cursor) with [SKILL.md](SKILL.md).
