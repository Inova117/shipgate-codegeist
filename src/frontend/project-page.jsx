import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Badge,
  BarChart,
  Box,
  ButtonGroup,
  CodeBlock,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Link,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function verdictAppearance(verdict) {
  if (verdict === 'SHIP') return 'success';
  if (verdict === 'CAUTION') return 'moved';
  return 'removed';
}

const MCP_SNIPPET = `# Pre-merge Governance Gate for Claude Code, Cursor, Codex, or Antigravity via Atlassian MCP (rovo:mcp):
1. evaluate-issue-readiness(issueKey: "KAN-2")
   -> Returns deterministic 0-100 score, SHIP/CAUTION/BLOCK verdict, stateFingerprint, clickable blockers, Confluence ADR risks & postmortems, and Teamwork Graph edges.
2. scan-project-release(projectKey: "KAN", maxIssues: 25)
   -> Scans active (non-Done) Jira issues with the exact same 5-gate engine as the Issue Panel.
3. publish-readiness-brief(issueKey: "KAN-2")
   -> Creates or updates the single canonical Confluence Readiness Brief (versioned, zero duplicate spam).
4. record-ship-decision(issueKey: "KAN-2", decision: "WAIVE", rationale: "...")
   -> Governance enforced: external MCP agents may issue a fail-safe BLOCK, while APPROVE/WAIVE are logged as PROPOSED_* requiring human approver confirmation in Jira.`;

