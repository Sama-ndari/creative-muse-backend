# Creative Muse Backend

Lightweight Vercel serverless API that proxies AI prompts to [OpenRouter](https://openrouter.ai) and OpenAI.

## How it works

```
Velora, Console (apps)  --->  /api/get-muse          --->  OpenRouter  --->  free models
Portfolio (browser)     --->  /api/me-chat           --->  OpenAI      --->  gpt-4o-mini
Server-side callers     --->  /api/get-muse-premium  --->  OpenAI      --->  GPT-4o family
Monitoring              --->  /api/health            --->  model catalogue check
```

### Who may call what

| Endpoint | Caller | How it is protected |
|----------|--------|---------------------|
| `/api/get-muse` | Velora, Console | Open — these ship to users and cannot hold a secret. Per-IP quota: **20/min** |
| `/api/me-chat` | Portfolio, in a browser | `Origin` allow-list + per-IP quota: **6/min, 150/day** |
| `/api/get-muse-premium` | Server-side only | `X-Premium-Key`. Never put this key in a browser or an app |
| `/api/health` | Anyone | Read-only, costs no AI quota |

**Never ship `PREMIUM_API_KEY` to a browser or a mobile app.** Anything a client sends is readable by whoever runs that client, and this key unlocks paid GPT-4o calls on your own billing.

### Free model fallback

`/api/get-muse` walks `FREE_MODELS` in order until one answers, three rounds at
most, inside a 24 s budget.

Free slugs get retired without notice and OpenRouter answers 404 for a dead one
instantly, so a stale list silently shrinks the chain. Check
`/api/health` before touching `api/_shared/models.js`.

## API

### `POST /api/get-muse`

**Request:**

```json
{ "prompt": "Write a professional notification in FR/EN/SW..." }
```

Add `"format": "json"` to get only the JSON object back, with any surrounding
prose stripped server-side.

**Response (200):**

```json
{ "muse": "AI-generated text", "model": "google/gemma-4-26b-a4b-it:free", "truncated": false }
```

`truncated` is true when the prompt was longer than `MAX_PROMPT_LENGTH` and the
server cut it — the model then answered on a partial context.

**Errors:**

| Status | Meaning |
|--------|---------|
| 400 | Invalid or empty prompt |
| 405 | Wrong HTTP method — **GET is refused**, it used to spend quota for free |
| 429 | Per-IP quota exceeded; see `Retry-After` |
| 500 | Server misconfiguration (missing API key) |
| 503 | All models temporarily unavailable; see `Retry-After` |

### `POST /api/get-muse-premium`

Same request shape as the free endpoint, but routes through the **OpenAI API** directly for higher-quality responses.

**Required header:**

```
X-Premium-Key: your-secret-premium-key
```

**Request:**

```json
{
  "prompt": "Write a professional notification in FR/EN/SW...",
  "model": "gpt-4o"
}
```

`model` is optional. If omitted, the server uses `OPENAI_MODEL` (default `gpt-4o-mini`). Only models in the server allowlist are accepted.

**Response (200):**

```json
{ "muse": "AI-generated text", "model": "gpt-4o-mini", "tier": "premium" }
```

**Errors:**

| Status | Meaning |
|--------|---------|
| 400 | Invalid prompt, empty prompt, or disallowed `model` |
| 401 | Missing or invalid `X-Premium-Key` |
| 405 | Wrong HTTP method |
| 500 | Server misconfiguration (missing `OPENAI_API_KEY` or `PREMIUM_API_KEY`) |
| 502 | OpenAI returned an error |
| 503 | Service temporarily unavailable after retries |

### `GET /api/get-muse-premium`

Returns a random creative idea using the default prompt and default premium model (`OPENAI_MODEL`).

### `POST /api/me-chat`

Personal AI clone chat (multi-turn, RAG context), called from the portfolio.

Answers only questions about the person in the knowledge base (career, projects, skills, personality). Off-topic requests (general coding help, homework, unrelated topics) get a polite refusal and a contact redirect.

**Auth:** none. A browser cannot keep a secret, so the request is accepted
only when its `Origin` is in `ALLOWED_ORIGINS` and the caller is under quota.

**Request:**

```json
{
  "message": "What is Ijwi ry'Ikirundi AI?",
  "history": [
    { "role": "user", "content": "Hello" },
    { "role": "assistant", "content": "Hi! ..." }
  ]
}
```

**Response (200):**

```json
{ "reply": "...", "model": "gpt-4o-mini" }
```

**Errors:**

| Status | Meaning |
|--------|---------|
| 400 | Invalid message or history |
| 403 | `Origin` missing or not allow-listed |
| 405 | Wrong HTTP method |
| 429 | Per-IP quota exceeded |
| 500 | Server misconfiguration |
| 502 | OpenAI returned an error |

Knowledge base: edit `api/_shared/me-knowledge.js` by hand (sections + `CUSTOM` block).

**Env:** `OPENAI_API_KEY`, `ALLOWED_ORIGINS`.

### `GET /api/health`

Compares `FREE_MODELS` to the live OpenRouter catalogue. Costs no AI quota, so
it is safe to poll from an uptime monitor.

```json
{
  "ok": false,
  "alive": 4,
  "configured": 5,
  "keys": { "openrouter": true, "openai": true, "premium": true },
  "models": [{ "id": "google/gemma-4-26b-a4b-it:free", "alive": true }]
}
```

Returns **503** as soon as one configured model has disappeared. That is the
alarm that was missing when four of five slugs died unnoticed.

## Setup

### 1. Clone

```bash
git clone git@github.com:Sama-ndari/creative-muse-backend.git
cd creative-muse-backend
npm install
```

### 2. Environment

Get a free API key at [openrouter.ai/keys](https://openrouter.ai/keys).

Set it in Vercel: **Project Settings > Environment Variables**

```
OPENROUTER_API_KEY=sk-or-v1-xxxx
OPENAI_API_KEY=sk-xxxx
PREMIUM_API_KEY=your-secret-premium-key
ALLOWED_ORIGINS=https://samandari.dev,https://www.samandari.dev
```

Optional:

```
OPENAI_MODEL=gpt-4o
OPENAI_ALLOWED_MODELS=gpt-4o-mini,gpt-4o,gpt-4.1-mini,gpt-4.1

# Shared rate-limit store. Without these the quota falls back to a counter
# local to one serverless instance, which only stops casual abuse.
UPSTASH_REDIS_REST_URL=https://xxxx.upstash.io
UPSTASH_REDIS_REST_TOKEN=xxxx
```

### 3. Deploy

```bash
npx vercel --prod
```

Or push to GitHub with Vercel Git integration enabled.

### 4. Test

```bash
curl -X POST https://creative-muse-backend.vercel.app/api/get-muse \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Say hello in French and English as JSON"}'

curl -X POST https://creative-muse-backend.vercel.app/api/get-muse-premium \
  -H "Content-Type: application/json" \
  -H "X-Premium-Key: your-secret-premium-key" \
  -d '{"prompt": "Say hello in French and English as JSON", "model": "gpt-4o"}'

curl -X POST https://creative-muse-backend.vercel.app/api/me-chat \
  -H "Content-Type: application/json" \
  -H "Origin: https://samandari.dev" \
  -d '{"message": "What is Ijwi ry'\''Ikirundi AI?", "history": []}'

curl https://creative-muse-backend.vercel.app/api/health
```

### 5. Unit tests

```bash
npm test     # pure helpers only — no network, no AI spend
npm run check
```

## Configuration

| File | Constant | Default | Purpose |
|------|----------|---------|---------|
| `api/_shared/models.js` | `FREE_MODELS` | 5 free models | Ordered fallback list — verify with `/api/health` |
| `api/get-muse.js` | `FETCH_TIMEOUT_MS` | 18s | Per-model timeout |
| `api/get-muse.js` | `TOTAL_BUDGET_MS` | 26s | Hard stop, below the 30s client timeouts |
| `api/get-muse.js` | `RATE_LIMIT` | 20/min per IP | Quota for the open endpoint |
| `api/me-chat.js` | `RATE_LIMIT` | 15/min per IP | Quota for the browser endpoint |
| `api/get-muse-premium.js` | `OPENAI_MODEL` | `gpt-4o-mini` | Default model when client omits `model` |
| `api/get-muse-premium.js` | `OPENAI_ALLOWED_MODELS` | `gpt-4o-mini` | Allowlist for client `model` override — widen deliberately |
| `api/_shared/me-chat-utils.js` | `ME_CHAT_MODEL` | `gpt-4o-mini` | Public chat model, separate from the premium default |
| `api/_shared/me-chat-utils.js` | `ME_CHAT_MAX_TOKENS` | 500 | Answer cap on the public chat |
| `api/_shared/me-chat-utils.js` | `MAX_HISTORY_TURNS` | 6 | Turns re-sent on every message |
| `api/_shared/me-chat-utils.js` | `MAX_MESSAGE_LENGTH` | 1200 | Per-message cap |
| `api/get-muse-premium.js` | `PREMIUM_MAX_TOKENS` | 1200 | Max response tokens, paid tier |
| `api/get-muse-premium.js` | `TOTAL_BUDGET_MS` | 50s | Hard stop, below Vercel's `maxDuration` |
| `api/_shared/muse-utils.js` | `MAX_PROMPT_LENGTH` | 8000 | Input cut-off; reported as `truncated` |
| `api/_shared/muse-utils.js` | `MAX_TOKENS` | 2000 | Max response tokens, free tier (`FREE_MAX_TOKENS`) |
| `api/_shared/muse-utils.js` | `TEMPERATURE` | 0.7 | Creativity level (0-2) |

## Project structure

```
api/
  _shared/
    chat-client.js        # One chat-completion call, shared by every endpoint
    models.js             # Free model chain + OpenRouter endpoints
    muse-utils.js         # Prompt parsing, CORS, JSON extraction, premium key
    rate-limit.js         # Per-IP quota (Upstash, or per-instance fallback)
    me-chat-utils.js      # Personal AI chat helpers
    me-knowledge.js       # Personal AI knowledge (edit by hand)
  get-muse.js             # Free tier (OpenRouter), open + throttled
  get-muse-premium.js     # Premium tier (OpenAI), key-protected
  me-chat.js              # Portfolio chat, Origin-protected
  health.js               # Model catalogue check
test/                     # node:test suites for the pure helpers
.env.example              # Required env vars
package.json              # Dependencies and scripts
vercel.json               # Routing config
```
