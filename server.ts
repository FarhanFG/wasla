import "dotenv/config";

import http from "node:http";
import url from "node:url";
import next from "next";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

import { isAuthorizedUpgrade } from "./src/lib/auth";
import { requireDeepgramKey } from "./src/lib/deepgram";
import {
  appendAudioPcm16le,
  createSessionWithId,
  finalizeSession,
  getSession,
  maybeTranscribeNextSegment
} from "./src/lib/sessions";

const dev = process.env.NODE_ENV !== "production";
const port = parseInt(process.env.PORT || "3000", 10);
const hostname = process.env.HOSTNAME || "0.0.0.0";

// In dev, passing hostname/port into next() can lead to stale file lookups
// with a custom server. Let Next manage its own dev internals.
const app = next({ dev });
const handle = app.getRequestHandler();

const wss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => {
    if (protocols.has("wasla")) return "wasla";
    const first = protocols.values().next().value;
    return first || false;
  }
});

function sendJson(ws: WebSocket, obj: unknown) {
  ws.send(JSON.stringify(obj));
}

function safeClose(ws: WebSocket, code: number, reason: string) {
  try {
    ws.close(code, reason);
  } catch {
    // ignore
  }
}

wss.on(
  "connection",
  (ws: WebSocket, _request: http.IncomingMessage, meta: { sessionId: string }) => {
    const { sessionId } = meta;
    // In dev, Next route handlers may run in a separate worker; ensure the WS side
    // always has a session object for the provided sessionId.
    const session = getSession(sessionId) || createSessionWithId(sessionId);

    try {
      requireDeepgramKey();
    } catch (e) {
      sendJson(ws, {
        type: "error",
        error: e instanceof Error ? e.message : String(e)
      });
      return safeClose(ws, 1011, "STT not configured");
    }

    sendJson(ws, {
      type: "ready",
      sessionId,
      audio: { sampleRateHz: session.sampleRate, channels: 1, encoding: "pcm_s16le" }
    });

  ws.on("message", async (data: RawData) => {
    let msg: any;
    try {
      msg = JSON.parse(data.toString("utf8"));
    } catch {
      return sendJson(ws, { type: "error", error: "Invalid JSON message" });
    }

    if (msg?.type === "audio") {
      if (typeof msg.data !== "string") {
        return sendJson(ws, { type: "error", error: "audio.data must be base64 string" });
      }
      const buf = Buffer.from(msg.data, "base64");
      appendAudioPcm16le(session, buf);

      try {
        const res = await maybeTranscribeNextSegment({ session, segmentMs: 1000 });
        if (res?.segments?.length) {
          sendJson(ws, {
            type: "partial",
            sessionId,
            text: res.partialText,
            segments: res.segments,
            signs: res.segments.flatMap((s) => s.signs || [])
          });
        }
      } catch (e) {
        sendJson(ws, {
          type: "error",
          error: e instanceof Error ? e.message : String(e)
        });
      }
      return;
    }

    if (msg?.type === "stop") {
      try {
        await finalizeSession(session);
        const finalText = session.segments.map((s) => s.text).join(" ").trim();
        sendJson(ws, {
          type: "final",
          sessionId,
          text: finalText,
          segments: session.segments,
          signs: session.segments.flatMap((s) => s.signs || [])
        });
        return safeClose(ws, 1000, "OK");
      } catch (e) {
        sendJson(ws, {
          type: "error",
          error: e instanceof Error ? e.message : String(e)
        });
        return safeClose(ws, 1011, "Finalize error");
      }
    }

    if (msg?.type === "ping") {
      return sendJson(ws, { type: "pong", ts: Date.now() });
    }

    return sendJson(ws, { type: "error", error: "Unknown message type" });
  });
}
);

await app.prepare();

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (err) {
    res.statusCode = 500;
    res.end("Internal Server Error");
    // eslint-disable-next-line no-console
    console.error(err);
  }
});

server.on("upgrade", (req, socket, head) => {
  const parsed = url.parse(req.url || "", true);
  if (parsed.pathname !== "/api/stream") {
    socket.destroy();
    return;
  }
  if (!isAuthorizedUpgrade(req.headers as any)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }

  const sessionId = String((parsed.query as any).sessionId || "");
  if (!sessionId) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req, { sessionId });
  });
});

server.listen(port, hostname, () => {
  // eslint-disable-next-line no-console
  console.log(`> Ready on http://${hostname}:${port}`);
});

