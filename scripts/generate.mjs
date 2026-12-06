#!/usr/bin/env node
// Builds the tool reference in docs/ and the tools table in README.md.
//
//   node scripts/generate.mjs --source ../teamdock-tenant-app [--ref origin/main]
//       1. exports <ref> of the tenant-app (src/, tests/setup/ and its configs) to a
//          temporary folder, with the checkout's node_modules linked in;
//       2. runs scripts/extract/mcp-docs-extract.test.ts there, which asks the MCP
//          server for its tool list and writes catalog/tools.json;
//       3. renders docs/ and the README table from that file.
//
//   node scripts/generate.mjs --render-only
//       only step 3, from the catalog/tools.json already in this repo.
//
// The checkout itself is never changed: no branch is switched and no file is
// written in it. It needs its dependencies installed (npm ci).
//
// Before anything is written, the catalogue is checked for what must not be
// published (see checkPublic below). A hit stops the run.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG = join(ROOT, 'catalog', 'tools.json');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}
const has = (name) => process.argv.includes(`--${name}`);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status ?? r.error})`);
}

// ── 1 + 2: extract ──────────────────────────────────────────────────────────

function extract(source, ref) {
  if (!existsSync(join(source, 'node_modules', 'vitest'))) throw new Error(`${source} has no node_modules/vitest: run npm ci there first`);
  const tmp = mkdtempSync(join(tmpdir(), 'teamdock-mcp-'));
  const link = join(tmp, 'node_modules');
  try {
    run('git', ['-C', source, 'archive', '-o', join(tmp, 'export.tar'), ref, 'src', 'tests/setup', 'package.json', 'tsconfig.json', 'vitest.config.ts']);
    // A relative archive path: GNU tar (Git Bash) reads "C:\…" as a remote host.
    run('tar', ['-xf', 'export.tar'], { cwd: tmp });
    symlinkSync(join(source, 'node_modules'), link, 'junction');
    copyFileSync(join(ROOT, 'scripts', 'extract', 'mcp-docs-extract.test.ts'), join(tmp, 'tests', 'mcp-docs-extract.test.ts'));
    run(process.execPath, [join(link, 'vitest', 'vitest.mjs'), 'run', 'tests/mcp-docs-extract.test.ts'], {
      cwd: tmp,
      env: { ...process.env, MCP_DOCS_OUT: join(tmp, 'tools.json') },
    });
    const rev = spawnSync('git', ['-C', source, 'log', '-1', '--format=%h %cs', ref], { encoding: 'utf8' }).stdout.trim();
    console.log(`extracted from ${ref} (${rev})`);
    return readFileSync(join(tmp, 'tools.json'), 'utf8');
  } finally {
    // Take the link away first, without following it: a recursive delete must never reach the checkout's node_modules.
    if (existsSync(link) || lstatSafe(link)) {
      try { unlinkSync(link); } catch { rmdirSync(link); }
    }
    if (lstatSafe(link)) throw new Error(`could not remove the link ${link}; remove it by hand before deleting ${tmp}`);
    rmSync(tmp, { recursive: true, force: true });
  }
}

function lstatSafe(p) {
  try { return lstatSync(p); } catch { return null; }
}

// ── What must not be published ──────────────────────────────────────────────
//
// Built in: workspace hostnames other than the example one, private and server
// addresses. Extra patterns (customer names, internal names) come from a file
// OUTSIDE this repo, so the list itself is never published: by default
// ~/.config/teamdock/mcp-docs-deny.txt, or --deny <file>. One pattern per line
// (a JavaScript regular expression, matched case-insensitively as a whole word);
// lines starting with # are comments. A line "pattern => replacement" replaces
// instead of stopping the run, with a warning: for an example word in a tool's
// text that should change at its source, until it has.

const BUILT_IN = [
  [/\b(?!yourcompany\b|www\b)[a-z0-9-]+\.teamdock\.ai\b/gi, 'a workspace hostname'],
  [/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, 'a private address'],
  [/\b91\.99\.\d{1,3}\.\d{1,3}\b/g, 'a server address'],
  [/\b(td_live|td_oat|td_ort|tdpk|ksm)_[A-Za-z0-9]{8,}/g, 'a token'],
];

function checkPublic(text) {
  const denyFile = arg('deny', join(homedir(), '.config', 'teamdock', 'mcp-docs-deny.txt'));
  const lines = existsSync(denyFile)
    ? readFileSync(denyFile, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    : [];
  if (!lines.length) console.warn(`note: no deny list at ${denyFile}; only the built-in checks ran`);
  const extra = [];
  for (const line of lines) {
    const [p, replacement] = line.split(/\s+=>\s+/);
    const re = new RegExp(`\\b(?:${p})\\b`, 'gi');
    if (replacement === undefined) { extra.push([re, 'a denied word (deny list)']); continue; }
    const n = (text.match(re) ?? []).length;
    if (n) {
      console.warn(`warning: replaced a denied word ${n}× with "${replacement}"; change it at the source`);
      text = text.replace(re, replacement);
    }
  }
  const hits = [];
  for (const [re, what] of [...BUILT_IN, ...extra]) {
    for (const m of text.matchAll(re)) {
      const at = text.lastIndexOf('"name": "', m.index);
      const tool = at === -1 ? '?' : text.slice(at + 9, text.indexOf('"', at + 9));
      hits.push(`  ${what}: "${m[0]}" (near "${tool}")`);
    }
  }
  if (hits.length) {
    throw new Error(`the catalogue holds text that must not be published:\n${[...new Set(hits)].join('\n')}\n` +
      'Change the wording at its source (the tenant-app), then generate again.');
  }
  return text;
}

// ── 3: render ───────────────────────────────────────────────────────────────

const SETS = {
  core: ['Core', 'Always part of a connection: where you are, what changed, how a request ended, and asking for many changes at once.'],
  sales: ['Sales', 'Orders, quotes, customers, coupons and reports.'],
  support: ['Support', 'Tickets, the shop\'s FAQ and mail the inbox skipped.'],
  catalog: ['Catalogue', 'Products, drafts, categories, attributes and labels.'],
  logistics: ['Logistics', 'Shipping, freight quotes, bookings, labels and returns.'],
  finance: ['Finance', 'Invoices, Peppol delivery and payments.'],
  team: ['Team', 'Tasks, agenda, departments, discussions and team chat.'],
  automations: ['Automations', 'Automations and the worker beans (Max).'],
  design: ['Website design', 'The hosted shop\'s design and pages. Administrators only.'],
};

const REACH = {
  read: 'Reads only.',
  inside: 'Changes Teamdock\'s own data or the shop\'s back office, invisible to customers. A workspace rule may let it run at once.',
  shop: 'Changes what the storefront shows, without mailing anyone or moving money. A rule may let it run at once only after a trial, within a cap.',
  outward: 'Reaches a customer or a third party, or moves money or goods. Always waits for a person; no rule can change that.',
};

const LEVEL = { view: 'View', edit: 'Edit', full: 'Full' };
const area = (a) => a.charAt(0).toUpperCase() + a.slice(1).replace(/_/g, ' ');

function gate(t) {
  const g = t.gating;
  const parts = [];
  if (g.administrators_only) parts.push('administrators only');
  else if (g.areas.length) parts.push(`${LEVEL[g.level] ?? g.level} on ${g.areas.map(area).join(' or ')}`);
  else parts.push('any role with the assistant area');
  if (g.max_only) parts.push('Max plan');
  if (g.needs_spec_lookup) parts.push('needs the spec lookup');
  return parts.join('; ');
}

const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
// The first sentence, for the README table: not cut at "e.g." or "i.e.", and never longer than 220 characters.
const firstSentence = (s) => {
  const text = String(s);
  for (const m of text.matchAll(/[.!?](?=\s+[A-Z("'`[]|\s*$)/g)) {
    if (/\b(e\.g|i\.e|etc|vs)$/i.test(text.slice(0, m.index))) continue;
    const out = text.slice(0, m.index + 1).trim();
    return out.length > 220 ? `${out.slice(0, 217).replace(/\s+\S*$/, '')}…` : out;
  }
  return text.length > 220 ? `${text.slice(0, 217).replace(/\s+\S*$/, '')}…` : text;
};

