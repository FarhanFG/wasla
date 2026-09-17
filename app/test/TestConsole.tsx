"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type SignClip = {
  id: string;
  gloss: string;
  labelPt?: string;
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
  repaired?: string;
  unmatched?: string[];
  matched?: boolean;
};

type CatalogSign = {
  id: string;
  gloss: string;
  labelPt?: string;
  category: string;
  src: string;
};

type MatchLogRow = {
  ts: string;
  source: "speech" | "typed";
  transcript: string;
  repaired?: string;
  matched: string;
  unmatched: string;
  ok: boolean;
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
      return "Parado";
    case "creating":
      return "Criando sessão";
    case "ready":
      return "Pronto";
    case "streaming":
      return "Ouvindo";
    case "stopping":
      return "Finalizando";
    case "error":
      return "Erro";
    default:
      return status;
  }
}

function signName(sign: SignClip) {
  return sign.labelPt || sign.gloss;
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
  const [matchLog, setMatchLog] = useState<MatchLogRow[]>([]);
  const [catalog, setCatalog] = useState<CatalogSign[]>([]);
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
    return "http://localhost:3001";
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

  useEffect(() => {
    let cancelled = false;
    fetch(`${resolvedBaseUrl}/api/signs`)
      .then((res) => readJson<{ signs?: CatalogSign[] }>(res))
      .then((json) => {
        if (!cancelled && json.signs) setCatalog(json.signs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [resolvedBaseUrl]);

  function appendMatchLog(row: Omit<MatchLogRow, "ts">) {
    const ts = new Date().toISOString().slice(11, 19);
    setMatchLog((prev) => [{ ts, ...row }, ...prev].slice(0, 400));
  }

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
    log(`Playing sign: ${signName(next)} ← “${next.detected}”`);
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

  function recordSegments(segments: Segment[] | undefined, source: "speech" | "typed") {
    if (!segments?.length) return;
    for (const seg of segments) {
      if (!seg.text?.trim()) continue;
      appendMatchLog({
        source,
        transcript: seg.text,
        repaired: seg.repaired,
        matched: (seg.signs || []).map((s) => `${signName(s)} ← ${s.detected}`).join("; ") || "—",
        unmatched: (seg.unmatched || []).join(" ") || "—",
        ok: Boolean(seg.signs?.length || seg.matched)
      });
    }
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
      const json = await readJson<{
        error?: string;
        signs?: SignClip[];
        repaired?: string;
        unmatched?: string[];
        ok?: boolean;
      }>(res);
      if (!res.ok) throw new Error(json.error || `Match failed (${res.status})`);
      appendMatchLog({
        source: "typed",
        transcript: text,
        repaired: json.repaired,
        matched: (json.signs || []).map((s) => `${signName(s)} ← ${s.detected}`).join("; ") || "—",
        unmatched: (json.unmatched || []).join(" ") || "—",
        ok: Boolean(json.signs?.length)
      });
      if (!json.signs?.length) {
        log(`Sem clipe no Dataset para “${text}”`);
        setError(`Sem clipe no Dataset para “${text}”.`);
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
    setMatchLog([]);
  }

  function log(line: string) {
    setLogs((prev) => [new Date().toISOString().slice(11, 19) + " " + line, ...prev].slice(0, 200));
  }

  async function createSession() {
    setError(null);
    if (!apiKey.trim()) {
      setStatus("error");
    setError("Informe a chave de API (x-api-key) do WASLA_API_KEY.");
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

  async function startStreaming() {
    setError(null);
    if (!apiKey) {
      setError("Informe a chave de API (x-api-key).");
      return;
    }
    if (!sessionId) {
      setError("Crie uma sessão primeiro.");
      return;
    }

    setStatus("streaming");
    log("Iniciando microfone…");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true
        }
      });
      mediaStreamRef.current = stream;

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioCtxRef.current = audioCtx;
      if (audioCtx.state === "suspended") await audioCtx.resume();

      const wsUrl = `${resolvedBaseUrl.replace(/^http/, "ws")}/api/stream?sessionId=${encodeURIComponent(
        sessionId
      )}`;
      const ws = new WebSocket(wsUrl, ["wasla", apiKey.trim()]);
      wsRef.current = ws;

      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      const inRate = audioCtx.sampleRate;
      const outRate = 16000;
      const targetChunkBytes = 32000;
      const vadRmsThreshold = 0.004;
      const vadHangoverFrames = 12;

      processor.onaudioprocess = (ev) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const input = ev.inputBuffer.getChannelData(0);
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

      ws.onopen = async () => {
        log("WebSocket conectado — pode falar");
        if (audioCtx.state === "suspended") await audioCtx.resume();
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
          log("Sessão pronta para áudio");
          return;
        }
        if (msg.type === "partial") {
          setPartialText(msg.text || "");
          enqueueSigns(msg.segments);
          recordSegments(msg.segments, "speech");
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
          log("Transcrição final recebida");
        }
      };

      ws.onerror = () => {
        setError("Erro de WebSocket");
        setStatus("error");
      };
      ws.onclose = () => {
        log("WebSocket fechado");
      };
    } catch (e) {
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function replaySegment(seg: Segment) {
    if (!seg.signs?.length) return;
    enqueueClips(seg.signs, `replay-${seg.index}-${Date.now()}`);
  }

  function exportMatchLog() {
    const hits = matchLog.filter((r) => r.ok).length;
    const payload = {
      exportedAt: new Date().toISOString(),
      sessionId,
      totals: {
        attempts: matchLog.length,
        successful: hits,
        failed: matchLog.length - hits,
        signsPlayed: playedSigns.length,
        catalogCoverage: new Set(playedSigns.map((s) => s.id)).size
      },
      log: matchLog
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `waslaa-session-${sessionId || "log"}.json`;
    a.click();
    URL.revokeObjectURL(url);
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
  const successful = matchLog.filter((r) => r.ok).length;
  const failed = matchLog.length - successful;
  const uniquePlayed = new Set(playedSigns.map((s) => s.id));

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
                Waslaa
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
          background: "rgba(15,23,42,0.55)"
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 6 }}>Como usar</div>
        <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "rgba(226,232,240,0.82)", lineHeight: 1.65 }}>
          <li>Crie a sessão</li>
          <li>Inicie o microfone</li>
          <li>Fale em português — não é preciso atualizar a página</li>
        </ol>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 10, marginTop: 12 }}>
          <input
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Chave de API (WASLA_API_KEY)"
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
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="URL base (opcional)"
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
          <span
            style={{
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 12,
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(2,6,23,0.45)",
              color: "rgba(226,232,240,0.9)",
              whiteSpace: "nowrap"
            }}
          >
            {sessionId ? sessionId.slice(0, 8) : "sem sessão"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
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
            Criar sessão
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
            Iniciar microfone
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
            Parar e finalizar
          </button>
          <button
            onClick={exportMatchLog}
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(15,23,42,0.55)",
              color: "#e5e7eb",
              cursor: "pointer",
              fontWeight: 600
            }}
          >
            Exportar log
          </button>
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
            <b>Erro:</b> {error}
          </div>
        ) : null}
      </section>

      <div
        style={{
          marginTop: 12,
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
          gap: 8,
          fontSize: 12
        }}
      >
        {[
          ["Tentativas", String(matchLog.length)],
          ["Acertos", String(successful)],
          ["Falhas", String(failed)],
          ["Sinais / catálogo", `${uniquePlayed.size}/${catalog.length || "—"}`]
        ].map(([label, value]) => (
          <div
            key={label}
            style={{
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 12,
              padding: "10px 12px",
              background: "rgba(15,23,42,0.55)"
            }}
          >
            <div style={{ color: "rgba(226,232,240,0.65)" }}>{label}</div>
            <div style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>{value}</div>
          </div>
        ))}
      </div>

      <div
        style={{
          marginTop: 14,
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 14
        }}
      >
        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)"
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Transcrição</div>
              <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                Texto em tempo real. Use Reproduzir para ver o sinal de novo.
              </div>
            </div>
            <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
              Segmentos: <b style={{ color: "rgba(226,232,240,0.92)" }}>{segments.length}</b>
            </div>
          </div>
          <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", marginTop: 12, marginBottom: 6 }}>
            Parcial
          </div>
          <div
            style={{
              minHeight: 64,
              whiteSpace: "pre-wrap",
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 14,
              padding: 12,
              background: "rgba(2,6,23,0.35)",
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
              minHeight: 48,
              whiteSpace: "pre-wrap",
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 14,
              padding: 12,
              background: "rgba(2,6,23,0.35)",
              lineHeight: 1.55
            }}
          >
            {finalText || "—"}
          </div>
          <div style={{ maxHeight: 220, overflow: "auto", marginTop: 10, display: "grid", gap: 8 }}>
            {segments.length === 0 ? (
              <div style={{ color: "rgba(226,232,240,0.55)", fontSize: 13 }}>—</div>
            ) : (
              segments.map((s) => (
                <div
                  key={`${s.index}-${s.startMs}-${s.endMs}`}
                  style={{
                    border: "1px solid rgba(148,163,184,0.14)",
                    background: "rgba(2,6,23,0.35)",
                    borderRadius: 12,
                    padding: "8px 10px"
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                      #{s.index} · {fmtMs(s.startMs)} → {fmtMs(s.endMs)}
                    </span>
                    {s.signs?.length ? (
                      <button
                        onClick={() => replaySegment(s)}
                        style={{
                          fontSize: 12,
                          padding: "4px 8px",
                          borderRadius: 999,
                          border: "1px solid rgba(148,163,184,0.25)",
                          background: "rgba(59,130,246,0.25)",
                          color: "#dbeafe",
                          cursor: "pointer"
                        }}
                      >
                        Reproduzir
                      </button>
                    ) : (
                      <span style={{ fontSize: 12, color: "rgba(248,113,113,0.9)" }}>sem sinal</span>
                    )}
                  </div>
                  <div style={{ marginTop: 4 }}>{s.text}</div>
                  {s.signs?.length ? (
                    <div style={{ fontSize: 12, color: "rgba(226,232,240,0.65)", marginTop: 4 }}>
                      {s.signs.map((sign) => `${signName(sign)} ← “${sign.detected}”`).join(" · ")}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </section>

        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)"
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Clipe LIBRAS</div>
              <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)" }}>
                Palavra em português → vídeo do Dataset
              </div>
            </div>
            <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", textAlign: "right" }}>
              {currentSign ? (
                <>
                  Tocando <b style={{ color: "rgba(226,232,240,0.95)" }}>{signName(currentSign)}</b>
                  <div>
                    ouvido “{currentSign.detected}” · {currentSign.category}
                  </div>
                </>
              ) : (
                "Aguardando um sinal correspondente…"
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
              placeholder="Testar frase: olá, obrigado, água…"
              style={{
                flex: 1,
                minWidth: 160,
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
              Gerar
            </button>
          </div>
          <div
            style={{
              marginTop: 12,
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
                  log(`Clipe ausente: ${signName(currentSign)}`);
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
                Fale em português (olá, obrigado, água, ajuda…) para reproduzir o clipe.
              </div>
            )}
          </div>
          <div style={{ fontSize: 12, color: "rgba(226,232,240,0.70)", margin: "10px 0 6px" }}>
            Fila ({signQueue.length})
          </div>
          <div style={{ maxHeight: 90, overflow: "auto", display: "flex", flexWrap: "wrap", gap: 6 }}>
            {signQueue.length === 0 ? (
              <span style={{ color: "rgba(226,232,240,0.55)" }}>—</span>
            ) : (
              signQueue.map((s, i) => (
                <span
                  key={`${s.id}-q-${i}`}
                  style={{
                    fontSize: 12,
                    padding: "4px 8px",
                    borderRadius: 999,
                    border: "1px solid rgba(148,163,184,0.18)"
                  }}
                >
                  {signName(s)}
                </span>
              ))
            )}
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
            background: "rgba(15,23,42,0.55)"
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Cobertura do catálogo</div>
          <div style={{ maxHeight: 280, overflow: "auto", display: "flex", flexWrap: "wrap", gap: 6 }}>
            {catalog.length === 0 ? (
              <span style={{ color: "rgba(226,232,240,0.55)" }}>—</span>
            ) : (
              catalog.map((s) => {
                const hit = uniquePlayed.has(s.id);
                return (
                  <span
                    key={s.id}
                    style={{
                      fontSize: 12,
                      padding: "4px 8px",
                      borderRadius: 999,
                      border: `1px solid ${hit ? "rgba(16,185,129,0.45)" : "rgba(148,163,184,0.18)"}`,
                      background: hit ? "rgba(16,185,129,0.12)" : "transparent",
                      color: hit ? "#6ee7b7" : "rgba(226,232,240,0.7)"
                    }}
                  >
                    {s.labelPt || s.gloss}
                  </span>
                );
              })
            )}
          </div>
        </section>

        <section
          style={{
            border: "1px solid rgba(148,163,184,0.18)",
            borderRadius: 16,
            padding: 14,
            background: "rgba(15,23,42,0.55)"
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Log da sessão</div>
          <div
            style={{
              maxHeight: 280,
              overflow: "auto",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 12
            }}
          >
            {matchLog.length === 0 ? (
              <div style={{ color: "rgba(226,232,240,0.65)" }}>—</div>
            ) : (
              matchLog.map((row, i) => (
                <div
                  key={`${row.ts}-${i}`}
                  style={{
                    padding: "8px 0",
                    borderBottom: "1px solid rgba(148,163,184,0.10)",
                    color: row.ok ? "rgba(226,232,240,0.88)" : "#fca5a5"
                  }}
                >
                  {row.ts} [{row.source}] “{row.transcript}” → {row.ok ? row.matched : `falhou (${row.unmatched})`}
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <footer style={{ marginTop: 14, color: "rgba(226,232,240,0.62)", fontSize: 12, lineHeight: 1.6 }}>
        Crie a sessão e inicie o microfone na mesma tela. Não atualize a página no meio do teste.
      </footer>
    </div>
  </main>
  );
}

