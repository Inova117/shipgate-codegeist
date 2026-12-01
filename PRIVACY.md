# ShipGate Privacy Policy

**Effective Date:** December 1, 2026  
**Publisher:** Martin Studio (`117mgd@gmail.com`)  
**Platform:** Atlassian Forge (**Runs on Atlassian** — zero external network egress)

## 1. Data Residency & Zero External Egress
ShipGate runs 100% inside Atlassian Forge Cloud infrastructure. ShipGate declares **no external egress URLs** and **never transmits** Jira issues, Confluence pages, Teamwork Graph data, or user information to any third-party servers outside Atlassian Cloud.

## 2. Data Stored Inside Your Atlassian Site (Forge KVS)
ShipGate stores only minimal, site-scoped governance metadata in Atlassian Forge Key-Value Storage (`@forge/kvs`), isolated to your Atlassian installation:
- Issue readiness snapshots (issue key, score, verdict, state fingerprint, transition timestamp).
- Release governance decision ledger entries (issue key, decision type, rationale, actor display name, timestamp).
- Canonical Confluence Readiness Brief page ID pointers and demo-seeder idempotency markers.

## 3. Permissions & User Authorization
Interactive actions execute using Atlassian user-scoped authorization (`.asUser()`), respecting each user's Jira, Confluence, and Teamwork Graph permissions. Approving or waiving release gates requires verified Jira project approver permissions (`ADMINISTER_PROJECTS` or `RESOLVE_ISSUES`).

## 4. Data Retention & Deletion
Uninstalling ShipGate from your Atlassian site deletes all Forge-managed app storage associated with that installation according to Atlassian Forge lifecycle policies.

## 5. Contact
For privacy or security questions, contact `117mgd@gmail.com`.
