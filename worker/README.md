# Webhook relay (optional)

**You do not need this.** The Action is started by a flow such as FaultTriage, or by hand (see [docs/SETUP.md](../docs/SETUP.md)).

This Cloudflare Worker is for one case: starting runs straight from an Orchestrator `job.faulted` webhook, with no flow in between. Orchestrator cannot call GitHub itself, because it cannot set the `Authorization` header GitHub requires. The Worker verifies the webhook's signature, drops repeated faults, maps the process to its GitHub repo and sends a `repository_dispatch`. The Action then asks Jev what to do, so the project repo also needs `TYPESAFE_API_KEY`.

In a fork, set `PROCESS_REPO_MAP` and `ORCHESTRATOR_BASE_URL` in `wrangler.jsonc`.

## 1. Deploy the Worker

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create DEDUPE          # paste the id into wrangler.jsonc
mkdir -p ../.local                               # gitignored, so it does not exist in a fresh clone
openssl rand -hex 32 > ../.local/webhook-secret  # keep this file private
npx wrangler secret put UIPATH_WEBHOOK_SECRET    # paste the same value
npx wrangler secret put GITHUB_DISPATCH_TOKEN    # fine-grained PAT, see below
npx wrangler deploy
curl https://uipath-autofix.<you>.workers.dev/health   # {"ok":true}
```

- **`GITHUB_DISPATCH_TOKEN`** is a fine-grained PAT with **Repository access** limited to the UiPath project repos, and **Permissions → Contents: Read and write**, which `repository_dispatch` requires. Nothing else.
- **`PROCESS_REPO_MAP`** maps the Orchestrator process (`Release.ProcessKey`) to `owner/repo`. Faults from unmapped processes are acknowledged and ignored.
- **`ORCHESTRATOR_BASE_URL`** (optional) enables job deep links in PRs and issues, for example `https://cloud.uipath.com/<org>/<tenant>/orchestrator_`.

## 2. Create the Orchestrator webhook

Run this yourself. It takes the secret, so don't paste the secret into chat:

```bash
uip or webhooks create "Jev Autofix" \
  --url "https://uipath-autofix.<you>.workers.dev/uipath/webhook" \
  --events "job.faulted" \
  --secret "$(cat .local/webhook-secret)" --output json
```

On Automation Cloud (verified on the staging cloud, 2026-11-23), Orchestrator signs deliveries in base64, and the Worker reads `Job.Key`, `Job.Info` and `Job.Release.ProcessKey`. `Job.Info` arrives as one line whose head and tail differ from what `uip or jobs get` returns, so the fault signature hashes only the exception line and the workflow frames.

**Optional: confirm the payload shape** on another Orchestrator version or an Automation Suite install:
1. Set `"LOG_PAYLOAD_SHAPE": "true"` in `wrangler.jsonc`, redeploy, and run `npx wrangler tail`.
2. Send a test delivery with `uip or webhooks ping <webhook-key>`, then make a test job fault.
3. Read the logged shape. It lists the payload's keys with value types and no values, and it should include `Job.Key`, `Job.Info` and `Job.Release.ProcessKey`. It also says how the `x-uipath-signature` header is encoded. The Worker accepts hex or base64, with or without `sha256=`, and a rejected delivery logs the encoding it saw.
4. Set `LOG_PAYLOAD_SHAPE` back to `"false"`.

## Limits

Identical faults (same process and normalized error) are sent at most once per `DEDUPE_TTL_SECONDS`, which defaults to 1 hour.
