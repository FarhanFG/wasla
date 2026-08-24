import { NextRequest, NextResponse } from "next/server";
import { assertApiKey } from "@/src/lib/auth";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = assertApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.message }, { status: auth.status });

  return NextResponse.json({
    ok: true,
    now: Date.now(),
    hasDeepgramKey: Boolean(process.env.DEEPGRAM_API_KEY),
    language: "pt-BR",
    audio: { sampleRateHz: 16000, channels: 1, encoding: "pcm_s16le" }
  });
}