function toolSection(t) {
  const lines = [`### \`${t.name}\``, ''];
  lines.push(`**${t.title}** · ${t.kind === 'read' ? 'reads' : `proposes a change (${t.reach})`} · toolset \`${t.toolset}\``, '');
  lines.push(t.description, '');
  const facts = [`- **Who:** ${gate(t)}.`, `- **Effect:** ${REACH[t.reach]}`];
  if (t.only_when_proposing && t.kind === 'read') facts.push('- **Listed:** only for a connection that may propose changes.');
  if (t.four_eyes) facts.push('- **Four eyes:** when the workspace switches it on, someone other than the requester must approve.');
  if (t.bulk) facts.push('- **Many at once:** can be asked for many things in one request with `request_many`.');
  if (t.destructive) facts.push('- **Destructive:** deletes, cancels or removes something.');
  if (t.always_load) facts.push('- **Always loaded:** marked `anthropic/alwaysLoad`, so a client with tool search loads it at once.');
  lines.push(...facts, '');
  lines.push('<details><summary>Input schema</summary>', '', '```json', JSON.stringify(t.inputSchema, null, 2), '```', '', '</details>', '');
  if (t.outputSchema) lines.push('<details><summary>Output schema</summary>', '', '```json', JSON.stringify(t.outputSchema, null, 2), '```', '', '</details>', '');
  return lines.join('\n');
}

