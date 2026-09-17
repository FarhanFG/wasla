import { readdir } from "node:fs/promises";
import path from "node:path";

export type SignClip = {
  id: string;
  gloss: string;
  labelPt: string;
  detected: string;
  src: string;
  category: string;
};

export type SignRecord = {
  id: string;
  gloss: string;
  category: string;
  filePath: string;
};

export type MatchAttempt = {
  original: string;
  repaired: string;
  signs: SignClip[];
  unmatched: string[];
  ok: boolean;
};

function fold(input: string) {
  return input
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(gloss: string) {
  return fold(gloss).replace(/\s+/g, "-");
}

/** Portuguese (and extra English) phrases that map onto Dataset English filenames. */
const ALIASES: Record<string, string[]> = {
  Hello: ["olá", "ola", "oi", "eai", "e aí", "fala", "hello", "hi"],
  "Thank you": ["obrigado", "obrigada", "valeu", "muito obrigado", "muito obrigada", "thanks", "thank you"],
  Please: ["por favor", "pfv", "please"],
  Sorry: ["desculpa", "desculpe", "desculpas", "perdão", "perdao", "foi mal", "sorry"],
  Yes: ["sim", "isso", "uhum", "yes"],
  No: ["não", "nao", "nope", "no"],
  Okay: ["okay", "ok", "tá", "ta", "beleza", "tranquilo"],
  Mother: ["mãe", "mae", "mamãe", "mamae", "mother", "mom"],
  Father: ["pai", "papai", "father", "dad"],
  Child: ["criança", "crianca", "neném", "nenem", "child"],
  Family: ["família", "familia", "family"],
  Friend: ["amigo", "amiga", "amigos", "friend"],
  What: ["o que", "o quê", "oque", "what"],
  Where: ["onde", "aonde", "where"],
  When: ["quando", "when"],
  Who: ["quem", "who"],
  Why: ["por que", "porque", "por quê", "why"],
  How: ["como", "how"],
  Understand: ["entender", "entendi", "entende", "entendeu", "compreender", "compreendi", "understand"],
  Now: ["agora", "now"],
  Later: ["depois", "mais tarde", "logo", "later"],
  Tomorrow: ["amanhã", "amanha", "tomorrow"],
  Yesterday: ["ontem", "yesterday"],
  Morning: ["manhã", "manha", "bom dia", "morning"],
  Afternoon: ["tarde", "boa tarde", "afternoon"],
  Night: ["noite", "boa noite", "night"],
  One: ["um", "uma", "número um", "numero um", "one"],
  Nine: ["nove", "número nove", "numero nove", "nine"],
  Twenty: ["vinte", "número vinte", "numero vinte", "twenty"],
  Come: ["vem", "venha", "vir", "chegue", "venham"],
  Go: ["vai", "vá", "ir", "vamos", "go"],
  Eat: ["comer", "comi", "comendo", "comemos", "eat"],
  Give: ["dá", "da", "dar", "dê", "de", "give"],
  Take: ["pega", "pegar", "pegue", "peguei", "peguem", "pega aí", "toma", "tomar", "leve", "take"],
  See: ["ver", "vê", "ve", "olha", "olhar", "see"],
  Listen: ["ouvir", "ouve", "escuta", "escutar", "listen"],
  Left: ["esquerda", "à esquerda", "a esquerda", "left"],
  Up: ["cima", "acima", "para cima", "up"],
  Down: ["baixo", "abaixo", "para baixo", "down"],
  Here: ["aqui", "cá", "ca", "here"],
  Enter: ["entrar", "entra", "entre", "enter"],
  Water: ["água", "agua", "beber", "bebe", "bebi", "water"],
  Help: ["ajuda", "ajudar", "me ajuda", "me ajude", "socorro", "help"],
  Bathroom: ["banheiro", "toalete", "wc", "lavabo", "bathroom"],
  Pain: ["dor", "dói", "doi", "doendo", "doente de dor", "pain"],
  Hospital: ["hospital"],
  Doctor: ["médico", "medico", "doutor", "doutora", "doctor"],
  Sick: ["doente", "enjoado", "enjoada", "mal", "sick"],
  Stop: ["pare", "parar", "para", "stop"],
  Wait: ["espera", "esperar", "aguarde", "aguarda", "wait"],
  Food: ["comida", "alimento", "alimentos", "food"],
  Home: ["casa", "lar", "em casa", "home"],
  Phone: ["telefone", "celular", "telemóvel", "telemovel", "phone"],
  Money: ["dinheiro", "grana", "money"],
  Work: ["trabalho", "trabalhar", "serviço", "servico", "work"],
  School: ["escola", "colégio", "colegio", "school"],
  Document: ["documento", "documentos", "papel", "papéis", "papeis", "document"],
  Appointment: ["consulta", "compromisso", "agendamento", "appointment"],
  Happy: ["feliz", "alegre", "contente", "happy"],
  Sad: ["triste", "sad"],
  Hungry: ["fome", "faminto", "faminta", "com fome", "estou com fome", "to com fome", "tô com fome", "hungry"],
  Thirsty: ["sede", "com sede", "sedento", "thirsty"],
  Tired: ["cansado", "cansada", "exausto", "tired"],
  Afraid: ["medo", "com medo", "estou com medo", "to com medo", "tô com medo", "assustado", "assustada", "afraid"],
  Fine: ["bem", "tudo bem", "estou bem", "tô bem", "to bem", "fine"],
  Emergency: ["emergência", "emergencia", "urgência", "urgencia", "emergency"],
  Injury: ["ferimento", "ferida", "machucado", "lesão", "lesao", "injury"],
  Bleeding: ["sangrando", "sangramento", "sangue", "bleeding"],
  Danger: ["perigo", "perigoso", "perigosa", "danger"],
  Decision: ["decisão", "decisao", "decidir", "decisões", "decisoes", "decision"],
  Freedom: ["liberdade", "freedom"],
  Impossible: ["impossível", "impossivel", "não dá", "nao da", "impossible"],
  Responsibility: ["responsabilidade", "responsável", "responsavel", "responsibility"]
};

/** Short/ambiguous tokens that should only match a whole utterance. */
const WEAK_ALIASES = new Set([
  "um",
  "uma",
  "que",
  "para",
  "da",
  "do",
  "de",
  "mal",
  "ta",
  "tá",
  "ok",
  "no",
  "see",
  "go",
  "vir",
  "ir",
  "come",
  "comer"
]);

/** Portuguese labels shown in the demo (English Dataset filenames stay as ids). */
const GLOSS_PT: Record<string, string> = {
  Hello: "Olá",
  "Thank you": "Obrigado",
  Please: "Por favor",
  Sorry: "Desculpa",
  Yes: "Sim",
  No: "Não",
  Okay: "Ok",
  Mother: "Mãe",
  Father: "Pai",
  Child: "Criança",
  Family: "Família",
  Friend: "Amigo",
  What: "O que",
  Where: "Onde",
  When: "Quando",
  Who: "Quem",
  Why: "Por que",
  How: "Como",
  Understand: "Entender",
  Now: "Agora",
  Later: "Depois",
  Tomorrow: "Amanhã",
  Yesterday: "Ontem",
  Morning: "Manhã",
  Afternoon: "Tarde",
  Night: "Noite",
  One: "Um",
  Nine: "Nove",
  Twenty: "Vinte",
  Come: "Vir",
  Go: "Ir",
  Eat: "Comer",
  Give: "Dar",
  Take: "Pegar",
  See: "Ver",
  Listen: "Ouvir",
  Left: "Esquerda",
  Up: "Cima",
  Down: "Baixo",
  Here: "Aqui",
  Enter: "Entrar",
  Water: "Água",
  Help: "Ajuda",
  Bathroom: "Banheiro",
  Hospital: "Hospital",
  Doctor: "Médico",
  Sick: "Doente",
  Stop: "Parar",
  Wait: "Esperar",
  Food: "Comida",
  Home: "Casa",
  Phone: "Telefone",
  Money: "Dinheiro",
  Work: "Trabalho",
  School: "Escola",
  Document: "Documento",
  Appointment: "Consulta",
  Happy: "Feliz",
  Sad: "Triste",
  Hungry: "Fome",
  Thirsty: "Sede",
  Tired: "Cansado",
  Afraid: "Medo",
  Fine: "Bem",
  Emergency: "Emergência",
  Injury: "Ferimento",
  Bleeding: "Sangramento",
  Danger: "Perigo",
  Decision: "Decisão",
  Freedom: "Liberdade",
  Impossible: "Impossível",
  Responsibility: "Responsabilidade",
  Pain: "Dor"
};

/** Known ASR confusions in this catalog (applied before dictionary match). */
const ASR_REPAIRS: [RegExp, string][] = [
  [/\bbanheira\b/g, "banheiro"],
  [/\bcome fome\b/g, "com fome"],
  [/\bcome medo\b/g, "com medo"],
  [/\bcom come\b/g, "com fome"],
  [/\bcom fomi\b/g, "com fome"],
  [/\bmanha mae\b/g, "mae"],
  [/\bmae manha\b/g, "mae"]
];

export function labelPtForGloss(gloss: string) {
  return GLOSS_PT[gloss] || gloss;
}

export function repairAsrText(text: string) {
  let folded = fold(text);
  if (!folded) return folded;
  for (const [pattern, replacement] of ASR_REPAIRS) {
    folded = folded.replace(pattern, replacement);
  }
  return folded;
}

export function listBoostTerms() {
  const terms = new Set<string>([
    "mãe",
    "mae",
    "manhã",
    "manha",
    "banheiro",
    "criança",
    "crianca",
    "com fome",
    "com medo",
    "ajuda",
    "ajudar",
    "decisão",
    "decisao",
    "pegue",
    "pegar",
    "olá",
    "obrigado",
    "água",
    "agua",
    "dor"
  ]);
  for (const aliases of Object.values(ALIASES)) {
    for (const alias of aliases) {
      const phrase = fold(alias);
      if (phrase.length >= 4) terms.add(alias);
    }
  }
  return [...terms];
}

let catalog: SignRecord[] | null = null;
let byId = new Map<string, SignRecord>();
let byGlossFold = new Map<string, SignRecord>();
let phraseTable: { phrase: string; gloss: string; weak: boolean }[] = [];

function datasetRoot() {
  return path.join(process.cwd(), "Dataset");
}

async function walkMp4(dir: string, acc: string[] = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkMp4(full, acc);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".mp4")) acc.push(full);
  }
  return acc;
}

