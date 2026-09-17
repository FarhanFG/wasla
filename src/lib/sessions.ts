import { randomUUID } from "node:crypto";
import { transcribePcm16Mono } from "./deepgram";
import { basicPunctuateFinal } from "./punct";
import { matchSignsDetailed, type SignClip } from "./signs";

export type TranscriptSegment = {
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

export type SessionStatus =
  | "created"
  | "streaming"
  | "finalizing"
  | "finished"
  | "error";

export type Session = {
  id: string;
  createdAt: number;
  status: SessionStatus;
  sampleRate: number;
  channels: 1;
  processedSamples: number; // number of mono samples already segmented
  buffer: Buffer; // pending PCM16LE bytes
  segments: TranscriptSegment[];
  lastPartialText: string;
  lastError?: string;
  inFlight: boolean;
  emittedSigns: { id: string; atMs: number }[];
};

const sessions = new Map<string, Session>();

export function createSessionWithId(id: string, opts?: { sampleRate?: number }) {
  const existing = sessions.get(id);
  if (existing) return existing;
  const now = Date.now();
  const session: Session = {
    id,
    createdAt: now,
    status: "created",
    sampleRate: opts?.sampleRate ?? 16000,
    channels: 1,
    processedSamples: 0,
    buffer: Buffer.alloc(0),
    segments: [],
    lastPartialText: "",
    inFlight: false,
    emittedSigns: []
  };
  sessions.set(id, session);
  return session;
}

export function createSession(opts?: { sampleRate?: number }) {
  const id = randomUUID();
  const now = Date.now();
  const session: Session = {
    id,
    createdAt: now,
    status: "created",
    sampleRate: opts?.sampleRate ?? 16000,
    channels: 1,
    processedSamples: 0,
    buffer: Buffer.alloc(0),
    segments: [],
    lastPartialText: "",
    inFlight: false,
    emittedSigns: []
  };
  sessions.set(id, session);
  return session;
}

export function getSession(id: string) {
  return sessions.get(id) || null;
}

export function deleteSession(id: string) {
  return sessions.delete(id);
}

export function listSessions() {
  return [...sessions.values()].map((s) => ({
    id: s.id,
    createdAt: s.createdAt,
    status: s.status,
    segments: s.segments.length
  }));
}

export function appendAudioPcm16le(session: Session, chunk: Buffer) {
  if (session.status === "finished") return;
  if (session.status === "created") session.status = "streaming";
  session.buffer = Buffer.concat([session.buffer, chunk]);
}

function msFromSamples(samples: number, sampleRate: number) {
  return Math.round((samples / sampleRate) * 1000);
}

export async function maybeTranscribeNextSegment(opts: {
  session: Session;
  segmentMs?: number; // target latency per segment
  maxSegmentMs?: number;
}) {
  const { session } = opts;
  if (session.inFlight) return null;
  if (session.status !== "streaming" && session.status !== "finalizing")
    return null;

  const segmentMs = opts.segmentMs ?? 1000;
  const maxSegmentMs = opts.maxSegmentMs ?? 1500;

  const bytesPerSample = 2; // PCM16LE mono
  const targetSamples = Math.floor((segmentMs / 1000) * session.sampleRate);
  const maxSamples = Math.floor((maxSegmentMs / 1000) * session.sampleRate);

  const availableSamples = Math.floor(session.buffer.length / bytesPerSample);
  if (availableSamples < targetSamples && session.status !== "finalizing")
    return null;

  const takeSamples =
    session.status === "finalizing"
      ? Math.min(availableSamples, maxSamples)
      : Math.min(availableSamples, maxSamples);
  if (takeSamples <= 0) return null;

  const takeBytes = takeSamples * bytesPerSample;
  const pcm = session.buffer.subarray(0, takeBytes);
  session.buffer = session.buffer.subarray(takeBytes);

  const chunkStartMs = msFromSamples(session.processedSamples, session.sampleRate);
  const chunkEndMs = msFromSamples(
    session.processedSamples + takeSamples,
    session.sampleRate
  );

  session.inFlight = true;
  try {
    const result = await transcribePcm16Mono({
      pcm16le: pcm,
      sampleRate: session.sampleRate,
      language: "pt"
    });

    session.processedSamples += takeSamples;

    // If Deepgram returns word timings, map them into absolute ms.
    const resolvedSegments: TranscriptSegment[] =
      result.segments.length > 0
        ? result.segments
            .filter((s) => s.text.trim().length > 0)
            .map((s, i) => ({
              index: session.segments.length + i,
              startMs: chunkStartMs + Math.round(s.startSec * 1000),
              endMs: chunkStartMs + Math.round(s.endSec * 1000),
              text: s.text.trim(),
              isFinal: session.status === "finalizing"
            }))
        : [
            {
              index: session.segments.length,
              startMs: chunkStartMs,
              endMs: chunkEndMs,
              text: result.text,
              isFinal: session.status === "finalizing"
            }
          ];

    const normalize = (t: string) =>
      t
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[¡!¿?.,;:…]/g, "")
        .replace(/\s+/g, " ")
        .trim();

    const REPEAT_WINDOW_MS = 8000;
    const storedSegments: TranscriptSegment[] = [];
    for (const seg of resolvedSegments) {
      const n = normalize(seg.text);
      if (!n) continue;

      const isEcho = session.segments.some(
        (prev) =>
          normalize(prev.text) === n &&
          seg.startMs - prev.startMs >= 0 &&
          seg.startMs - prev.startMs < REPEAT_WINDOW_MS
      );
      if (isEcho) continue;

      const attempt = await matchSignsDetailed(seg.text);
      const signs = attempt.signs.filter((sign) => {
        const recentlyPlayed = session.emittedSigns.some(
          (prev) => prev.id === sign.id && seg.startMs - prev.atMs < REPEAT_WINDOW_MS
        );
        return !recentlyPlayed;
      });

      for (const sign of signs) {
        session.emittedSigns.push({ id: sign.id, atMs: seg.startMs });
      }
      storedSegments.push({
        ...seg,
        isFinal: false,
        signs,
        repaired: attempt.repaired,
        unmatched: attempt.unmatched,
        matched: signs.length > 0
      });
    }

    session.segments.push(...storedSegments);
    session.lastPartialText = storedSegments.map((s) => s.text).join(" ").trim();
    return { partialText: session.lastPartialText, segments: storedSegments };
  } catch (e) {
    session.status = "error";
    session.lastError = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    session.inFlight = false;
  }
}

export async function finalizeSession(session: Session) {
  if (session.status === "finished") return session;
  if (session.status === "error") return session;
  session.status = "finalizing";

  // Drain remaining audio.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const before = session.buffer.length;
    const res = await maybeTranscribeNextSegment({
      session,
      segmentMs: 1,
      maxSegmentMs: 1500
    });
    if (!res && session.buffer.length === before) break;
    if (session.buffer.length === 0) break;
  }

  // Mark all stored segments as final + basic punctuation.
  session.segments = session.segments.map((s) => ({
    ...s,
    isFinal: true,
    text: basicPunctuateFinal(s.text)
  }));
  session.status = "finished";
  return session;
}

