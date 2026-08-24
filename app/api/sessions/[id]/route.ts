import { NextRequest, NextResponse } from "next/server";
import { assertApiKey } from "@/src/lib/auth";
import { finalizeSession, getSession } from "@/src/lib/sessions";

export const runtime = "nodejs";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = assertApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.message }, { status: auth.status });

  const { id } = await ctx.params;
  const session = getSession(id);
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    sessionId: session.id,
    status: session.status,
    createdAt: session.createdAt,
    segments: session.segments,
    lastPartialText: session.lastPartialText,
    lastError: session.lastError
  });
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const auth = assertApiKey(req);
  if (!auth.ok) return NextResponse.json({ error: auth.message }, { status: auth.status });

  const { id } = await ctx.params;
  const session = getSession(id);
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await finalizeSession(session);
  const fullText = session.segments.map((s) => s.text).join(" ").trim();

  return NextResponse.json({
    sessionId: session.id,
    status: session.status,
    finalText: fullText,
    segments: session.segments
  });
}

