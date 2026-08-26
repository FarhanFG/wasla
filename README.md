## Waslaa — Core Speech Engine & Streaming API

Real-time transcription service using **Next.js (Node runtime)** + **Deepgram Nova-3**.

### Features (matches your spec)

- **Protocols**: REST + WebSocket (session lifecycle + audio streaming)
- **Audio**: 16 kHz, mono, PCM16LE (`pcm_s16le`)
- **Streaming**: partial + final transcript events
- **Segments**: timestamped segments (`startMs`, `endMs`)
- **Punctuation**: basic final punctuation pass
- **Language**: Portuguese (`pt-BR`)
- **Security**: API-key auth (`x-api-key` or `Authorization: Bearer ...`)

### Environment

- `DEEPGRAM_API_KEY` (required)
- `WASLA_API_KEY` (recommended; if omitted, the server falls back to `DEEPGRAM_API_KEY` for auth)

### Run

```bash
npm run dev
```

Service runs on `http://localhost:3000`.

### Test UI

Open `http://localhost:3000/test` to create a session, stream microphone audio, and view partial/final transcripts.

### REST API

All REST endpoints require `x-api-key`.

- **Health**
  - `GET /api/health`
- **Create session**
  - `POST /api/sessions`
  - body (optional): `{ "sampleRate": 16000 }`
- **Get session**
  - `GET /api/sessions/:id`
- **Finalize session**
  - `DELETE /api/sessions/:id`

### WebSocket streaming

Connect:

- `WS /api/stream?sessionId=<id>`
- Include `x-api-key` (or `Authorization: Bearer ...`) in the WS upgrade headers.

Browser note: browsers can’t send arbitrary headers on WebSocket upgrades. The `/test` UI sends the API key via `Sec-WebSocket-Protocol` (e.g. `["wasla", "<apiKey>"]`), which the server accepts.

Client → Server messages:

```json
{ "type": "audio", "data": "<base64 PCM16LE bytes>" }
```

```json
{ "type": "stop" }
```

Server → Client messages:

```json
{ "type": "ready", "sessionId": "...", "audio": { "sampleRateHz": 16000, "channels": 1, "encoding": "pcm_s16le" } }
```

```json
{ "type": "partial", "sessionId": "...", "text": "…", "segments": [ { "index": 0, "startMs": 0, "endMs": 780, "text": "…", "isFinal": false } ] }
```

```json
{ "type": "final", "sessionId": "...", "text": "…", "segments": [ ... ] }
```

### Demo client

There’s a simple demo at `scripts/demo-client.mjs` (expects a PCM16LE file).
