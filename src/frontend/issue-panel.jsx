import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  Popup,
  ProgressBar,
  SectionMessage,
  SectionMessageAction,
  Select,
  Spinner,
  Stack,
  Strong,
  Tag,
  TagGroup,
  Text,
  TextArea,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function verdictAppearance(verdict) {
  if (verdict === 'SHIP') return 'success';
  if (verdict === 'CAUTION') return 'moved';
  return 'removed';
}

function gateAppearance(status) {
  if (status === 'PASS') return 'success';
  if (status === 'WARN') return 'moved';
  return 'removed';
}

// Short Teamwork Graph labels; the full explanation lives in the Gate 5 evidence column
function graphTagText(report) {
  const workload = report.gates?.[4]?.details?.workload;
  if (workload?.evaluated) {
    return `Owner load: ${workload.openCount} open, ${workload.inProgressCount} in progress`;
  }
  return report.contextSummary.teamworkGraphConnected
    ? `Owner Work Graph: ${report.contextSummary.teamworkGraphNodes} items`
    : 'Owner Work Graph: not scored';
}

function graphTagColor(report) {
  if (report.ownerWorkloadAdjustment < 0) return 'yellow';
  return report.contextSummary.teamworkGraphConnected ? 'teal' : 'grey';
}

const DECISION_OPTIONS = [
  { label: 'APPROVE — Cleared to Ship (Approver Only)', value: 'APPROVE' },
  { label: 'WAIVE — Ship with Documented Risk Waiver (Bound to State)', value: 'WAIVE' },
  { label: 'BLOCK — Hold Release Until Resolved', value: 'BLOCK' },
];

