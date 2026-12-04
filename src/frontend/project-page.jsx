import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  ButtonGroup,
  CodeBlock,
  DonutChart,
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

// One fixed colour per verdict, keyed by name so it never shifts when a verdict has no issues
const VERDICT_COLORS = [
  { key: 'SHIP', value: '#22A06B' },
  { key: 'CAUTION', value: '#E2B203' },
  { key: 'BLOCK', value: '#E2483D' },
];

const VERDICT_RISK_ORDER = { BLOCK: 0, CAUTION: 1, SHIP: 2 };

// Non-breaking hyphen and spaces keep issue keys and scores on a single table line
const noWrapKey = (issueKey) => String(issueKey || '').replace(/-/g, '\u2011');
const noWrapScore = (score) => `${score}\u00a0/\u00a0100`;

// Picks the issue used in the MCP example: the seeded release cutover while it is still
// blocked, otherwise the riskiest active issue, otherwise the seeded key
function pickExampleIssueKey(scan) {
  const issues = scan?.issues || [];
  const seededKey = scan?.seedRecord?.createdIssues?.[0]?.key;
  if (issues.some((i) => i.issueKey === seededKey && i.verdict === 'BLOCK')) return seededKey;
  const riskiest = [...issues].sort(
    (a, b) => VERDICT_RISK_ORDER[a.verdict] - VERDICT_RISK_ORDER[b.verdict] || a.score - b.score
  )[0];
  return riskiest?.issueKey || seededKey || '<ISSUE-KEY>';
}

