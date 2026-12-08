# AI backend

`lib/ai.js` holds the prompts, schemas and output checks. A backend reaches
the model:

| Setting | Backend | Models (default) |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | Claude Code CLI, `claude -p` (`lib/ai-cli.js`), billed to a Claude subscription. The API is never used | `haiku`, assistant `sonnet` |
| only `ANTHROPIC_API_KEY` | Anthropic API (`lib/ai-api.js`) | `claude-haiku-4-5`, assistant `claude-opus-4-8` |
| neither | AI features absent | |

`AI_MODEL` and `AI_ASSISTANT_MODEL` override the models; `AI_BACKEND=api|cli`
forces a path.

Setup: run `claude setup-token` on a machine with Claude Code, put the result
in `.env` as `CLAUDE_CODE_OAUTH_TOKEN`, and recreate the container
(`docker compose up -d`; a restart does not re-read `.env`). The boot log
says `[ai] backend: ...`; the owner can read `GET /api/admin/ai` (backend,
models, back-off state, last error).

## What uses it

For You (twice a day and "Save & refresh"), themed rails (twice a week),
Tonight (nightly), EPG title cleaning, natural-language search (cached per
query), `/api/assistant`, and Ask Khouch and "Worth it?" (batch model;
[DISCOVER](DISCOVER.md)).

## Lock-down

Prompts contain untrusted text: provider titles, programme guide, viewer
queries.

- No tools: `--tools ""` plus `--disallowedTools` for every built-in
  (`--allowedTools` does not deny). No MCP servers, settings, hooks, plugins
  or CLAUDE.md. A run whose init event lists any other tool is killed.
- Claude Code expands `@/some/path` in a prompt into the file's contents,
  even with no tools. `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` turns that off, and
  `@` is also swapped for a look-alike before anything reaches the CLI.
- The assistant's tools run in the server. The model returns a JSON list of
  calls; names and inputs are checked, and the same executors as the API path
  apply the profile's certificate and language filters.
- Environment is built from scratch (no panel, app or Home Assistant
  secrets), throwaway HOME and working directory, uid 10001 in the container.
  The server removes both AI credentials from its own `process.env` so other
  child processes never see them.
- Prompt on stdin; input, output and time are bounded.

## Quota and failures

At most two processes, one of them for background work, niced. Hourly caps:
90 search translations, 60 assistant conversations, 60 Ask questions, 80
"Worth it?" notes (the last two also have daily caps, see DISCOVER). EPG title cleaning runs
at most once a day. An auth failure pauses the AI features for an hour, a
usage limit until its reset time; search falls back to plain matching, rails
keep their last build and the assistant apologises. Reasons are logged with
the `[ai]` prefix.

## Latency

Starting the CLI costs about 0.4 s and 200 MB of memory. Search waits for one
model call (10 s ceiling). The assistant keeps one process for the whole
conversation, one model call per step.

## Upgrading the CLI

The version and checksums are pinned in the `Dockerfile`. After a bump, run
the check against the real binary (no credential, no model calls):

```sh
docker build -t khouch-check .
docker run --rm --network none -v "$PWD/scripts:/app/scripts:ro" khouch-check node scripts/check-claude-cli.js
```

## Licence

The CLI is Anthropic's proprietary software, fetched from Anthropic when the
image is built. Keep an image that contains it private.

## Removing the API path

Delete `lib/ai-api.js`, its branch in `selectBackend` (`lib/ai.js`), the
schema warm-up in `server.js` and the `@anthropic-ai/sdk` dependency.
