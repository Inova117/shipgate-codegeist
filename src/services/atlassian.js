/**
 * Atlassian Cloud API & Teamwork Graph Service Layer
 *
 * Unites:
 * - Jira REST v3 (issues, JQL active search, remote links, permissions, comments, labels)
 * - Confluence REST v1/v2 (CQL excluding ShipGate briefs, direct page fetches, canonical page updates)
 * - Atlassian Teamwork Graph API (`requestTeamworkGraph` with issue-anchored + user-anchored context)
 */
import api, { route } from '@forge/api';
import { normalizeTeamworkGraphEdges } from '../engine/scoring.js';

function getClient(useAppAuth = false) {
  return useAppAuth ? api.asApp() : api.asUser();
}

async function safeJson(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

let cachedSiteBaseUrl = '';

/**
 * Resolves the real customer Atlassian site base URL (e.g. https://117mgd.atlassian.net)
 * via /rest/api/3/serverInfo (because issue.self inside Forge points to api.atlassian.com/ex/jira/...).
 */
export async function fetchSiteBaseUrl({ useAppAuth = false, fallbackUrl = '' } = {}) {
  if (fallbackUrl && /^https:\/\/[^/]+\.atlassian\.net/i.test(fallbackUrl)) {
    return fallbackUrl.replace(/\/$/, '');
  }
  if (cachedSiteBaseUrl) return cachedSiteBaseUrl;

  const client = getClient(useAppAuth);
  try {
    const res = await client.requestJira(route`/rest/api/3/serverInfo`, {
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const info = await safeJson(res);
      if (info?.baseUrl && /^https:\/\//i.test(info.baseUrl)) {
        cachedSiteBaseUrl = info.baseUrl.replace(/\/$/, '');
        return cachedSiteBaseUrl;
      }
    }
  } catch (err) {
    console.warn(`serverInfo lookup failed: ${err.message}`);
  }
  return '';
}

/**
 * Extracts site base URL only when it is a real customer *.atlassian.net host.
 */
export function extractSiteBaseUrl(selfUrl = '') {
  try {
    const u = new URL(selfUrl);
    if (u.host.endsWith('.atlassian.net')) {
      return `${u.protocol}//${u.host}`;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Fetches a single Jira issue with links, subtasks, comments, labels, components, and description.
 */
export async function fetchJiraIssue(issueKey, { useAppAuth = false } = {}) {
  const client = getClient(useAppAuth);
  const fields =
    'summary,description,status,priority,assignee,reporter,labels,components,issuelinks,subtasks,comment,project,issuetype,updated';
  const res = await client.requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=${fields}`,
    { headers: { Accept: 'application/json' } }
  );

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(
      `Jira issue fetch failed (${res.status}) for ${issueKey}: ${body?.errorMessages?.join('; ') || res.statusText}`
    );
  }
  return safeJson(res);
}

/**
 * Fetches Jira Remote Links for an issue and resolves any linked Confluence pages directly by pageId.
 * Gives deterministic direct-link provenance ("Jira Remote Link") independent of keyword search.
 */
export async function fetchLinkedConfluencePages(issueKey, { useAppAuth = false, siteUrl = '' } = {}) {
  const client = getClient(useAppAuth);
  try {
    const res = await client.requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const links = await safeJson(res);
    if (!Array.isArray(links) || links.length === 0) return [];

    const pageIds = new Set();
    for (const link of links) {
      const url = String(link?.object?.url || '');
      const match = url.match(/\/pages\/(\d+)/) || url.match(/[?&]pageId=(\d+)/);
      if (match?.[1]) pageIds.add(match[1]);
    }
    if (pageIds.size === 0) return [];

    const pages = [];
    for (const pageId of Array.from(pageIds).slice(0, 8)) {
      const p = await fetchConfluencePageById(pageId, { useAppAuth, siteUrl, matchSource: 'Jira Remote Link' });
      if (p) pages.push(p);
    }
    return pages;
  } catch (err) {
    console.warn(`Remote link lookup skipped for ${issueKey}: ${err.message}`);
    return [];
  }
}

/**
 * Fetches a single Confluence page by ID (v2 API with storage body).
 */
export async function fetchConfluencePageById(
  pageId,
  { useAppAuth = false, siteUrl = '', matchSource = 'Jira Remote Link' } = {}
) {
  const client = getClient(useAppAuth);
  try {
    const res = await client.requestConfluence(
      route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const page = await safeJson(res);
    const base = siteUrl ? `${siteUrl.replace(/\/$/, '')}/wiki` : '';
    return {
      id: String(page.id),
      title: page.title || 'Untitled Page',
      spaceKey: String(page.spaceId || ''),
      url: page._links?.webui ? `${base}${page._links.webui}` : '',
      updatedAt: page.version?.createdAt || null,
      bodyHtml: page.body?.storage?.value || '',
      versionNumber: page.version?.number || 1,
      matchSource,
    };
  } catch {
    return null;
  }
}

/**
 * Searches Jira issues using the modern Jira Cloud /rest/api/3/search/jql endpoint.
 */
export async function searchJiraIssues(jql, { maxResults = 15, useAppAuth = false } = {}) {
  const client = getClient(useAppAuth);
  const fields = [
    'summary',
    'description',
    'status',
    'priority',
    'assignee',
    'labels',
    'components',
    'issuelinks',
    'subtasks',
    'comment',
    'project',
    'issuetype',
    'updated',
  ];

  const res = await client.requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jql,
      maxResults: Math.min(25, Math.max(1, Number(maxResults) || 15)),
      fields,
    }),
  });

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(
      `Jira JQL search failed (${res.status}): ${body?.errorMessages?.join('; ') || res.statusText}`
    );
  }

  const data = await safeJson(res);
  return Array.isArray(data.issues) ? data.issues : [];
}

/**
 * Fetches open related high-priority bugs sharing labels or components in the same project.
 */
export async function fetchRelatedBugs(issue, { useAppAuth = false } = {}) {
  const projectKey = issue?.fields?.project?.key || (issue?.key || '').split('-')[0];
  if (!projectKey) return [];

  const labels = (issue?.fields?.labels || []).filter(
    (l) => !String(l).startsWith('shipgate-')
  );
  const components = (issue?.fields?.components || [])
    .map((c) => c?.name)
    .filter(Boolean);

  const clauses = [];
  if (labels.length > 0) {
    const quoted = labels.slice(0, 4).map((l) => `"${String(l).replace(/"/g, '')}"`).join(', ');
    clauses.push(`labels in (${quoted})`);
  }
  if (components.length > 0) {
    const quoted = components.slice(0, 4).map((c) => `"${String(c).replace(/"/g, '')}"`).join(', ');
    clauses.push(`component in (${quoted})`);
  }

  if (clauses.length === 0) return [];

  const jql = `project = "${projectKey}" AND issuetype in (Bug, Incident) AND statusCategory != Done AND key != "${issue.key}" AND (${clauses.join(' OR ')}) ORDER BY updated DESC`;
  try {
    return await searchJiraIssues(jql, { maxResults: 8, useAppAuth });
  } catch (err) {
    console.warn(`Related bugs lookup skipped for ${issue.key}: ${err.message}`);
    return [];
  }
}

/**
 * Searches Confluence pages matching issue key or high-signal keywords via CQL.
 * Excludes ShipGate's own Readiness Briefs directly inside the CQL query so publishing
 * briefs can NEVER evict real ADRs or postmortems from the result window.
 */
export async function searchConfluencePages(keywords = [], { useAppAuth = false, siteUrl = '' } = {}) {
  const cleanTerms = keywords
    .map((k) => String(k || '').replace(/[^a-zA-Z0-9_-]/g, '').trim())
    .filter((k) => k.length >= 3)
    .slice(0, 5);

  if (cleanTerms.length === 0) return [];

  const textClauses = cleanTerms.map((term) => `text ~ "${term}"`).join(' OR ');
  const cql = `type = page AND title !~ "ShipGate Readiness Brief" AND (${textClauses}) ORDER BY lastmodified DESC`;

  const client = getClient(useAppAuth);
  try {
    const res = await client.requestConfluence(
      route`/wiki/rest/api/content/search?cql=${cql}&limit=20&expand=body.storage,version,space`,
      { headers: { Accept: 'application/json' } }
    );

    if (!res.ok) {
      console.warn(`Confluence CQL search returned ${res.status}`);
      return [];
    }

    const data = await safeJson(res);
    const results = Array.isArray(data.results) ? data.results : [];
    const rawBase = data?._links?.base || '';
    const baseUrl =
      rawBase && rawBase.includes('.atlassian.net')
        ? rawBase.replace(/\/$/, '')
        : siteUrl
        ? `${siteUrl.replace(/\/$/, '')}/wiki`
        : '';

    return results.map((page) => ({
      id: String(page.id),
      title: page.title || 'Untitled Page',
      spaceKey: page.space?.key || '',
      url: page._links?.webui && baseUrl ? `${baseUrl}${page._links.webui}` : '',
      updatedAt: page.version?.when || null,
      bodyHtml: page.body?.storage?.value || '',
      matchSource: 'Confluence CQL',
    }));
  } catch (err) {
    console.warn(`Confluence search failed: ${err.message}`);
    return [];
  }
}

/**
 * Lists accessible Confluence spaces (v2 API).
 */
export async function listConfluenceSpaces({ useAppAuth = false } = {}) {
  const client = getClient(useAppAuth);
  const res = await client.requestConfluence(route`/wiki/api/v2/spaces?limit=20&status=current`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Confluence spaces fetch failed (${res.status})`);
  }
  const data = await safeJson(res);
  return Array.isArray(data.results) ? data.results : [];
}

/**
 * Creates a new Confluence page (v2 API) in storage format.
 */
export async function createConfluencePage({
  spaceId,
  title,
  bodyHtml,
  useAppAuth = false,
}) {
  const client = getClient(useAppAuth);
  const res = await client.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      spaceId: String(spaceId),
      status: 'current',
      title,
      body: {
        representation: 'storage',
        value: bodyHtml,
      },
    }),
  });

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(
      `Confluence page creation failed (${res.status}): ${JSON.stringify(body).slice(0, 300)}`
    );
  }

  const page = await safeJson(res);
  return {
    id: String(page.id),
    title: page.title,
    versionNumber: page.version?.number || 1,
    webui: page._links?.webui || '',
  };
}

/**
 * Updates an existing canonical Confluence page in place (bumping version number)
 * so repeated Brief publishes update one authoritative page rather than creating duplicates.
 */
export async function updateConfluencePage({
  pageId,
  title,
  bodyHtml,
  nextVersionNumber,
  useAppAuth = false,
}) {
  const client = getClient(useAppAuth);
  const res = await client.requestConfluence(route`/wiki/api/v2/pages/${pageId}`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: String(pageId),
      status: 'current',
      title,
      body: {
        representation: 'storage',
        value: bodyHtml,
      },
      version: {
        number: Number(nextVersionNumber),
        message: 'Updated by ShipGate Readiness Engine',
      },
    }),
  });

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(
      `Confluence page update failed (${res.status}): ${JSON.stringify(body).slice(0, 260)}`
    );
  }

  const page = await safeJson(res);
  return {
    id: String(page.id),
    title: page.title,
    versionNumber: page.version?.number || nextVersionNumber,
    webui: page._links?.webui || '',
  };
}

/**
 * Creates a Jira Remote Link connecting a Jira issue directly to a Confluence page URL.
 */
export async function createJiraRemoteLink(issueKey, { url, title }) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      object: {
        url,
        title,
      },
    }),
  });
  if (!res.ok) {
    console.warn(`Remote link creation returned ${res.status} on ${issueKey}`);
  }
  return res.ok;
}

/**
 * Posts a structured ADF comment onto a Jira issue.
 */
export async function postJiraComment(issueKey, adfBody, { useAppAuth = false } = {}) {
  const client = getClient(useAppAuth);
  const res = await client.requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ body: adfBody }),
  });

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(`Failed to post Jira comment (${res.status}): ${JSON.stringify(body).slice(0, 240)}`);
  }
  return safeJson(res);
}

/**
 * Updates shipgate-* verdict label on a Jira issue while preserving all other labels.
 * Skips the PUT call if the exact verdict label is already set (prevents trigger loops).
 */
export async function syncJiraVerdictLabel(
  issueKey,
  currentLabels = [],
  nextLabel,
  { useAppAuth = false } = {}
) {
  const existingShipgate = currentLabels.filter((l) => String(l).startsWith('shipgate-'));
  if (existingShipgate.length === 1 && existingShipgate[0] === nextLabel) {
    return currentLabels;
  }

  const cleaned = currentLabels.filter((l) => !String(l).startsWith('shipgate-'));
  cleaned.push(nextLabel);

  const client = getClient(useAppAuth);
  const res = await client.requestJira(route`/rest/api/3/issue/${issueKey}`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: { labels: cleaned },
    }),
  });

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(`Failed to update Jira labels (${res.status}): ${JSON.stringify(body).slice(0, 240)}`);
  }
  return cleaned;
}

/**
 * Verifies whether the current user holds release-approver permissions in the Jira project.
 */
export async function checkProjectApproverPermission(projectKey) {
  try {
    const res = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS`,
        { headers: { Accept: 'application/json' } }
      );
    if (!res.ok) return { allowed: false, reason: `Permission check returned HTTP ${res.status}` };
    const data = await safeJson(res);
    const perms = data?.permissions || {};
    const isAdmin = Boolean(perms.ADMINISTER_PROJECTS?.havePermission);
    return {
      allowed: isAdmin,
      isAdmin,
      reason: isAdmin
        ? 'Project Administrator'
        : 'User lacks ADMINISTER_PROJECTS permission in this project',
    };
  } catch (err) {
    return { allowed: false, reason: `Permission check failed: ${err.message}` };
  }
}

// Curated queries return at most 25 rows per page
const OWNER_WORK_PAGE_SIZE = 25;

// Selections for the `atlassianUserAssignedJiraWorkItems` curated query, richest first.
// `status` is a separate graph object type and needs the read:graph:issue-status:jira scope.
// If the detailed selection errors or returns nothing (for example an admin switched that
// scope off), the minimal one still proves the owner's work edges without scoring them.
const OWNER_WORK_SELECTIONS = [
  `__typename
          ... on JiraWorkItem {
            id
            key
            summary
            webUrl
            status {
              name
              statusCategory {
                key
              }
            }
          }`,
  '__typename',
];

function buildOwnerWorkQuery(operationName, selection) {
  return `
    query ${operationName}($userId: ID!, $first: Int) {
      atlassianUserAssignedJiraWorkItems(userId: $userId, first: $first) {
        edges {
          node {
          ${selection}
          }
        }
        pageInfo {
          hasNextPage
        }
      }
    }
  `;
}

function emptyGraphResult(source, diagnostic) {
  return { connected: false, nodeCount: 0, source, diagnostic, nodes: [] };
}

/**
 * Queries the Atlassian Teamwork Graph API for the Jira work items assigned to the issue's
 * owner (key, summary, status), which Gate 5 uses to measure concurrent workload.
 */
export async function queryTeamworkGraphContext({ useAppAuth = false, issue = null } = {}) {
  if (useAppAuth) {
    return emptyGraphResult(
      'trigger-no-user-context',
      'Background trigger runs asApp(); Teamwork Graph needs an interactive user.'
    );
  }

  const userClient = api.asUser();
  if (typeof userClient.requestTeamworkGraph !== 'function') {
    return emptyGraphResult('sdk-unavailable', 'requestTeamworkGraph is not available in this runtime.');
  }

  // Traverse from the issue assignee. For unassigned issues the current user's graph is
  // still shown, but marked so that it is never scored as the release owner's workload.
  const assigneeId = issue?.fields?.assignee?.accountId;
  const targetAccountId = assigneeId || (await fetchCurrentUser())?.accountId;
  if (!targetAccountId) {
    return emptyGraphResult('missing-account-id', 'Could not resolve an Atlassian accountId.');
  }
  const subject = assigneeId ? 'assignee' : 'current-user';
  const ownerLabel = issue?.fields?.assignee?.displayName || 'current user';

  const operationName = 'shipgate_ownerAssignedWork';
  const candidates = [`ari:cloud:identity::user/${targetAccountId}`, targetAccountId];
  let lastDiagnostic = '';

  for (const userId of candidates) {
    for (const selection of OWNER_WORK_SELECTIONS) {
      try {
        const res = await userClient.requestTeamworkGraph(
          buildOwnerWorkQuery(operationName, selection),
          { userId, first: OWNER_WORK_PAGE_SIZE },
          operationName
        );
        const json = await safeJson(res);

        if (!res.ok) {
          lastDiagnostic = `Teamwork Graph returned HTTP ${res.status}.`;
          continue;
        }

        const errors = Array.isArray(json?.errors) ? json.errors : [];
        const connection = json?.data?.atlassianUserAssignedJiraWorkItems;
        const nodes = normalizeTeamworkGraphEdges(connection?.edges);

        if (nodes.length > 0) {
          return {
            connected: true,
            nodeCount: nodes.length,
            hasMore: Boolean(connection?.pageInfo?.hasNextPage),
            subject,
            source: 'requestTeamworkGraph',
            diagnostic: `Live Atlassian Teamwork Graph: ${nodes.length} assigned work item(s) for ${ownerLabel}.`,
            nodes,
          };
        }

        if (errors.length > 0) {
          lastDiagnostic = `Teamwork Graph query error: ${errors[0]?.message || 'scope or data unavailable'}.`;
        } else if (selection === OWNER_WORK_SELECTIONS[OWNER_WORK_SELECTIONS.length - 1]) {
          return emptyGraphResult(
            'requestTeamworkGraph',
            'Teamwork Graph queried successfully and returned 0 assigned work items.'
          );
        }
      } catch (err) {
        lastDiagnostic = `Teamwork Graph unavailable: ${err.message}.`;
      }
    }
  }

  return emptyGraphResult('teamwork-graph-fallback', lastDiagnostic || 'Teamwork Graph unavailable.');
}

/**
 * Fetches current authenticated Jira user profile.
 */
export async function fetchCurrentUser() {
  const res = await api.asUser().requestJira(route`/rest/api/3/myself`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return { accountId: null, displayName: 'Team Member' };
  return safeJson(res);
}

/**
 * Creates a Jira issue (used by One-Click Judge Demo Workspace Seeder).
 */
export async function createJiraIssue({
  projectKey,
  issueTypeName = 'Task',
  summary,
  descriptionText,
  labels = [],
  priorityName = 'High',
  assigneeAccountId = null,
}) {
  const fields = {
    project: { key: projectKey },
    issuetype: { name: issueTypeName },
    summary,
    labels,
    description: {
      type: 'doc',
      version: 1,
      content: descriptionText.split('\n\n').map((para) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: para }],
      })),
    },
  };
  if (assigneeAccountId) {
    fields.assignee = { accountId: assigneeAccountId };
  }
  if (priorityName) {
    fields.priority = { name: priorityName };
  }

  let res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    delete fields.priority;
    fields.issuetype = { name: 'Task' };
    res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
  }

  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(`Failed to create Jira issue (${res.status}): ${JSON.stringify(body).slice(0, 260)}`);
  }
  return safeJson(res);
}