const ProjectControlTower = () => {
  const [scan, setScan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);

  const runScan = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await invoke('scanProject', { maxIssues: 15 });
      setScan(data);
    } catch (err) {
      setError(err?.message || 'Failed to scan project release readiness.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    runScan();
  }, [runScan]);

  const handleSeedDemo = async () => {
    setSeeding(true);
    setError('');
    setNotice(null);
    try {
      const res = await invoke('seedDemoWorkspace', {});
      if (res.alreadySeeded) {
        setNotice({
          appearance: 'information',
          title: `Demo Scenario Already Seeded in ${res.projectKey}`,
          body: `Existing demo issues (${(res.createdIssues || []).map((i) => i.key).join(', ')}) preserved — seeder is idempotent.`,
        });
      } else {
        setNotice({
          appearance: 'confirmation',
          title: `Sample Release Scenario Seeded in ${res.projectKey}`,
          body: `Created ${res.createdIssues.length} linked Jira issues (${res.createdIssues
            .map((i) => i.key)
            .join(', ')}) and ${res.createdPages.length} Confluence pages (Remote-linked ADR with OPEN QUESTION + SEV-1 Postmortem). Refreshing Control Tower...`,
        });
      }
      await runScan();
    } catch (err) {
      setError(err?.message || 'Failed to seed demo workspace.');
    } finally {
      setSeeding(false);
    }
  };

  if (loading && !scan) {
    return (
      <Box padding="space.300">
        <Inline space="space.150" alignBlock="center">
          <Spinner size="large" />
          <Text>Scanning active project issues, Remote Links, Confluence ADRs, postmortems, and Teamwork Graph...</Text>
        </Inline>
      </Box>
    );
  }

  const issueHead = {
    cells: [
      { key: 'key', content: 'Issue' },
      { key: 'summary', content: 'Summary' },
      { key: 'verdict', content: 'Verdict' },
      { key: 'score', content: 'Score' },
      { key: 'blockers', content: 'Blockers' },
      { key: 'adr', content: 'ADR Risks' },
      { key: 'next', content: 'Top Recommendation' },
    ],
  };

  const issueRows = (scan?.issues || []).map((item) => ({
    key: item.issueKey,
    cells: [
      {
        key: 'key',
        content: item.issueUrl ? (
          <Link href={item.issueUrl} openNewTab>
            <Strong>{item.issueKey}</Strong>
          </Link>
        ) : (
          <Strong>{item.issueKey}</Strong>
        ),
      },
      { key: 'summary', content: item.summary },
      {
        key: 'verdict',
        content: (
          <Lozenge appearance={verdictAppearance(item.verdict)} isBold>
            {item.verdict}
          </Lozenge>
        ),
      },
      { key: 'score', content: `${item.score} / 100` },
      { key: 'blockers', content: String(item.contextSummary.openBlockersCount) },
      { key: 'adr', content: String(item.contextSummary.adrOpenRisksCount) },
      { key: 'next', content: item.recommendations?.[0] || '—' },
    ],
  }));

  const ledgerHead = {
    cells: [
      { key: 'when', content: 'Timestamp' },
      { key: 'issue', content: 'Issue' },
      { key: 'decision', content: 'Decision' },
      { key: 'source', content: 'Channel' },
      { key: 'actor', content: 'Actor' },
      { key: 'fingerprint', content: 'State' },
      { key: 'rationale', content: 'Rationale' },
    ],
  };

  const ledgerRows = (scan?.recentDecisions || []).map((d) => ({
    key: d.id,
    cells: [
      { key: 'when', content: new Date(d.recordedAt).toLocaleString() },
      { key: 'issue', content: <Strong>{d.issueKey}</Strong> },
      {
        key: 'decision',
        content: (
          <Lozenge
            appearance={
              d.decision === 'APPROVE'
                ? 'success'
                : d.decision === 'BLOCK'
                ? 'removed'
                : 'moved'
            }
          >
            {d.decision}
          </Lozenge>
        ),
      },
      { key: 'source', content: String(d.source || 'ui').toUpperCase() },
      { key: 'actor', content: d.actor },
      { key: 'fingerprint', content: d.stateFingerprint || '—' },
      { key: 'rationale', content: d.rationale },
    ],
  }));

  const chartData = scan
    ? [
        ['SHIP (Ready)', scan.verdictCounts.SHIP || 0],
        ['CAUTION', scan.verdictCounts.CAUTION || 0],
        ['BLOCK (Hold)', scan.verdictCounts.BLOCK || 0],
      ]
    : [];

  const alreadySeeded = Boolean(scan?.seedRecord);

  return (
    <Box padding="space.300">
      <Stack space="space.250">
        <Inline spread="space-between" alignBlock="center">
          <Stack space="space.050">
            <Heading as="h1">
              ShipGate Release Control Tower {scan?.projectKey ? `· ${scan.projectKey}` : ''}
            </Heading>
            <Text>
              Active release governance uniting Jira dependencies, Remote Links, Confluence ADRs &amp; postmortems, Teamwork Graph, Rovo Guardian, and Atlassian MCP.
            </Text>
          </Stack>

          <ButtonGroup>
            <LoadingButton appearance="default" isLoading={loading} onClick={runScan}>
              Rescan Active Issues
            </LoadingButton>
            {!alreadySeeded ? (
              <LoadingButton appearance="primary" isLoading={seeding} onClick={handleSeedDemo}>
                Seed Sample Release Scenario
              </LoadingButton>
            ) : null}
          </ButtonGroup>
        </Inline>

        {error ? (
          <SectionMessage title="Scan Error" appearance="error">
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}

        {notice ? (
          <SectionMessage title={notice.title} appearance={notice.appearance}>
            <Text>{notice.body}</Text>
          </SectionMessage>
        ) : null}

        {scan ? (
          <TagGroup>
            <Tag text={`Active Issues: ${scan.issueCount}`} color="blue" />
            <Tag text={`Avg Readiness: ${scan.averageScore}/100`} color={scan.averageScore >= 80 ? 'green' : 'yellow'} />
            <Tag text={`SHIP: ${scan.verdictCounts.SHIP}`} color="green" />
            <Tag text={`CAUTION: ${scan.verdictCounts.CAUTION}`} color="yellow" />
            <Tag text={`BLOCK: ${scan.verdictCounts.BLOCK}`} color={scan.verdictCounts.BLOCK > 0 ? 'red' : 'grey'} />
            <Tag
              text={
                scan.teamworkGraph?.connected
                  ? `Teamwork Graph: Connected (${scan.teamworkGraph.nodeCount} work edges)`
                  : 'Teamwork Graph: Fallback Mode'
              }
              color={scan.teamworkGraph?.connected ? 'teal' : 'grey'}
            />
          </TagGroup>
        ) : null}

        <Tabs id="shipgate-tower-tabs">
          <TabList>
            <Tab>Active Release Queue</Tab>
            <Tab>Immutable Decision Ledger</Tab>
            <Tab>Rovo Agent, MCP &amp; Teamwork Graph</Tab>
          </TabList>

          <TabPanel>
            <Box paddingBlockStart="space.200">
              {scan && scan.issues.length > 0 ? (
                <Stack space="space.200">
                  <BarChart
                    data={chartData}
                    xAccessor={0}
                    yAccessor={1}
                    title="Active Release Verdict Distribution"
                    subtitle="Live 5-gate readiness classification (shared engine with Jira Issue Panel)"
                  />
                  <DynamicTable head={issueHead} rows={issueRows} rowsPerPage={10} />
                </Stack>
              ) : (
                <EmptyState
                  header="No active Jira issues in this project yet"
                  description="Click 'Seed Sample Release Scenario' above to automatically create linked Jira issues (blocked release cutover + open security blocker + verified telemetry task) and remote-linked Confluence ADR + Postmortem pages so you can test all 5 ShipGate gates live."
                />
              )}
            </Box>
          </TabPanel>

          <TabPanel>
            <Box paddingBlockStart="space.200">
              {ledgerRows.length > 0 ? (
                <DynamicTable head={ledgerHead} rows={ledgerRows} rowsPerPage={10} />
              ) : (
                <EmptyState
                  header="No ship decisions recorded yet"
                  description="Open any Jira issue and click 'Record Decision' in the ShipGate Readiness panel — or propose a decision via Rovo Guardian / Atlassian MCP for human confirmation."
                />
              )}
            </Box>
          </TabPanel>

          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                <SectionMessage
                  title="Teamwork Graph Telemetry"
                  appearance={scan?.teamworkGraph?.connected ? 'confirmation' : 'information'}
                >
                  <Stack space="space.050">
                    <Text>
                      <Strong>Status:</Strong> {scan?.teamworkGraph?.diagnostic || 'Ready'}
                    </Text>
                    <Text>
                      <Strong>Connected Work Edges:</Strong> {scan?.teamworkGraph?.nodeCount ?? 0}
                    </Text>
                  </Stack>
                </SectionMessage>

                <SectionMessage title="Atlassian MCP Server & Reusable Rovo Skill" appearance="information">
                  <Stack space="space.100">
                    <Text>
                      ShipGate registers <Strong>rovo:agent (ShipGate Guardian)</Strong>,{' '}
                      <Strong>rovo:skill (shipgate-readiness)</Strong>, and{' '}
                      <Strong>rovo:mcp (ShipGate Context MCP)</Strong> exposing 4 governance-enforced tools for Rovo Studio and external coding agents.
                    </Text>
                    <Inline space="space.100">
                      <Badge appearance="added">rovo:agent</Badge>
                      <Badge appearance="added">rovo:skill</Badge>
                      <Badge appearance="added">rovo:mcp</Badge>
                      <Badge appearance="primary">Teamwork Graph</Badge>
                    </Inline>
                  </Stack>
                </SectionMessage>

                <CodeBlock language="text" text={MCP_SNIPPET} />
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectControlTower />
  </React.StrictMode>
);
