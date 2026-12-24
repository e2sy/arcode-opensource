# Usage Limits

The egress bridge counts every prompt the renderer sends to the engine and
can refuse prompts once a local budget runs out. State lives in
`arcode-usage.json` next to `arcode-egress.json`; configuration lives under
`usage` inside `arcode-egress.json`. Everything is local — no network calls,
no account state.

## Routes

Both `/_arcodeapp/usage*` and `/_olliecode/usage*` resolve to the same
handlers.

| Route | Method | Purpose |
| --- | --- | --- |
| `/usage` | GET | Current summary, limits, per-session usage. `?session=<id>` adds that session's counters. |
| `/usage/config` | POST | Patch `usage` config keys; body is `{config:{usage:{...}}}` or `{usage:{...}}`. |
| `/usage/reset` | POST | Clear today's counters and per-session tallies. |

`GET /_arcodeapp/usage` answers:

```json
{
  "ok": true,
  "config": { "usage": { "enabled": true, "dailyRequestLimit": 100, "dailyTokenLimit": 0, "perSessionLimit": 0, "resetHour": 0, "warnRatio": 0.8 } },
  "state": {
    "enabled": true, "day": "2026-12-24",
    "requests": 12, "tokens": 480, "blocked": 1,
    "remaining": { "requests": 88, "tokens": null },
    "ratio": 0.12, "warn": false, "exceeded": false,
    "sessions": { "ses_a": { "requests": 3, "tokens": 120 } },
    "recent": [ { "ts": 1790000000000, "session": "ses_a", "model": "unknown", "tokens": 4, "chars": 13, "outcome": "allowed" } ]
  },
  "session": null,
  "sessionLimit": null
}
```

## Config keys

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Gate on/off. Off = count nothing, block nothing. |
| `dailyRequestLimit` | `0` | Max prompt POSTs per day; `0` = unlimited. |
| `dailyTokenLimit` | `0` | Max estimated tokens per day; `0` = unlimited. |
| `perSessionLimit` | `0` | Max prompt POSTs per session per day; `0` = unlimited. |
| `resetHour` | `0` | Local hour (0–23) when the day key rolls over. |
| `warnRatio` | `0.8` | Fraction of the tightest limit that flips `state.warn` on. |

Tokens are estimated locally from the prompt text: `ceil(text.length / 4)`,
minimum 1. The estimate drives the daily token budget and the ledger only; it
is not billing.

## Gate

In engine mode the gate covers `POST /api/session/<id>/prompt`. In standalone
upstream mode (`--upstream` or `/p/<profile>`) it covers the provider calls
themselves: `POST …/chat/completions`, `…/completions`, `…/responses`,
`…/messages`, `:generateContent` and `:streamGenerateContent`. The gate runs
before the request is proxied:

- allowed → counters increment, request is proxied unchanged
- blocked → HTTP 429 with `{ "error": "usage limit reached", "code": "usage_limit", "limit": "daily-requests" | "daily-tokens" | "session-requests", "session": "<id>", "usage": { ...summary } }`

Upstream prompts take the session id from the `x-arcode-session` header or a
`session_id` / `conversation_id` body field, falling back to `upstream`. The
model is the body's `model` field when present. The token estimate reads the
`messages`, `input`, `system`, `prompt` or `contents` text. Bodies over 16 MB
are refused with HTTP 413 `usage_body_limit` before the ledger is touched.

`blocked` counts refused prompts. `recent` keeps the last 50 decisions.
A new local day at `resetHour` replaces the ledger with fresh counters on the
next request or route call.

## Testing

`node scripts/test-egress-bridge.mjs` covers the gate end to end: daily cap
returning 429, per-session cap isolation, summary shape, ledger file, and
pass-through when disabled.
