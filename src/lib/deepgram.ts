import { pcm16ToWavBuffer } from "./wav";
import { listBoostTerms, loadSignCatalog } from "./signs";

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
  const baseParams = {
    model: "nova-3",
    language,
    smart_format: "true",
    punctuate: "true",
    filler_words: "false"
  };

  const boosted = new URLSearchParams(baseParams);
  boosted.append("replace", "banheira:banheiro");
  const priority = [
    "mãe",
    "manhã",
    "banheiro",
    "criança",
    "com fome",
    "com medo",
    "ajuda",
    "decisão",
    "pegue",
    "água"
  ];
  try {
    await loadSignCatalog();
    for (const term of [...priority, ...listBoostTerms()].slice(0, 24)) {
      boosted.append("keyterm", term);
    }
  } catch {
    for (const term of priority) boosted.append("keyterm", term);
  }

  const parseBody = async (res: Response) => {
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`Deepgram transcription failed (${res.status}): ${raw.slice(0, 500)}`);
    }
    if (raw.trim().startsWith("<")) {
      throw new Error(
        "Deepgram returned an HTML page instead of JSON. Check DEEPGRAM_API_KEY."
      );
    }
    try {
      return JSON.parse(raw) as DeepgramListenJson;
    } catch {
      throw new Error(`Deepgram returned non-JSON: ${raw.slice(0, 200)}`);
    }
  };

  const post = (params: URLSearchParams) =>
    fetch(`https://api.deepgram.com/v1/listen?${params}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": "audio/wav"
      },
      body: wav
    });

  let json: DeepgramListenJson;
  const first = await post(boosted);
  if (first.ok) {
    json = await parseBody(first);
  } else {
    const fallback = await post(new URLSearchParams(baseParams));
    json = await parseBody(fallback);
  }

  const alt = json.results?.channels?.[0]?.alternatives?.[0];
  const text = (alt?.transcript || "").trim();
  const words = alt?.words || [];
  const firstWord = words[0];
  const lastWord = words[words.length - 1];
  const segments: SttSegment[] = text
    ? [
        {
          index: 0,
          startSec: typeof firstWord?.start === "number" ? firstWord.start : 0,
          endSec: typeof lastWord?.end === "number" ? lastWord.end : 0,
          text
        }
      ]
    : [];

  return { text, segments };
}
