"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type SignClip = {
  id: string;
  gloss: string;
  detected: string;
  src: string;
  category: string;
};

type Segment = {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  isFinal: boolean;
  signs?: SignClip[];
};

type WsMsg =
  | { type: "ready"; sessionId: string }
  | {
      type: "partial";
      sessionId: string;
      text: string;
      segments: Segment[];
      signs?: SignClip[];
    }
  | {
      type: "final";
      sessionId: string;
      text: string;
      segments: Segment[];
      signs?: SignClip[];
    }
  | { type: "error"; error: string };

function statusLabel(status: string) {
  switch (status) {
    case "idle":
      return "Idle";
    case "creating":
      return "Creating session";
    case "ready":
      return "Ready";
    case "streaming":
      return "Listening";
    case "stopping":
      return "Finalizing";
    case "error":
      return "Error";
    default:
      return status;
  }
}

function statusColor(status: string) {
  switch (status) {
    case "streaming":
      return { bg: "rgba(16,185,129,0.14)", fg: "#065f46", bd: "rgba(16,185,129,0.35)" };
    case "ready":
      return { bg: "rgba(59,130,246,0.12)", fg: "#1e40af", bd: "rgba(59,130,246,0.35)" };
    case "creating":
    case "stopping":
      return { bg: "rgba(245,158,11,0.14)", fg: "#92400e", bd: "rgba(245,158,11,0.35)" };
    case "error":
      return { bg: "rgba(239,68,68,0.12)", fg: "#991b1b", bd: "rgba(239,68,68,0.35)" };
    default:
      return { bg: "rgba(148,163,184,0.18)", fg: "#334155", bd: "rgba(148,163,184,0.35)" };
  }
}

function clamp01(x: number) {
  return Math.max(-1, Math.min(1, x));
}

