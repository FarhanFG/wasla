import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { assertApiKey } from "@/src/lib/auth";
import { createSession, listSessions } from "@/src/lib/sessions";
import { requireDeepgramKey } from "@/src/lib/deepgram";

export const runtime = "nodejs";

const CreateBody = z
  .object({
    sampleRate: z.number().int().positive().optional()
  })
  .optional();

export async function POST(req: NextRequest) {
  const auth = assertApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.message }, { status: auth.status });

  const body = CreateBody.safeParse(await req.json().catch(() => undefined));
  if (!body.success) {
    return NextResponse.json(
      { error: "Invalid body", issues: body.error.issues },
      { status: 400 }
    );
  }

  try {
    requireDeepgramKey();
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 }
    );
  }

  const session = createSession({
    sampleRate: body.data?.sampleRate ?? 16000
  });

  const host = req.headers.get("host") || "localhost:3001";
  const proto = process.env.NODE_ENV === "production" ? "wss" : "ws";
  const wsUrl = `${proto}://${host}/api/stream?sessionId=${session.id}`;

  return NextResponse.json({
    sessionId: session.id,
    status: session.status,
    wsUrl,
    audio: { sampleRateHz: session.sampleRate, channels: 1, encoding: "pcm_s16le" }
  });
}

export async function GET(req: NextRequest) {
  const auth = assertApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.message }, { status: auth.status });
  return NextResponse.json({ sessions: listSessions() });
}
