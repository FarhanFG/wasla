import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { getSignById, loadSignCatalog } from "@/src/lib/signs";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  await loadSignCatalog();
  const { id } = await ctx.params;
  const clip = getSignById(decodeURIComponent(id));
  if (!clip) return new NextResponse("Not found", { status: 404 });

  const fileStat = await stat(clip.filePath);
  const fileSize = fileStat.size;
  const range = req.headers.get("range");
  const contentType = "video/mp4";

  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    if (!m) return new NextResponse("Invalid range", { status: 416 });
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : fileSize - 1;
    if (start >= fileSize || end >= fileSize || start > end) {
      return new NextResponse("Range not satisfiable", {
        status: 416,
        headers: { "Content-Range": `bytes */${fileSize}` }
      });
    }
    const stream = createReadStream(clip.filePath, { start, end });
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600"
      }
    });
  }

  const stream = createReadStream(clip.filePath);
  return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(fileSize),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600"
    }
  });
}