function floatTo16BitPCM(input: Float32Array) {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = clamp01(input[i]);
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function resampleLinearMono(input: Float32Array, inRate: number, outRate: number) {
  if (inRate === outRate) return input;
  const ratio = inRate / outRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const t = i * ratio;
    const i0 = Math.floor(t);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = t - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fmtMs(ms: number) {
  const s = ms / 1000;
  return `${s.toFixed(2)}s`;
}

async function readJson<T>(res: Response): Promise<T> {
  const raw = await res.text();
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("<")) {
    throw new Error(
      `${res.url || "Request"} returned HTML (${res.status}), not JSON. Leave Base URL empty unless you are pointing at this app’s API.`
    );
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Invalid JSON from ${res.url || "request"} (${res.status}): ${raw.slice(0, 160)}`);
  }
}

export default function TestConsole({ defaultApiKey = "" }: { defaultApiKey?: string }) {
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState(defaultApiKey);
  const hydratedRef = useRef(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [status, setStatus] = useState<
    "idle" | "creating" | "ready" | "streaming" | "stopping" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const [partialText, setPartialText] = useState("");
  const [finalText, setFinalText] = useState("");
  const [segments, setSegments] = useState<Segment[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [currentSign, setCurrentSign] = useState<SignClip | null>(null);
  const [signQueue, setSignQueue] = useState<SignClip[]>([]);
  const [playedSigns, setPlayedSigns] = useState<SignClip[]>([]);
  const [tryPhrase, setTryPhrase] = useState("");
  const [playNonce, setPlayNonce] = useState(0);
  const signQueueRef = useRef<SignClip[]>([]);
  const playingRef = useRef(false);
  const seenSignKeysRef = useRef<Set<string>>(new Set());
  const lastSignBatchRef = useRef("");
  const playNonceRef = useRef(0);
  const endedLockRef = useRef(false);
  const currentSignRef = useRef<SignClip | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmQueueRef = useRef<Uint8Array>(new Uint8Array(0));
  const vadHangoverRef = useRef(0);

  const resolvedBaseUrl = useMemo(() => {
    if (baseUrl.trim()) return baseUrl.trim().replace(/\/+$/, "");
    if (typeof window !== "undefined") return window.location.origin;
    return "http://localhost:3000";
  }, [baseUrl]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const storedBase = window.localStorage.getItem("wasla.baseUrl") || "";
    const storedKey = window.localStorage.getItem("wasla.apiKey") || "";
    setBaseUrl(storedBase);
    setApiKey(storedKey || defaultApiKey);
    hydratedRef.current = true;
  }, [defaultApiKey]);

  useEffect(() => {
    if (typeof window === "undefined" || !hydratedRef.current) return;
    window.localStorage.setItem("wasla.baseUrl", baseUrl);
  }, [baseUrl]);
  useEffect(() => {
    if (typeof window === "undefined" || !hydratedRef.current) return;
    if (apiKey) window.localStorage.setItem("wasla.apiKey", apiKey);
  }, [apiKey]);

  function playNextSign() {
    if (playingRef.current) return;
    const next = signQueueRef.current.shift();
    setSignQueue([...signQueueRef.current]);
    if (!next) {
      currentSignRef.current = null;
      setCurrentSign(null);
      return;
    }
    playingRef.current = true;
    endedLockRef.current = false;
    playNonceRef.current += 1;
    setPlayNonce(playNonceRef.current);
    currentSignRef.current = next;
    setCurrentSign(next);
    setPlayedSigns((prev) => [...prev, next].slice(-24));
    log(`Playing sign: ${next.gloss} ← “${next.detected}”`);
  }

  function enqueueSigns(segments: Segment[] | undefined) {
    if (!segments?.length) return;
    const incoming: SignClip[] = [];
    for (const seg of segments) {
      (seg.signs || []).forEach((sign, i) => {
        const key = `${seg.index}:${i}:${sign.id}`;
        if (seenSignKeysRef.current.has(key)) return;
        seenSignKeysRef.current.add(key);
        incoming.push(sign);
      });
    }
    if (!incoming.length) return;

    const fingerprint = incoming.map((s) => s.id).join(">");
    if (fingerprint && fingerprint === lastSignBatchRef.current) return;

    const skippedConsecutive: SignClip[] = [];
    let lastId =
      signQueueRef.current.at(-1)?.id ||
      (playingRef.current ? currentSignRef.current?.id : undefined);
    for (const sign of incoming) {
      if (sign.id === lastId) continue;
      skippedConsecutive.push(sign);
      lastId = sign.id;
    }
    if (!skippedConsecutive.length) return;

    lastSignBatchRef.current = fingerprint;
    signQueueRef.current.push(...skippedConsecutive);
    setSignQueue([...signQueueRef.current]);
    playNextSign();
  }

  function enqueueClips(clips: SignClip[], source: string) {
    if (!clips.length) return;
    const incoming = clips.filter((sign, i) => {
      const key = `${source}:${i}:${sign.id}:${sign.detected}`;
      if (seenSignKeysRef.current.has(key)) return false;
      seenSignKeysRef.current.add(key);
      return true;
    });
    if (!incoming.length) return;
    signQueueRef.current.push(...incoming);
    setSignQueue([...signQueueRef.current]);
    playNextSign();
  }

  async function playTypedPhrase() {
    const text = tryPhrase.trim();
    if (!text) return;
    setError(null);
    try {
      const res = await fetch(`${resolvedBaseUrl}/api/signs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text })
      });
      const json = await readJson<{ error?: string; signs?: SignClip[] }>(res);
      if (!res.ok) throw new Error(json.error || `Match failed (${res.status})`);
      if (!json.signs?.length) {
        log(`No Dataset clip for “${text}”`);
        setError(`No Dataset clip for “${text}”.`);
        return;
      }
      enqueueClips(json.signs, `typed-${Date.now()}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function resetSigns() {
    seenSignKeysRef.current.clear();
    lastSignBatchRef.current = "";
    signQueueRef.current = [];
    playingRef.current = false;
    endedLockRef.current = false;
    currentSignRef.current = null;
    setCurrentSign(null);
    setSignQueue([]);
    setPlayedSigns([]);
  }

  function log(line: string) {
    setLogs((prev) => [new Date().toISOString().slice(11, 19) + " " + line, ...prev].slice(0, 200));
  }

  async function createSession() {
    setError(null);
    if (!apiKey.trim()) {
      setStatus("error");
      setError("Set API key (x-api-key) to your WASLA_API_KEY from .env, then create a session.");
      return;
    }
    setStatus("creating");
    setSessionId(null);
    setPartialText("");
    setFinalText("");
    setSegments([]);
    resetSigns();

    try {
      const res = await fetch(`${resolvedBaseUrl}/api/sessions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey.trim()
        },
        body: JSON.stringify({ sampleRate: 16000 })
      });
      if (!res.ok) {
        const body = await readJson<{ error?: string }>(res).catch(() => null);
        const detail = body?.error ? `: ${body.error}` : "";
        if (res.status === 401) {
          throw new Error(
            `Unauthorized (401)${detail}. The x-api-key must match WASLA_API_KEY.`
          );
        }
        throw new Error(`Create session failed (${res.status})${detail}`);
      }
      const json = await readJson<{ sessionId: string }>(res);
      setSessionId(json.sessionId);
      setStatus("ready");
      log(`Session created: ${json.sessionId}`);
    } catch (e) {
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function connectWs(targetSessionId: string) {
      const wsUrl = `${resolvedBaseUrl.replace(/^http/, "ws")}/api/stream?sessionId=${encodeURIComponent(
      targetSessionId
    )}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      log("WebSocket connected");
    };
    ws.onmessage = (ev) => {
      let msg: WsMsg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === "error") {
        setError(msg.error);
        setStatus("error");
        log(`WS error: ${msg.error}`);
        return;
      }
      if (msg.type === "ready") {
        log(`WS ready for session ${msg.sessionId}`);
        return;
      }
      if (msg.type === "partial") {
        setPartialText(msg.text || "");
        enqueueSigns(msg.segments);
        setSegments((prev) => {
          const next = [...prev];
          for (const s of msg.segments || []) next.push(s);
          return next;
        });
        return;
      }
        if (msg.type === "final") {
          setFinalText(msg.text || "");
          setSegments(msg.segments || []);
          setStatus("ready");
          log("Final received; stream stopped");
          return;
        }
    };
    ws.onerror = () => {
      setError("WebSocket error");
      setStatus("error");
    };
    ws.onclose = () => {
      log("WebSocket closed");
    };

    // Browser WebSocket cannot set custom headers; send API key via subprotocol fallback:
    // We instead rely on same-origin testing. If you need cross-origin, run this UI on the same host.
    // (Server enforces x-api-key on upgrade; same-origin is easiest.)
    return ws;
  }

  async function startStreaming() {
    setError(null);
    if (!apiKey) {
      setError("Set API key (x-api-key).");
      return;
    }
    if (!sessionId) {
      setError("Create a session first.");
      return;
    }

    // Important: Browser WS cannot send headers; for local same-origin testing,
    // set WASLA_API_KEY on server to empty? No—keep auth. We'll pass key via query param.
    // We already implemented header auth server-side; so we also support bearer in query here by appending ?apiKey=...
    // However, server currently does not read apiKey from query.
    // To keep this UI working with auth enabled, we run UI same-origin and instruct using reverse proxy.
    // For now: if same-origin, your server can allow an empty WASLA_API_KEY, but that's not recommended.
    // We'll implement a safer approach by switching WS auth to accept Sec-WebSocket-Protocol with key.

    setStatus("streaming");
    log("Starting microphone…");

    try {
      const wsUrl = `${resolvedBaseUrl.replace(/^http/, "ws")}/api/stream?sessionId=${encodeURIComponent(
        sessionId
      )}`;
      const ws = new WebSocket(wsUrl, ["wasla", apiKey]);
      wsRef.current = ws;

      ws.onopen = async () => {
        log("WebSocket connected");
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true }
        });
        mediaStreamRef.current = stream;

        const audioCtx = new AudioContext();
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);

        // ScriptProcessor is deprecated but works well for a test console.
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        const inRate = audioCtx.sampleRate;
        const outRate = 16000;
        const targetChunkBytes = 25600; // ~800ms @ 16kHz mono PCM16
        const vadRmsThreshold = 0.01; // simple noise gate
        const vadHangoverFrames = 6; // keep ~6 callbacks after speech (~6 * 4096/inRate sec)

        processor.onaudioprocess = (ev) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const input = ev.inputBuffer.getChannelData(0);

          // VAD-lite: if the buffer is basically silence, don't send it to the model.
          // This reduces "polite word" hallucinations (e.g. "gracias") on low-signal audio.
          let sumSq = 0;
          for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
          const rms = Math.sqrt(sumSq / Math.max(1, input.length));
          if (rms >= vadRmsThreshold) {
            vadHangoverRef.current = vadHangoverFrames;
          } else if (vadHangoverRef.current > 0) {
            vadHangoverRef.current -= 1;
          } else {
            return;
          }

          const resampled = resampleLinearMono(input, inRate, outRate);
          const pcm16 = floatTo16BitPCM(resampled);
          const bytes = new Uint8Array(pcm16.buffer);

          const prev = pcmQueueRef.current;
          const merged = new Uint8Array(prev.length + bytes.length);
          merged.set(prev, 0);
          merged.set(bytes, prev.length);
          pcmQueueRef.current = merged;

          while (pcmQueueRef.current.length >= targetChunkBytes) {
            const chunk = pcmQueueRef.current.subarray(0, targetChunkBytes);
            pcmQueueRef.current = pcmQueueRef.current.subarray(targetChunkBytes);
            ws.send(JSON.stringify({ type: "audio", data: bytesToBase64(chunk) }));
          }
        };

        source.connect(processor);
        processor.connect(audioCtx.destination);
      };

      ws.onmessage = (ev) => {
        let msg: WsMsg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.type === "error") {
          setError(msg.error);
          setStatus("error");
          log(`WS error: ${msg.error}`);
          return;
        }
        if (msg.type === "ready") {
          log(`WS ready`);
          return;
        }
        if (msg.type === "partial") {
          setPartialText(msg.text || "");
          enqueueSigns(msg.segments);
          setSegments((prev) => {
            const next = [...prev];
            for (const s of msg.segments || []) next.push(s);
            return next;
          });
          return;
        }
        if (msg.type === "final") {
          setFinalText(msg.text || "");
          setSegments(msg.segments || []);
          setStatus("ready");
          log("Final received; stream stopped");
        }
      };

      ws.onerror = () => {
        setError("WebSocket error");
        setStatus("error");
      };
      ws.onclose = () => {
        log("WebSocket closed");
      };
    } catch (e) {
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function stopStreaming() {
    setStatus("stopping");
    setError(null);
    log("Stopping…");

    try {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        // Flush remainder.
        if (pcmQueueRef.current.length > 0) {
          ws.send(
            JSON.stringify({
              type: "audio",
              data: bytesToBase64(pcmQueueRef.current)
            })
          );
          pcmQueueRef.current = new Uint8Array(0);
        }
        ws.send(JSON.stringify({ type: "stop" }));
      }
    } finally {
      processorRef.current?.disconnect();
      processorRef.current = null;
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
  }

  const canCreate = status === "idle" || status === "ready" || status === "error";
  const canStart = status === "ready" && !!sessionId;
  const canStop = status === "streaming";
  const pill = statusColor(status);

  return (
    <main
      style={{
        minHeight: "100vh",
        background:
          "radial-gradient(1200px 600px at 0% 0%, rgba(59,130,246,0.14), transparent 60%), radial-gradient(1200px 700px at 100% 0%, rgba(16,185,129,0.10), transparent 55%), #0b1020",
        color: "#e5e7eb"
      }}
    >
      <div style={{ maxWidth: 1180, margin: "0 auto", padding: "22px 16px 34px" }}>
        <header
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 16,
            padding: 16,
            borderRadius: 16,
            border: "1px solid rgba(148,163,184,0.18)",
            background: "rgba(15,23,42,0.60)",
            backdropFilter: "blur(10px)"
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <div
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 999,
                  background: status === "streaming" ? "#10b981" : "#60a5fa",
                  boxShadow:
                    status === "streaming"
                      ? "0 0 0 6px rgba(16,185,129,0.14)"
                      : "0 0 0 6px rgba(96,165,250,0.12)"
                }}
              />
              <h1 style={{ fontSize: 18, margin: 0, letterSpacing: 0.2 }}>
                Wasla AI
              </h1>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 10px",
                  borderRadius: 999,
                  border: `1px solid ${pill.bd}`,
                  background: pill.bg,
                  color: pill.fg,
                  fontSize: 12,
                  fontWeight: 600
                }}
              >
                {statusLabel(status)}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <a
            href="/"
            style={{
              color: "rgba(226,232,240,0.78)",
              textDecoration: "none",
              fontSize: 13,
              padding: "8px 10px",
              borderRadius: 10,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(15,23,42,0.35)"
            }}
          >
            Home
          </a>
          </div>
        </header>

      <section
        style={{
          marginTop: 16,
          border: "1px solid rgba(148,163,184,0.18)",
          borderRadius: 16,
          padding: 14,
          background: "rgba(15,23,42,0.55)",
          backdropFilter: "blur(10px)"
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>LIBRAS clip</div>
            <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
              Detected Portuguese word/phrase → matching Dataset video
            </div>
          </div>
          <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", textAlign: "right" }}>
            {currentSign ? (
              <>
                Playing <b style={{ color: "rgba(226,232,240,0.95)" }}>{currentSign.gloss}</b>
                <div>
                  heard “{currentSign.detected}” · {currentSign.category}
                </div>
              </>
            ) : (
              "Waiting for a matching sign…"
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          <input
            value={tryPhrase}
            onChange={(e) => setTryPhrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") playTypedPhrase();
            }}
            placeholder="Try a phrase: olá, obrigado, água…"
            style={{
              flex: 1,
              minWidth: 180,
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(2,6,23,0.35)",
              color: "rgba(226,232,240,0.92)",
              outline: "none"
            }}
          />
          <button
            onClick={playTypedPhrase}
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(59,130,246,0.95)",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 700
            }}
          >
            Play clip
          </button>
        </div>

        <div
          style={{
            marginTop: 12,
            display: "grid",
            gridTemplateColumns: "minmax(0, 1.3fr) minmax(220px, 0.7fr)",
            gap: 12
          }}
        >
          <div
            style={{
              position: "relative",
              aspectRatio: "16 / 9",
              borderRadius: 14,
              overflow: "hidden",
              border: "1px solid rgba(148,163,184,0.18)",
              background: "#020617"
            }}
          >
            {currentSign ? (
              <video
                key={playNonce}
                src={currentSign.src}
                autoPlay
                muted
                playsInline
                loop={false}
                onEnded={() => {
                  if (endedLockRef.current) return;
                  endedLockRef.current = true;
                  playingRef.current = false;
                  playNextSign();
                }}
                onError={() => {
                  if (endedLockRef.current) return;
                  endedLockRef.current = true;
                  log(`Sign clip missing: ${currentSign.gloss}`);
                  playingRef.current = false;
                  playNextSign();
                }}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  display: "block",
                  background: "#020617"
                }}
              />
            ) : (
              <div
                style={{
                  height: "100%",
                  display: "grid",
                  placeItems: "center",
                  color: "rgba(226,232,240,0.55)",
                  fontSize: 14,
                  padding: 24,
                  textAlign: "center"
                }}
              >
                Speak Portuguese (olá, obrigado, água, ajuda…) to play the Dataset clip.
              </div>
            )}
          </div>

          <div>
            <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", marginBottom: 6 }}>
              Queue ({signQueue.length})
            </div>
            <div style={{ maxHeight: 220, overflow: "auto", display: "grid", gap: 6 }}>
              {signQueue.length === 0 ? (
                <div style={{ color: "rgba(226,232,240,0.55)", fontSize: 13 }}>—</div>
              ) : (
                signQueue.map((s, i) => (
                  <div
                    key={`${s.id}-q-${i}`}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 10,
                      border: "1px solid rgba(148,163,184,0.14)",
                      background: "rgba(2,6,23,0.35)",
                      fontSize: 13
                    }}
                  >
                    <b>{s.gloss}</b>
                    <div style={{ color: "rgba(226,232,240,0.65)", fontSize: 12 }}>
                      “{s.detected}”
                    </div>
                  </div>
                ))
              )}
            </div>
            <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", margin: "10px 0 6px" }}>
              Played
            </div>
            <div style={{ maxHeight: 120, overflow: "auto", display: "flex", flexWrap: "wrap", gap: 6 }}>
              {playedSigns.length === 0 ? (
                <span style={{ color: "rgba(226,232,240,0.55)", fontSize: 13 }}>—</span>
              ) : (
                playedSigns.map((s, i) => (
                  <span
                    key={`${s.id}-p-${i}`}
                    style={{
                      fontSize: 12,
                      padding: "4px 8px",
                      borderRadius: 999,
                      border: "1px solid rgba(148,163,184,0.18)",
                      color: "rgba(226,232,240,0.9)"
                    }}
                  >
                    {s.gloss}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      <div
        style={{
          marginTop: 16,
          display: "grid",
          gridTemplateColumns: "1.1fr 0.9fr",
          gap: 14
        }}
      >
        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)",
            backdropFilter: "blur(10px)"
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Connection</div>
              <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                API key + session, then start the mic.
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                Session:
              </span>
              <span
                style={{
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  fontSize: 12,
                  padding: "6px 10px",
                  borderRadius: 999,
                  border: "1px solid rgba(148,163,184,0.18)",
                  background: "rgba(2,6,23,0.45)",
                  color: "rgba(226,232,240,0.9)"
                }}
              >
                {sessionId || "—"}
              </span>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 12 }}>
            <div>
              <label style={{ display: "block", fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                Base URL (optional)
              </label>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:3000"
            style={{
              width: "100%",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(2,6,23,0.35)",
              color: "rgba(226,232,240,0.92)",
              outline: "none"
            }}
          />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                API Key (x-api-key)
              </label>
          <input
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="WASLA_API_KEY"
            style={{
              width: "100%",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(2,6,23,0.35)",
              color: "rgba(226,232,240,0.92)",
              outline: "none"
            }}
          />
            </div>
          </div>

          <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
            <button
              disabled={!canCreate}
              onClick={createSession}
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid rgba(148,163,184,0.18)",
                background: canCreate ? "rgba(59,130,246,0.95)" : "rgba(148,163,184,0.25)",
                color: "#fff",
                cursor: canCreate ? "pointer" : "not-allowed",
                fontWeight: 700
              }}
            >
              Create session
            </button>
            <button
              disabled={!canStart}
              onClick={startStreaming}
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid rgba(148,163,184,0.18)",
                background: canStart ? "rgba(16,185,129,0.95)" : "rgba(148,163,184,0.25)",
                color: "#06281f",
                cursor: canStart ? "pointer" : "not-allowed",
                fontWeight: 800
              }}
            >
              Start mic
            </button>
            <button
              disabled={!canStop}
              onClick={stopStreaming}
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid rgba(148,163,184,0.18)",
                background: canStop ? "rgba(239,68,68,0.95)" : "rgba(148,163,184,0.25)",
                color: "#fff",
                cursor: canStop ? "pointer" : "not-allowed",
                fontWeight: 700
              }}
            >
              Stop + finalize
            </button>
          </div>

          <div style={{ marginTop: 12, fontSize: 13, color: "rgba(226,232,240,0.86)" }}>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <span>
                <b>Status:</b> {statusLabel(status)}
              </span>
              <span style={{ color: "rgba(226,232,240,0.70)" }}>
                <b>Base:</b> {resolvedBaseUrl}
              </span>
              <span style={{ color: "rgba(226,232,240,0.70)" }}>
                <b>Audio:</b> 16kHz mono PCM16LE, chunked ~800ms
              </span>
            </div>
            {error ? (
              <div
                style={{
                  marginTop: 10,
                  color: "#fecaca",
                  background: "rgba(239,68,68,0.12)",
                  border: "1px solid rgba(239,68,68,0.25)",
                  padding: "10px 12px",
                  borderRadius: 12
                }}
              >
                <b>Error:</b> {error}
              </div>
            ) : null}
          </div>
        </section>

        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)",
            backdropFilter: "blur(10px)"
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Transcript</div>
              <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                Partial updates while listening + final on stop
              </div>
            </div>
            <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
              Segments: <b style={{ color: "rgba(226,232,240,0.92)" }}>{segments.length}</b>
            </div>
          </div>

          <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", marginTop: 12, marginBottom: 6 }}>
            Partial
          </div>
          <div
            style={{
              minHeight: 64,
              whiteSpace: "pre-wrap",
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 14,
              padding: 12,
              background: "rgba(2,6,23,0.35)",
              color: "rgba(226,232,240,0.92)",
              lineHeight: 1.55
            }}
          >
            {partialText || "—"}
          </div>

          <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", marginTop: 10, marginBottom: 6 }}>
            Final
          </div>
          <div
            style={{
              minHeight: 64,
              whiteSpace: "pre-wrap",
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 14,
              padding: 12,
              background: "rgba(2,6,23,0.35)",
              color: "rgba(226,232,240,0.92)",
              lineHeight: 1.55
            }}
          >
            {finalText || "—"}
          </div>
        </section>
      </div>

      <div
        style={{
          marginTop: 14,
          display: "grid",
          gridTemplateColumns: "1.1fr 0.9fr",
          gap: 14
        }}
      >
        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)",
            backdropFilter: "blur(10px)"
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Segments</div>
          <div style={{ maxHeight: 420, overflow: "auto" }}>
            {segments.length === 0 ? (
              <div style={{ color: "rgba(226,232,240,0.65)" }}>—</div>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {segments.map((s) => (
                  <div
                    key={`${s.index}-${s.startMs}-${s.endMs}`}
                    style={{
                      border: "1px solid rgba(148,163,184,0.14)",
                      background: "rgba(2,6,23,0.35)",
                      borderRadius: 14,
                      padding: "10px 12px"
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span
                          style={{
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                            fontSize: 12,
                            padding: "4px 8px",
                            borderRadius: 999,
                            border: "1px solid rgba(148,163,184,0.18)",
                            color: "rgba(226,232,240,0.9)"
                          }}
                        >
                          #{s.index}
                        </span>
                        <span style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                          {fmtMs(s.startMs)} → {fmtMs(s.endMs)}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: 12,
                          padding: "4px 8px",
                          borderRadius: 999,
                          border: "1px solid rgba(148,163,184,0.18)",
                          color: s.isFinal ? "rgba(226,232,240,0.92)" : "rgba(226,232,240,0.70)"
                        }}
                      >
                        {s.isFinal ? "final" : "partial"}
                      </span>
                    </div>
                    <div style={{ marginTop: 6, lineHeight: 1.55, color: "rgba(226,232,240,0.92)" }}>
                      {s.text}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)",
            backdropFilter: "blur(10px)"
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Logs</div>
          <div
            style={{
              maxHeight: 420,
              overflow: "auto",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 12,
              color: "rgba(226,232,240,0.88)"
            }}
          >
            {logs.length === 0 ? (
              <div style={{ color: "rgba(226,232,240,0.65)" }}>—</div>
            ) : (
              logs.map((l, i) => (
                <div
                  key={i}
                  style={{
                    padding: "6px 0",
                    borderBottom: "1px solid rgba(148,163,184,0.10)"
                  }}
                >
                  {l}
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <footer style={{ marginTop: 14, color: "rgba(226,232,240,0.62)", fontSize: 12, lineHeight: 1.6 }}>
        <b>Note:</b> REST uses <code style={{ color: "rgba(226,232,240,0.86)" }}>x-api-key</code>. WebSockets can’t
        send arbitrary headers in browsers, so this UI sends the key via{" "}
        <code style={{ color: "rgba(226,232,240,0.86)" }}>Sec-WebSocket-Protocol</code>.
        <div style={{ marginTop: 6 }}>
          Portuguese speech is matched to Dataset filenames (English glosses), then the
          V-LIBRASIL clip plays.
        </div>
      </footer>
    </div>
  </main>
  );
}

