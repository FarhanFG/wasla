import fs from "node:fs";
import process from "node:process";
import WebSocket from "ws";

const baseUrl = process.env.WASLA_BASE_URL || "ws://localhost:3000";
const apiKey = process.env.WASLA_API_KEY || process.env.DEEPGRAM_API_KEY;
const sessionId = process.env.WASLA_SESSION_ID;
const pcmPath = process.argv[2];

if (!apiKey) {
  console.error("Set WASLA_API_KEY (recommended) or DEEPGRAM_API_KEY.");
  process.exit(1);
}
if (!sessionId) {
  console.error("Set WASLA_SESSION_ID (from POST /api/sessions).");
  process.exit(1);
}
if (!pcmPath) {
  console.error("Usage: node scripts/demo-client.mjs <audio.pcm>");
  process.exit(1);
}

const pcm = fs.readFileSync(pcmPath);
const ws = new WebSocket(
  `${baseUrl.replace(/^http/, "ws")}/api/stream?sessionId=${sessionId}`,
  {
    headers: { "x-api-key": apiKey }
  }
);

ws.on("open", async () => {
  // Send ~800ms chunks (16kHz * 0.8s * 2 bytes = 25600 bytes).
  const chunkSize = 25600;
  for (let i = 0; i < pcm.length; i += chunkSize) {
    const chunk = pcm.subarray(i, i + chunkSize);
    ws.send(JSON.stringify({ type: "audio", data: chunk.toString("base64") }));
    await new Promise((r) => setTimeout(r, 150));
  }
  ws.send(JSON.stringify({ type: "stop" }));
});

ws.on("message", (data) => {
  try {
    console.log(JSON.parse(data.toString("utf8")));
  } catch {
    console.log(String(data));
  }
});

ws.on("close", (code, reason) => {
  console.log("closed", code, reason.toString());
});

ws.on("error", (err) => {
  console.error(err);
});