/**
 * Creates a Blocks link between two Jira issues (blockerKey blocks blockedKey).
 */
export async function createJiraBlockLink(blockerKey, blockedKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: { name: 'Blocks' },
      inwardIssue: { key: blockerKey },
      outwardIssue: { key: blockedKey },
    }),
  });
  if (!res.ok) {
    console.warn(`Issue link creation returned ${res.status} (${blockerKey} -> ${blockedKey})`);
  }
  return res.ok;
}

const GOVERNANCE_PROPERTY_KEY = 'shipgate-governance';

/**
 * Reads mirrored governance state (latest human decision + pending MCP proposal)
 * from the Jira issue property so multi-product Forge installations (Jira UI + rovo:mcp)
 * share governance state consistently.
 */
export async function fetchJiraGovernanceState(issueKey, { useAppAuth = false } = {}) {
  try {
    const client = getClient(useAppAuth);
    const res = await client.requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/${GOVERNANCE_PROPERTY_KEY}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const data = await safeJson(res);
    return data?.value && typeof data.value === 'object' ? data.value : null;
  } catch {
    return null;
  }
}

/**
 * Mirrors governance state onto the Jira issue property (uses existing write:jira-work scope).
 */
export async function saveJiraGovernanceState(issueKey, state, { useAppAuth = false } = {}) {
  try {
    const client = getClient(useAppAuth);
    const res = await client.requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/${GOVERNANCE_PROPERTY_KEY}`,
      {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(state || {}),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}