function buildMcpSnippet(issueKey, projectKey) {
  return `# Pre-merge gate for external coding agents via Atlassian MCP (rovo:mcp)

1. evaluate-issue-readiness(issueKey: "${issueKey}")
   -> 0-100 score, SHIP/CAUTION/BLOCK verdict, state fingerprint,
      blockers, ADR risks, postmortems and Teamwork Graph owner workload

2. scan-project-release(projectKey: "${projectKey}", maxIssues: 25)
   -> every active (not Done) issue, same 5-gate engine as the issue panel

3. publish-readiness-brief(issueKey: "${issueKey}")
   -> creates or updates the one Confluence Readiness Brief for the issue

4. record-ship-decision(issueKey: "${issueKey}", decision: "WAIVE", rationale: "...")
   -> agents may BLOCK; APPROVE/WAIVE are stored as PROPOSED_* until
      a human approver confirms them in Jira`;
}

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
      const keys = (res.createdIssues || []).map((i) => i.key).join(', ');
      const indexingNote =
        'Wait ~30 seconds for Confluence search indexing, then click Rescan.';
      if (res.alreadySeeded) {
        setNotice({
          appearance: 'information',
          title: `Demo Scenario Already Seeded in ${res.projectKey}`,
          body: [`Existing demo issues (${keys}) were kept; the seeder runs once per project.`, indexingNote],
        });
      } else {
        const warnings = res.warnings || [];
        setNotice({
          appearance: warnings.length > 0 ? 'warning' : 'confirmation',
          title: `Sample Release Scenario Seeded in ${res.projectKey}`,
          body: [
            `Created ${res.createdIssues.length} Jira issues (${keys}) and ${res.createdPages.length} Confluence page(s).`,
            ...warnings,
            indexingNote,
          ],
        });
      }
      await runScan();
    } catch (err) {
      setNotice({
        appearance: 'error',
        title: 'Sample Release Scenario Was Not Seeded',
        body: [err?.message || 'Failed to seed demo workspace.'],
      });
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
      { key: 'key', content: 'Issue', width: 10 },
      { key: 'summary', content: 'Summary', width: 24 },
      { key: 'verdict', content: 'Verdict', width: 10 },
      { key: 'score', content: 'Score', width: 10 },
      { key: 'blockers', content: 'Blockers', width: 8 },
      { key: 'adr', content: 'ADR Risks', width: 8 },
      { key: 'next', content: 'Top Recommendation', width: 30 },
    ],
  };

  const issueRows = (scan?.issues || []).map((item) => ({
    key: item.issueKey,
    cells: [
      {
        key: 'key',
        content: item.issueUrl ? (
          <Link href={item.issueUrl} openNewTab>
            <Strong>{noWrapKey(item.issueKey)}</Strong>
          </Link>
        ) : (
          <Strong>{noWrapKey(item.issueKey)}</Strong>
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
      { key: 'score', content: noWrapScore(item.score) },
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
      { key: 'issue', content: <Strong>{noWrapKey(d.issueKey)}</Strong> },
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

  // [verdict, slice label, issue count]; a donut has no numeric axis, so counts stay integers
  const chartData = ['SHIP', 'CAUTION', 'BLOCK']
    .map((verdict) => [verdict, `${verdict}: ${scan?.verdictCounts?.[verdict] || 0}`, scan?.verdictCounts?.[verdict] || 0])
    .filter((row) => row[2] > 0);

  const graph = scan?.teamworkGraph;
  const workload = graph?.workload;
  const adjustedIssueCount = graph?.adjustedIssueCount || 0;
  let graphTag = 'Owner Work Graph: not available';
  if (workload?.evaluated) {
    graphTag = `Peak owner load: ${workload.openCount} open, ${workload.inProgressCount} in progress`;
  } else if (graph?.connected) {
    graphTag = `Owner Work Graph: ${graph.nodeCount} items`;
  }
  const graphTagColor = adjustedIssueCount > 0 ? 'yellow' : graph?.connected ? 'teal' : 'grey';

  const exampleIssueKey = pickExampleIssueKey(scan);
  const mcpSnippet = buildMcpSnippet(exampleIssueKey, scan?.projectKey || '<PROJECT-KEY>');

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
            <Stack space="space.050">
              {notice.body.map((line, idx) => (
                <Text key={`notice-${idx}`}>{line}</Text>
              ))}
            </Stack>
          </SectionMessage>
        ) : null}

        {scan ? (
          <TagGroup>
            <Tag text={`Active Issues: ${scan.issueCount}`} color="blue" />
            <Tag text={`Avg Readiness: ${scan.averageScore}/100`} color={scan.averageScore >= 80 ? 'green' : 'yellow'} />
            <Tag text={`SHIP: ${scan.verdictCounts.SHIP}`} color="green" />
            <Tag text={`CAUTION: ${scan.verdictCounts.CAUTION}`} color="yellow" />
            <Tag text={`BLOCK: ${scan.verdictCounts.BLOCK}`} color={scan.verdictCounts.BLOCK > 0 ? 'red' : 'grey'} />
            <Tag text={graphTag} color={graphTagColor} />
          </TagGroup>
        ) : null}

        <Tabs id="shipgate-tower-tabs">
          <TabList>
            <Tab>Active Release Queue</Tab>
            <Tab>Append-Only Decision Ledger</Tab>
            <Tab>Rovo Agent, MCP &amp; Teamwork Graph</Tab>
          </TabList>

          <TabPanel>
            <Box paddingBlockStart="space.200">
              {scan && scan.issues.length > 0 ? (
                <Stack space="space.200">
                  <DonutChart
                    data={chartData}
                    colorAccessor={0}
                    labelAccessor={1}
                    valueAccessor={2}
                    colorPalette={VERDICT_COLORS}
                    showMarkLabels
                    height={280}
                    title="Active Release Verdict Distribution"
                    subtitle="Issues per verdict (same 5-gate engine as the Jira issue panel)"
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
                  title="Teamwork Graph Owner Workload"
                  appearance={adjustedIssueCount > 0 ? 'warning' : graph?.connected ? 'confirmation' : 'information'}
                >
                  <Stack space="space.050">
                    <Text>
                      <Strong>Status:</Strong> {graph?.diagnostic || 'Not queried yet'}
                    </Text>
                    <Text>
                      <Strong>Peak owner load:</Strong>{' '}
                      {workload?.evaluated
                        ? `${workload.openCount} other open item(s), ${workload.inProgressCount} in progress`
                        : 'not scored (needs an assigned issue and live item statuses)'}
                    </Text>
                    <Text>
                      <Strong>Issues with a Gate 5 workload penalty:</Strong> {adjustedIssueCount}
                    </Text>
                    <Text>
                      Gate 5 subtracts 4 points when an owner has 5 or more other open items, or 3 or more in progress.
                    </Text>
                  </Stack>
                </SectionMessage>

                <SectionMessage title="Atlassian MCP Server & Reusable Rovo Skill" appearance="information">
                  <Stack space="space.100">
                    <Text>
                      ShipGate registers <Strong>rovo:agent (ShipGate Guardian)</Strong>,{' '}
                      <Strong>rovo:skill (shipgate-readiness-skill)</Strong>, and{' '}
                      <Strong>rovo:mcp (ShipGate Context MCP)</Strong> with 4 tools for Rovo and external coding agents.
                    </Text>
                    <Inline space="space.100">
                      <Badge appearance="added">rovo:agent</Badge>
                      <Badge appearance="added">rovo:skill</Badge>
                      <Badge appearance="added">rovo:mcp</Badge>
                      <Badge appearance="primary">Teamwork Graph</Badge>
                    </Inline>
                  </Stack>
                </SectionMessage>

                <CodeBlock language="text" text={mcpSnippet} shouldWrapLongLines />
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
