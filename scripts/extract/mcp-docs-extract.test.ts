// Reads Teamdock's MCP tool catalogue from the source and writes it as JSON.
//
// This file is not run from this repository. scripts/generate.mjs exports a
// tenant-app revision to a temporary folder, copies this file into its tests/
// folder and runs it with that checkout's own vitest. It asks the server for its
// tool list exactly as a connection would get it (`listedTools`), so the schemas
// in docs/ are the ones the server sends, never copies made by hand.
//
// Nothing here talks to a database, a shop or the network: those modules are
// replaced by stubs, and the plan and the spec lookup are switched on and off to
// see which tools depend on them.
//
// `vi`, `it` and `expect` are vitest globals (the tenant-app config sets
// globals: true), so this file imports nothing from a package this repo lacks.

import { writeFileSync } from 'node:fs';

const h = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'mcp-docs-extract-secret-32-characters!';
  return { proposals: true, planRank: 3, specLookup: true };
});

vi.mock('../src/db', () => ({ default: { execute: vi.fn().mockResolvedValue([[], []]), query: vi.fn().mockResolvedValue([[], []]) } }));
vi.mock('../src/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../src/services/mcp/policy', async (orig) => ({ ...(await orig<object>()), proposalsOn: () => h.proposals }));
vi.mock('../src/services/currentPlan', async (orig) => ({
  ...(await orig<object>()),
  planAtLeastNow: (p: string) => h.planRank >= ({ starter: 1, growth: 2, pro: 3 } as Record<string, number>)[p]!,
}));
vi.mock('../src/services/agent/specLookup', async (orig) => ({ ...(await orig<object>()), specLookupAvailable: () => h.specLookup }));

import { listedTools, listedPrompts, instructions, SERVER_NAME, SERVER_VERSION, WORKSPACE_RESOURCE, ALWAYS_LOAD, type McpContext } from '../src/services/mcp/server';
import { TOOL_META, TOOLSETS, BULK_MAX, BULK_OUTWARD_MAX, TRIAL_APPROVALS } from '../src/services/mcp/toolMeta';
import { FOUR_EYES_TOOLS } from '../src/services/mcp/policy';
import { toolNeed, OWNER_TOOLS } from '../src/lib/permissions';
import { legacyPermissions } from './setup/legacyPermission';

type Scopes = Array<'read' | 'propose'>;
const ctx = (scopes: Scopes): McpContext => ({
  token: {
    id: 1, public_id: 'docs', wp_user_id: 1, name: 'docs', scopes, hide_customer_details: true,
    created_at: '', expires_at: '', last_used_at: null, revoked_at: null,
  } as McpContext['token'],
  user: { id: 1, name: '', roles: ['administrator'] },
  perms: legacyPermissions(['administrator']),
});

const names = (scopes: Scopes) => new Set(listedTools(ctx(scopes)).map(t => t.name));

it('writes the catalogue', () => {
  const out = process.env.MCP_DOCS_OUT;
  if (!out) throw new Error('MCP_DOCS_OUT is not set');

  // Everything: an administrator on Max, proposals on, the spec lookup set up.
  const full = listedTools(ctx(['read', 'propose']));
  const readOnly = names(['read']);
  h.planRank = 2; const onPro = names(['read', 'propose']); h.planRank = 3;
  h.specLookup = false; const noLookup = names(['read', 'propose']); h.specLookup = true;

  const tools = full.map(t => {
    const meta = TOOL_META[t.name];
    // approval_status reads, but exists only for a connection that may propose (as request_many does).
    const proposing = !readOnly.has(t.name);
    const write = proposing && t.annotations?.readOnlyHint !== true;
    const need = OWNER_TOOLS.has(t.name) ? null : toolNeed(t.name, write ? 'write' : 'read');
    return {
      name: t.name,
      title: t.title,
      description: t.description,
      toolset: meta?.toolset ?? 'core',
      reach: meta?.reach ?? 'read',
      kind: write ? 'propose' : 'read',
      only_when_proposing: proposing,
      bulk: !!meta?.bulk,
      destructive: !!meta?.destructive,
      four_eyes: FOUR_EYES_TOOLS.has(t.name),
      always_load: ALWAYS_LOAD.has(t.name),
      gating: {
        administrators_only: OWNER_TOOLS.has(t.name),
        areas: need?.grants ?? [],
        level: need?.level ?? null,
        max_only: !onPro.has(t.name),
        needs_spec_lookup: !noLookup.has(t.name),
      },
      annotations: t.annotations,
      inputSchema: t.inputSchema,
      outputSchema: t.outputSchema,
    };
  });

  const catalogue = {
    server: { name: SERVER_NAME, version: SERVER_VERSION },
    toolsets: TOOLSETS,
    limits: { bulk_max: BULK_MAX, bulk_outward_max: BULK_OUTWARD_MAX, trial_approvals: TRIAL_APPROVALS },
    instructions: {
      propose: instructions(ctx(['read', 'propose'])),
      read_only: instructions(ctx(['read'])),
    },
    resources: [{ uri: WORKSPACE_RESOURCE, name: 'workspace' }],
    prompts: listedPrompts(ctx(['read', 'propose'])),
    tools,
  };
  writeFileSync(out, JSON.stringify(catalogue, null, 2) + '\n');
  expect(tools.length).toBeGreaterThan(0);
});