export async function loadSignCatalog(): Promise<SignRecord[]> {
  if (catalog) return catalog;
  const root = datasetRoot();
  const files = await walkMp4(root);
  const records: SignRecord[] = [];

  for (const filePath of files) {
    const base = path.basename(filePath, ".mp4");
    const gloss = base.replace(/_Articulador\d+$/i, "").trim();
    if (!gloss) continue;
    const rel = path.relative(root, filePath);
    const category = rel.split(path.sep)[0]?.replace(/^Move-\s*/i, "") || "Dataset";
    records.push({
      id: slugify(gloss),
      gloss,
      category,
      filePath
    });
  }

  records.sort((a, b) => a.gloss.localeCompare(b.gloss));
  catalog = records;
  byId = new Map(records.map((r) => [r.id, r]));
  byGlossFold = new Map(records.map((r) => [fold(r.gloss), r]));

  const skipEnglishPhrase = new Set([
    "come",
    "go",
    "see",
    "no",
    "one",
    "fine",
    "stop",
    "now",
    "left",
    "take",
    "give"
  ]);
  const rows: { phrase: string; gloss: string; weak: boolean }[] = [];
  for (const rec of records) {
    const glossPhrase = fold(rec.gloss);
    if (glossPhrase && !skipEnglishPhrase.has(glossPhrase)) {
      rows.push({ phrase: glossPhrase, gloss: rec.gloss, weak: false });
    }
    for (const alias of ALIASES[rec.gloss] || []) {
      const phrase = fold(alias);
      if (!phrase) continue;
      rows.push({ phrase, gloss: rec.gloss, weak: WEAK_ALIASES.has(alias) || WEAK_ALIASES.has(phrase) });
    }
  }
  phraseTable = rows.sort((a, b) => b.phrase.length - a.phrase.length || a.gloss.localeCompare(b.gloss));
  return records;
}

