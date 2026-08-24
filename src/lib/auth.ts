import { NextRequest } from "next/server";

function getExpectedApiKey() {
  // Prefer a dedicated client API key; fallback keeps local dev simple.
  return process.env.WASLA_API_KEY || process.env.DEEPGRAM_API_KEY || "";
}

export function assertApiKey(req: NextRequest) {
  const expected = getExpectedApiKey();
  if (!expected) {
    return {
      ok: false as const,
      status: 500,
      message:
        "Server misconfigured: set WASLA_API_KEY (recommended) or DEEPGRAM_API_KEY."
    };
  }
  const provided =
    req.headers.get("x-api-key") ||
    (req.headers.get("authorization")?.startsWith("Bearer ")
      ? req.headers.get("authorization")?.slice("Bearer ".length)
      : null);

  if (!provided || provided !== expected) {
    return { ok: false as const, status: 401, message: "Unauthorized" };
  }
  return { ok: true as const };
}

export function isAuthorizedUpgrade(headers: Record<string, string | string[]>) {
  const expected = getExpectedApiKey();
  if (!expected) return false;
  const xApiKey = Array.isArray(headers["x-api-key"])
    ? headers["x-api-key"][0]
    : headers["x-api-key"];
  const auth = Array.isArray(headers["authorization"])
    ? headers["authorization"][0]
    : headers["authorization"];
  const bearer =
    auth && auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  const protoHeader = Array.isArray(headers["sec-websocket-protocol"])
    ? headers["sec-websocket-protocol"][0]
    : headers["sec-websocket-protocol"];
  // Browser WS can’t set arbitrary headers; allow sending api key as a subprotocol entry:
  // new WebSocket(url, ["wasla", "<apiKey>"])
  const protoKey =
    typeof protoHeader === "string"
      ? protoHeader
          .split(",")
          .map((s) => s.trim())
          .find((p) => p && p !== "wasla")
      : "";

  return xApiKey === expected || bearer === expected || protoKey === expected;
}

