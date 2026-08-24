export function basicPunctuateFinal(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;

  // Capitalize first letter if it's a letter.
  const capitalized = trimmed.replace(/^\p{L}/u, (m) => m.toUpperCase());

  // Ensure trailing punctuation for final transcripts.
  if (/[.!?…]$/.test(capitalized)) return capitalized;
  return `${capitalized}.`;
}