export function getSignById(id: string) {
  return byId.get(id) || null;
}

export function clipPayload(record: SignRecord, detected: string): SignClip {
  return {
    id: record.id,
    gloss: record.gloss,
    labelPt: labelPtForGloss(record.gloss),
    detected,
    src: `/api/signs/clip/${encodeURIComponent(record.id)}`,
    category: record.category
  };
}

function matchDictionary(text: string): { signs: SignClip[]; unmatched: string[]; repaired: string } {
  const repaired = repairAsrText(text);
  if (!repaired) return { signs: [], unmatched: [], repaired };
  const hits: SignClip[] = [];
  const unmatched: string[] = [];
  let i = 0;
  const tokens = repaired.split(" ");

  while (i < tokens.length) {
    let matched: { gloss: string; len: number; detected: string } | null = null;
    for (let len = tokens.length - i; len >= 1; len--) {
      const slice = tokens.slice(i, i + len).join(" ");
      const row = phraseTable.find((p) => p.phrase === slice);
      if (!row) continue;
      if (row.weak && repaired !== row.phrase) continue;
      const rec = byGlossFold.get(fold(row.gloss));
      if (!rec) continue;
      matched = { gloss: row.gloss, len, detected: slice };
      break;
    }
    if (matched) {
      const rec = byGlossFold.get(fold(matched.gloss));
      if (rec) hits.push(clipPayload(rec, matched.detected));
      i += matched.len;
    } else {
      unmatched.push(tokens[i]);
      i += 1;
    }
  }

  return { signs: hits, unmatched, repaired };
}

export async function matchSignsFromText(text: string): Promise<SignClip[]> {
  const detailed = await matchSignsDetailed(text);
  return detailed.signs;
}

export async function matchSignsDetailed(text: string): Promise<MatchAttempt> {
  await loadSignCatalog();
  const { signs, unmatched, repaired } = matchDictionary(text);
  return {
    original: text,
    repaired,
    signs,
    unmatched,
    ok: signs.length > 0
  };
}
