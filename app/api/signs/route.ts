import { NextRequest, NextResponse } from "next/server";
import { loadSignCatalog, matchSignsDetailed, labelPtForGloss } from "@/src/lib/signs";

export const runtime = "nodejs";

export async function GET() {
  const catalog = await loadSignCatalog();
  return NextResponse.json({
    count: catalog.length,
    signs: catalog.map((s) => ({
      id: s.id,
      gloss: s.gloss,
      labelPt: labelPtForGloss(s.gloss),
      category: s.category,
      src: `/api/signs/clip/${encodeURIComponent(s.id)}`
    }))
  });
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { text?: string } | null;
  const text = body?.text?.trim() || "";
  if (!text) return NextResponse.json({ error: "Missing text" }, { status: 400 });
  const attempt = await matchSignsDetailed(text);
  return NextResponse.json({
    text: attempt.original,
    repaired: attempt.repaired,
    signs: attempt.signs,
    unmatched: attempt.unmatched,
    ok: attempt.ok
  });
}
