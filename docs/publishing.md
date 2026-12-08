# Publishing to the Official MCP Registry

`server.json` in this repository is Teamdock's entry for the
[Official MCP Registry](https://registry.modelcontextprotocol.io). PulseMCP and Glama
read that registry, so one entry there reaches them too. Nothing here has been published
yet.

Read on 2026-12-06 from the registry's own docs
(`github.com/modelcontextprotocol/registry`, `docs/modelcontextprotocol-io/`:
quickstart, authentication, remote-servers). The registry is in preview and may change.

## What the entry says

- **Name** `ai.teamdock/teamdock`. A name under `ai.teamdock/` needs proof that we control
  `teamdock.ai` (below).
- **Version** `1.3.0`, the server's own version (`SERVER_VERSION` in the tenant-app). Every
  publish needs a version that was not published before: bump it with the server.
- **One remote**, `streamable-http`, at `https://{company}.teamdock.ai/mcp`. The registry
  allows variables in a remote URL, also in the host name; a client asks the person for
  `company` and fills it in. Sign-in is not declared in `server.json`: clients find the
  OAuth server from `/mcp` itself. The registry does not check that the URL answers, only
  that the name's domain is ours. A workspace on its own domain cannot be expressed here; the
  README says it also works.
- **No packages**: Teamdock is not installed, it is reached.
- **Description** at most 100 characters (the registry's limit; ours is 99).
- Checked on 2026-12-06: `POST https://registry.modelcontextprotocol.io/v0.1/validate` answered
  `{"valid":true,"issues":[]}` for this `server.json`.

A second entry, `server-central.json` (`ai.teamdock/start`, version `1.0.0`), is the server
for everybody at `https://teamdock.ai/mcp` (`SERVER_INFO` in `teamdock-front-end`,
`src/lib/server/mcp/server.ts`). The same domain proof covers it; publish it with
`mcp-publisher publish server-central.json` after `server.json`. Validated on 2026-12-06.

## Steps

### 1. Make the key (once, on your own machine)

Needs OpenSSL 3 (macOS's LibreSSL fails with "Algorithm Ed25519 not found").

```sh
openssl genpkey -algorithm Ed25519 -out key.pem
PUBLIC_KEY="$(openssl pkey -in key.pem -pubout -outform DER | tail -c 32 | base64)"
echo "v=MCPv1; k=ed25519; p=${PUBLIC_KEY}"
```

Keep `key.pem` in the password manager, never in a repository (`.gitignore` here refuses
`*.pem`). The printed line is public.

### 2. Prove the domain: one of two ways

**a) A file on teamdock.ai.** `https://teamdock.ai/.well-known/mcp-registry-auth` must
answer `200` with the line from step 1 as plain text. The registry fetches it with
`Accept: text/plain` and `User-Agent: mcp-registry/1.0`, follows **no** redirect, gives up
after 15 seconds and refuses an HTML answer. In `teamdock-front-end` that is a static file,
`static/.well-known/mcp-registry-auth` (adapter-node serves `.well-known/`; the vhost passes
it to node without a redirect). After the deploy:

```sh
curl -sS -o - -w '\n%{http_code}\n' -H 'Accept: text/plain' -A 'mcp-registry/1.0' \
  https://teamdock.ai/.well-known/mcp-registry-auth
```

**b) A DNS TXT record** at the apex of `teamdock.ai` with the same line. No code change;
log in with `mcp-publisher login dns --domain teamdock.ai` instead of `http` below.

### 3. Install the publisher

```sh
brew install mcp-publisher
```

Or the release binary from
`https://github.com/modelcontextprotocol/registry/releases/latest` (Windows:
`mcp-publisher_windows_amd64.tar.gz`). Check with `mcp-publisher --help`.

### 4. Log in, check, publish

From this repository's folder:

```sh
MCP_PRIVATE_KEY="$(openssl pkey -in key.pem -noout -text | sed -n '/priv:/,/pub:/p' | sed '1d;$d' | tr -d ' :\n')" \
  mcp-publisher login http --domain teamdock.ai
mcp-publisher validate server.json
mcp-publisher publish server.json
```

The environment variable keeps the key off the command line. The first run prints
`Expected proof record:`, which must match the hosted line; a 401 "token exchange failed"
means the registry could not fetch it. Then look it up:

```sh
curl -s 'https://registry.modelcontextprotocol.io/v0.1/servers?search=ai.teamdock'
```

### Afterwards

- Make this repository public **before** publishing, or take `repository` out of
  `server.json`: it should lead somewhere.
- A new server version: regenerate the docs (`node scripts/generate.mjs`), bump `version`
  in `server.json`, publish again.
- To rotate the key: publish both lines, switch, then remove the old one.
