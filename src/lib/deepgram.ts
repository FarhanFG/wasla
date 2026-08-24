import { pcm16ToWavBuffer } from "./wav";

export type SttSegment = {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
};

export type SttResult = {
  text: string;
  segments: SttSegment[];
};

type DeepgramWord = {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
};

type DeepgramListenJson = {
  results?: {
    channels?: {
      alternatives?: {
        transcript?: string;
        words?: DeepgramWord[];
      }[];
    }[];
  };
};

export function requireDeepgramKey() {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) throw new Error("Missing DEEPGRAM_API_KEY");
  return key;
}

export async function transcribePcm16Mono(opts: {
  pcm16le: Buffer;
  sampleRate: number;
  language?: string;
}): Promise<SttResult> {
  const apiKey = requireDeepgramKey();
  const wav = pcm16ToWavBuffer({
    pcm16le: opts.pcm16le,
    sampleRate: opts.sampleRate,
    channels: 1
  });

  const language = opts.language === "pt" ? "pt-BR" : opts.language || "pt-BR";
  const params = new URLSearchParams({
    model: "nova-3",
    language,
    smart_format: "true",
    punctuate: "true"
  });

  const res = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
    method: "POST",
    headers: {
      Authorization: `Token ${apiKey}`,
      "Content-Type": "audio/wav"
    },
    body: wav
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Deepgram transcription failed (${res.status}): ${body.slice(0, 500)}`
    );
  }

  const raw = await res.text();
  if (raw.trim().startsWith("<")) {
    throw new Error(
      "Deepgram returned an HTML page instead of JSON. Check DEEPGRAM_API_KEY."
    );
  }

  let json: DeepgramListenJson;
  try {
    json = JSON.parse(raw) as DeepgramListenJson;
  } catch {
    throw new Error(`Deepgram returned non-JSON: ${raw.slice(0, 200)}`);
  }

  const alt = json.results?.channels?.[0]?.alternatives?.[0];
  const text = (alt?.transcript || "").trim();
  const words = alt?.words || [];
  const segments = text
    ? [
        {
          index: 0,
          startSec: typeof words[0]?.start === "number" ? words[0].start : 0,
          endSec:
            typeof words[words.length - 1]?.end === "number"
              ? words[words.length - 1].end
              : 0,
          text
        }
      ]
    : [];

  return { text, segments };
}