const HEADER = '<!-- Generated by scripts/generate.mjs from catalog/tools.json. Do not edit by hand. -->\n';

function render(cat) {
  const bySet = new Map(cat.toolsets.map(s => [s, []]));
  for (const t of cat.tools) bySet.get(t.toolset)?.push(t) ?? bySet.set(t.toolset, [t]);

  mkdirSync(join(ROOT, 'docs', 'tools'), { recursive: true });
  const index = [HEADER, '# Tool reference', '',
    `Teamdock's MCP server (\`${cat.server.name}\` ${cat.server.version}) offers ${cat.tools.length} tools in ${bySet.size} toolsets. ` +
    'A connection gets the toolsets chosen when it was made, and within those only the tools its person\'s role allows. ' +
    `\`core\` is always included. ${cat.tools.filter(t => t.kind === 'propose').length} tools propose a change: ` +
    'they only appear when the connection may propose changes, and a call creates a request a person approves in Teamdock.', '',
    '| Toolset | Tools | Read | Propose |', '|---|---:|---:|---:|'];
  for (const [set, tools] of bySet) {
    if (!tools.length) continue;
    const [title, blurb] = SETS[set] ?? [set, ''];
    writeFileSync(join(ROOT, 'docs', 'tools', `${set}.md`), [HEADER, `# ${title} (\`${set}\`)`, '', blurb, '',
      '| Tool | Kind | Who |', '|---|---|---|',
      ...tools.map(t => `| [\`${t.name}\`](#${t.name}) | ${t.kind} | ${esc(gate(t))} |`), '',
      ...tools.map(toolSection)].join('\n'));
    index.push(`| [${title}](tools/${set}.md) | ${tools.length} | ${tools.filter(t => t.kind === 'read').length} | ${tools.filter(t => t.kind === 'propose').length} |`);
  }
  index.push('', '## Prompts', '', 'Each prompt is listed only when the connection has every tool it names.', '');
  for (const p of cat.prompts) {
    index.push(`- **\`${p.name}\`**: ${p.description}`);
    for (const a of p.arguments ?? []) index.push(`  - \`${a.name}\`${a.required ? ' (required)' : ''}: ${a.description}`);
  }
  index.push('', '## Resources', '', ...cat.resources.map(r => `- \`${r.uri}\`: the same profile as \`get_workspace\`.`));
  index.push('', '## What the server tells the assistant', '',
    'The server sends these instructions when a client connects. A connection that may propose changes gets:', '',
    '```text', cat.instructions.propose, '```', '', 'A read-only connection gets:', '', '```text', cat.instructions.read_only, '```', '');
  writeFileSync(join(ROOT, 'docs', 'tools.md'), index.join('\n'));

  // The README table, between its markers.
  const readmePath = join(ROOT, 'README.md');
  const readme = readFileSync(readmePath, 'utf8');
  const table = ['<!-- tools:start (generated by scripts/generate.mjs) -->', '',
    '| Tool | Toolset | Kind | What it does |', '|---|---|---|---|',
    ...[...bySet.values()].flat().map(t => `| [\`${t.name}\`](docs/tools/${t.toolset}.md#${t.name}) | ${t.toolset} | ${t.kind} | ${esc(firstSentence(t.description))} |`),
    '', '<!-- tools:end -->'].join('\n');
  const next = readme.replace(/<!-- tools:start[\s\S]*?<!-- tools:end -->/, table);
  if (next === readme && !readme.includes('<!-- tools:start')) throw new Error('README.md has no <!-- tools:start --> marker');
  writeFileSync(readmePath, next);
  console.log(`wrote ${cat.tools.length} tools in ${[...bySet.values()].filter(x => x.length).length} toolsets`);
}

// ── main ────────────────────────────────────────────────────────────────────

// The check runs before anything is written here, so a catalogue that fails it never lands in the repo.
const text = has('render-only')
  ? readFileSync(CATALOG, 'utf8')
  : extract(resolve(arg('source', join(ROOT, '..', 'teamdock-tenant-app'))), arg('ref', 'origin/main'));
const published = checkPublic(text);
mkdirSync(dirname(CATALOG), { recursive: true });
writeFileSync(CATALOG, published);
render(JSON.parse(published));
