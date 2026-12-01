# ShipGate — Context-Aware Release & Decision Readiness Engine

**Codegeist 2026 Submission · Category: Apps for Software Teams**  
**Bonus Targets:** Best Agents (`rovo:agent` + reusable `rovo:skill` & `action`) · Best App with Atlassian MCP (`rovo:mcp` + open-source `SKILL.md`) · Best Teamwork Graph Integration (`requestTeamworkGraph`)  
**Architecture:** 100% **Runs on Atlassian** (Forge `nodejs24.x`, zero external egress, `@forge/react` native UI Kit, `@forge/kvs` immutable audit storage)

---

## Why ShipGate?

> *"AI can think. But knowing what to do — really knowing — takes context."*

Software teams — and increasingly **external AI coding agents (Claude Code, Cursor, Codex, Antigravity)** — ship code without seeing critical organizational context buried across silos:
- An open **security or cross-team Jira blocker** (`is blocked by` / unfinished subtasks)
- A **Confluence ADR / RFC** linked to the ticket containing unresolved `SECURITY REVIEW PENDING`, `OPEN QUESTION`, or `DECISION NEEDED` markers
- A **Confluence SEV-1 Postmortem** or open high-priority regression bug on the same component
- Negated or missing QA/review sign-offs (`"not approved yet"` vs genuine `"LGTM / QA passed"`)
- Stale risk waivers that were approved *before* a new blocker appeared

**ShipGate** turns connected Jira, Confluence, and Teamwork Graph context into a **deterministic 0–100 Readiness Score**, **SHIP / CAUTION / BLOCK verdict**, **cryptographic State Fingerprint**, and **human-in-the-loop Governance Gate** accessible inside Jira, Confluence, Rovo Chat, and external coding agents via Atlassian MCP (`rovo:mcp`).

---

## Architecture & Forge Modules

| Forge Module | Key | Purpose |
|---|---|---|
| `jira:issuePanel` | `shipgate-issue-panel` | Live 5-gate readiness audit panel inside every Jira issue with clickable evidence & provenance links, verdict drift alerts, canonical Confluence Brief updater, and permission-checked Decision/Waiver modal |
| `jira:projectPage` | `shipgate-project-dashboard` | **ShipGate Control Tower** — scans active (`statusCategory != Done`) Jira issues using the exact same shared 5-gate engine, BarChart distribution, Immutable Decision Ledger, Teamwork Graph/MCP telemetry, and **Idempotent One-Click Judge Seeder** |
| `rovo:agent` | `shipgate-guardian` | **ShipGate Guardian** — conversational Rovo Agent backed by 4 live Forge Actions and reusable Skill |
| `rovo:skill` | `shipgate-readiness` | Reusable Rovo Skill ([skills/shipgate-readiness/SKILL.md](skills/shipgate-readiness/SKILL.md)) callable by any Rovo Agent |
| `rovo:mcp` | `shipgate-mcp` | **ShipGate Context MCP** — exposes all 4 governance-enforced tools over Atlassian's native MCP server, paired with open-source [SKILL.md](SKILL.md) for external coding agents |
| `action` (×4) | `evaluate-issue-readiness`, `scan-project-release`, `publish-readiness-brief`, `record-ship-decision` | Shared tools across Rovo Agent, Rovo Skill, and Atlassian MCP |
| `trigger` | `shipgate-issue-updated` | Real-time `avi:jira:updated:issue` listener that detects verdict drift (`CAUTION → BLOCK`), persists transitions in KVS, and loop-safely syncs `shipgate-*` labels |

### Governance & Anti-Bypass Guarantees
1. **Human-in-the-Loop MCP Governance:** External AI agents invoking `record-ship-decision` over MCP can issue a fail-safe `BLOCK`, but `APPROVE` / `WAIVE` requests are recorded as **`PROPOSED_APPROVE` / `PROPOSED_WAIVE`** and **cannot bypass a `BLOCK`** until confirmed by a human approver in the Jira panel.
2. **Permission Verification:** Human `APPROVE` / `WAIVE` confirmations verify Jira project approver permissions via `/rest/api/3/mypermissions` (`ADMINISTER_PROJECTS` or `RESOLVE_ISSUES`).
3. **State-Fingerprint Auto-Invalidation:** Every confirmed approval/waiver is bound to a deterministic fingerprint (`sg-xxxxxxxx`) of open blockers, ADR risk markers, and high-priority bugs. If a new blocker or ADR risk appears later, the prior waiver automatically expires (`STALE`) and re-blocks shipping.
4. **Zero Brief-Washing & Zero Self-Feedback:** ShipGate maintains **one canonical versioned Confluence Readiness Brief per issue**, excludes briefs inside CQL itself (`title !~ "ShipGate Readiness Brief"`), and ignores its own audit comments and negated sign-off phrasing (`"not approved yet"`).

---

## Judge Quick-Start (Install on BOTH Jira & Confluence)

> **Important:** ShipGate integrates across **Jira AND Confluence**. When installing via the Forge installation link or CLI, install onto **both Jira and Confluence** on your test site so ADR/Postmortem scanning and Confluence Brief publishing work end-to-end.

### Option A — Via Shareable Forge Installation Link (Production)
1. Open the ShipGate Installation Link provided in the Devpost submission.
2. Select your test Atlassian site and install onto **Jira** and **Confluence**.

### Option B — Via Forge CLI (From Source)
```bash
npm install
npm test          # 21/21 automated unit & governance tests
forge lint        # 0 errors
forge deploy --non-interactive -e production
forge install --non-interactive --site <your-site>.atlassian.net --product jira -e production
forge install --non-interactive --site <your-site>.atlassian.net --product confluence -e production
```

### Live End-to-End Test in 60 Seconds
1. Open any Jira Software project → click **ShipGate Control Tower** (in the project navigation bar / `More` menu).
2. Click **"Seed Sample Release Scenario"** (idempotent one-click seeder). ShipGate creates:
   - `Payment Gateway v3 Production Cutover` (blocked by security task + remote-linked to `ADR-014` with `OPEN QUESTION` & `SECURITY REVIEW PENDING` + matched to `SEV-1 Postmortem`) → **`BLOCK`**
   - `PCI-DSS Webhook HMAC Signature Verification Audit` → **`CAUTION`**
   - `Structured Latency Telemetry for Checkout API` (with positive QA sign-off) → **`SHIP`**
3. Click the blocked issue key directly from the Control Tower table → open **View app actions → ShipGate Readiness**:
   - Inspect all 5 gates, clickable blocker & Confluence ADR links with provenance badges (`Jira Remote Link`, `Issue Key Mention`, `Confluence CQL`), and live **Teamwork Graph** edges.
   - Open **Actions → Publish / Update Confluence Brief** to create (and on second click, version-update!) the canonical Confluence Readiness Brief.
   - Click **Record Decision** → record a `WAIVE` with rationale → see the state fingerprint binding and Immutable Decision Ledger entry in the Control Tower.
4. Open **Rovo Chat** → select **ShipGate Guardian** → ask *"Audit release readiness for KAN-2"* or connect an MCP client (Claude Code / Cursor) with [SKILL.md](SKILL.md).