const App = () => {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [banner, setBanner] = useState(null);

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [decisionModalOpen, setDecisionModalOpen] = useState(false);
  const [decisionType, setDecisionType] = useState(DECISION_OPTIONS[0]);
  const [rationale, setRationale] = useState('');

  const loadEvaluation = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await invoke('evaluateIssue', {});
      setReport(data);
    } catch (err) {
      setError(err?.message || 'Failed to evaluate issue readiness.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvaluation();
  }, [loadEvaluation]);

  const handleSyncJira = async () => {
    setMoreMenuOpen(false);
    setBusyAction('sync');
    setBanner(null);
    setError('');
    try {
      const res = await invoke('syncToJira', {});
      setBanner({
        appearance: 'confirmation',
        title: `Synced to ${res.issueKey}`,
        body: `Updated Jira labels (${res.labels.join(', ')}) and posted structured audit comment.`,
      });
      await loadEvaluation();
    } catch (err) {
      setError(err?.message || 'Failed to sync readiness to Jira.');
    } finally {
      setBusyAction('');
    }
  };

  const handlePublishBrief = async () => {
    setMoreMenuOpen(false);
    setBusyAction('brief');
    setBanner(null);
    setError('');
    try {
      const res = await invoke('publishBrief', {});
      setBanner({
        appearance: 'confirmation',
        title: `Canonical Readiness Brief ${res.actionTaken === 'updated' ? 'Updated' : 'Published'} (v${res.versionNumber})`,
        body: `"${res.pageTitle}" in space ${res.spaceKey} is linked to ${res.issueKey}.`,
      });
    } catch (err) {
      setError(err?.message || 'Failed to publish Confluence Readiness Brief.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSaveDecision = async (overrideDecision = null, overrideRationale = null) => {
    const finalDecision = overrideDecision || decisionType?.value || 'APPROVE';
    const finalRationale = (overrideRationale ?? rationale).trim();

    if (!finalRationale || finalRationale.length < 5) {
      setError('Please enter a rationale (at least 5 characters) before recording a decision.');
      return;
    }
    setBusyAction('decision');
    setError('');
    setBanner(null);
    try {
      const res = await invoke('recordDecision', {
        decision: finalDecision,
        rationale: finalRationale,
      });
      setReport(res.report);
      setDecisionModalOpen(false);
      setRationale('');
      setBanner({
        appearance: 'information',
        title: `Governance Decision Confirmed: ${res.decision.decision}`,
        body: `Bound to state ${res.decision.stateFingerprint} by ${res.decision.actor} in ShipGate Ledger.`,
      });
    } catch (err) {
      setError(err?.message || 'Failed to record ship decision.');
    } finally {
      setBusyAction('');
    }
  };

  if (loading && !report) {
    return (
      <Box padding="space.200">
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text>Auditing Jira blockers, Remote Links, Confluence ADRs, incidents, and Teamwork Graph...</Text>
        </Inline>
      </Box>
    );
  }

  const gateHead = {
    cells: [
      { key: 'gate', content: 'Context Gate' },
      { key: 'status', content: 'Status' },
      { key: 'score', content: 'Score' },
      { key: 'evidence', content: 'Verified Evidence' },
    ],
  };

  const gateRows = (report?.gates || []).map((g) => ({
    key: g.id,
    cells: [
      { key: 'gate', content: <Strong>{g.name}</Strong> },
      {
        key: 'status',
        content: <Lozenge appearance={gateAppearance(g.status)}>{g.status}</Lozenge>,
      },
      { key: 'score', content: `${g.score} / ${g.maxPoints}` },
      { key: 'evidence', content: g.summary },
    ],
  }));

  const evidenceLinks = report?.evidenceLinks || [];

  return (
    <Box padding="space.150">
      <Stack space="space.200">
        {error ? (
          <SectionMessage title="ShipGate Error" appearance="error">
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}

        {banner ? (
          <SectionMessage title={banner.title} appearance={banner.appearance}>
            <Text>{banner.body}</Text>
          </SectionMessage>
        ) : null}

        {report?.lastTransition ? (
          <SectionMessage title="Recent Readiness Verdict Drift" appearance="information">
            <Text>
              Detected transition <Strong>{report.lastTransition.from} → {report.lastTransition.to}</Strong>{' '}
              ({report.lastTransition.fromScore} → {report.lastTransition.toScore}/100) at{' '}
              {new Date(report.lastTransition.changedAt).toLocaleString()}.
            </Text>
          </SectionMessage>
        ) : null}

        {report?.decisionStale ? (
          <SectionMessage title="Prior Approval / Waiver Invalidated" appearance="warning">
            <Text>
              Underlying blockers or ADR risks changed (new state fingerprint{' '}
              <Strong>{report.stateFingerprint}</Strong>). Human re-approval is required before shipping.
            </Text>
          </SectionMessage>
        ) : null}

        {report?.pendingProposal ? (
          <SectionMessage
            title={`Pending MCP Proposal: ${report.pendingProposal.decision}`}
            appearance="warning"
            actions={[
              <SectionMessageAction
                key="confirm-proposal"
                onClick={() =>
                  handleSaveDecision(
                    report.pendingProposal.decision.replace('PROPOSED_', ''),
                    `Confirmed MCP proposal: ${report.pendingProposal.rationale}`
                  )
                }
              >
                Confirm as Human Approver
              </SectionMessageAction>,
            ]}
          >
            <Text>
              Proposed via {report.pendingProposal.source?.toUpperCase()} by {report.pendingProposal.actor}:{' '}
              &quot;{report.pendingProposal.rationale}&quot;. External agents cannot bypass gates unilaterally.
            </Text>
          </SectionMessage>
        ) : null}

        {report ? (
          <>
            <Inline spread="space-between" alignBlock="center">
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center">
                  <Heading as="h3">ShipGate Readiness — {report.issueKey}</Heading>
                  <Lozenge appearance={verdictAppearance(report.verdict)} isBold>
                    {report.verdict}
                  </Lozenge>
                  <Badge appearance={report.score >= 82 ? 'added' : report.score >= 60 ? 'primary' : 'removed'}>
                    {report.score} / 100
                  </Badge>
                </Inline>
                <Text>
                  Evaluated {new Date(report.evaluatedAt).toLocaleString()} · Owner: {report.assignee} · Fingerprint: {report.stateFingerprint}
                </Text>
              </Stack>

              <ButtonGroup>
                <LoadingButton
                  appearance="subtle"
                  isLoading={loading}
                  onClick={loadEvaluation}
                >
                  Re-audit
                </LoadingButton>
                <Button
                  appearance="primary"
                  onClick={() => setDecisionModalOpen(true)}
                >
                  Record Decision
                </Button>
                <Popup
                  isOpen={moreMenuOpen}
                  onClose={() => setMoreMenuOpen(false)}
                  placement="bottom-end"
                  content={() => (
                    <Box padding="space.100">
                      <Stack space="space.075">
                        <LoadingButton
                          appearance="subtle"
                          isLoading={busyAction === 'brief'}
                          onClick={handlePublishBrief}
                        >
                          Publish / Update Confluence Brief
                        </LoadingButton>
                        <LoadingButton
                          appearance="subtle"
                          isLoading={busyAction === 'sync'}
                          onClick={handleSyncJira}
                        >
                          Sync Verdict Label &amp; Comment
                        </LoadingButton>
                      </Stack>
                    </Box>
                  )}
                  trigger={() => (
                    <Button
                      appearance="default"
                      isSelected={moreMenuOpen}
                      onClick={() => setMoreMenuOpen(!moreMenuOpen)}
                    >
                      Actions
                    </Button>
                  )}
                />
              </ButtonGroup>
            </Inline>

            <ProgressBar
              value={Math.max(0, Math.min(1, report.score / 100))}
              appearance={report.verdict === 'SHIP' ? 'success' : 'default'}
              ariaLabel="ShipGate readiness score"
            />

            <TagGroup>
              <Tag text={`Blockers: ${report.contextSummary.openBlockersCount}`} color={report.contextSummary.openBlockersCount > 0 ? 'red' : 'green'} />
              <Tag text={`Confluence Specs: ${report.contextSummary.confluenceSpecsCount}`} color="blue" />
              <Tag text={`ADR Open Risks: ${report.contextSummary.adrOpenRisksCount}`} color={report.contextSummary.adrOpenRisksCount > 0 ? 'yellow' : 'green'} />
              <Tag text={`Postmortems: ${report.contextSummary.postmortemsCount}`} color={report.contextSummary.postmortemsCount > 0 ? 'purple' : 'grey'} />
              <Tag text={graphTagText(report)} color={graphTagColor(report)} />
            </TagGroup>

            <DynamicTable head={gateHead} rows={gateRows} />

            {evidenceLinks.length > 0 ? (
              <Box padding="space.100">
                <Stack space="space.075">
                  <Heading as="h4">Verified Evidence &amp; Provenance Links</Heading>
                  {evidenceLinks.map((ev, idx) => (
                    <Inline key={`ev-${idx}`} space="space.100" alignBlock="center">
                      <Lozenge appearance={ev.kind === 'Blocker' || ev.kind === 'Regression Bug' ? 'removed' : 'inprogress'}>
                        {ev.kind}
                      </Lozenge>
                      {ev.url ? (
                        <Link href={ev.url} openNewTab>
                          {ev.label}
                        </Link>
                      ) : (
                        <Text>{ev.label}</Text>
                      )}
                      <Lozenge appearance="default">{ev.provenance}</Lozenge>
                    </Inline>
                  ))}
                </Stack>
              </Box>
            ) : null}

            <SectionMessage
              title="Recommended Actions to Ship with Confidence"
              appearance={report.verdict === 'SHIP' ? 'confirmation' : report.verdict === 'CAUTION' ? 'warning' : 'error'}
            >
              <Stack space="space.050">
                {(report.recommendations || []).map((rec, idx) => (
                  <Text key={`rec-${idx}`}>• {rec}</Text>
                ))}
              </Stack>
            </SectionMessage>
          </>
        ) : null}

        <ModalTransition>
          {decisionModalOpen ? (
            <Modal onClose={() => setDecisionModalOpen(false)}>
              <ModalHeader>
                <ModalTitle>Record Governance Decision for {report?.issueKey}</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  <Text>
                    Decisions require project administrator permissions (for APPROVE/WAIVE) and are deterministically bound to state fingerprint{' '}
                    <Strong>{report?.stateFingerprint}</Strong>. If blockers or ADR risks change later, waivers automatically expire.
                  </Text>
                  <Box>
                    <Label labelFor="decision-select">Decision</Label>
                    <Select
                      inputId="decision-select"
                      options={DECISION_OPTIONS}
                      value={decisionType}
                      onChange={(val) => setDecisionType(val)}
                    />
                  </Box>
                  <Box>
                    <Label labelFor="decision-rationale">Engineering / Risk Rationale</Label>
                    <TextArea
                      id="decision-rationale"
                      placeholder="Explain why this change is approved, waived with compensating controls, or blocked..."
                      value={rationale}
                      onChange={(e) => setRationale(e.target.value)}
                    />
                  </Box>
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button appearance="subtle" onClick={() => setDecisionModalOpen(false)}>
                  Cancel
                </Button>
                <LoadingButton
                  appearance="primary"
                  isLoading={busyAction === 'decision'}
                  onClick={() => handleSaveDecision()}
                >
                  Confirm &amp; Record Decision
                </LoadingButton>
              </ModalFooter>
            </Modal>
          ) : null}
        </ModalTransition>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
