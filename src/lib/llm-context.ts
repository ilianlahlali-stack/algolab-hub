/** Choisit, dans le contenu du portail, les extraits à joindre à une question. Tout se passe dans le navigateur. */
export type Source = { title: string; text: string };

/** Le modèle a une fenêtre de 4 096 jetons : on garde les extraits sous environ 1 500 jetons. */
const MAX_CHARS = 4500;
const MAX_PER_SOURCE = 1600;

const words = (s: string) =>
  new Set(
    s
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3),
  );

export function pickSources(question: string, agenda: Source, documents: Source[]): Source[] {
  const q = words(question);
  const ranked = documents
    .map((d) => {
      const title = words(d.title);
      const body = words(d.text);
      let score = 0;
      for (const w of q) score += (title.has(w) ? 3 : 0) + (body.has(w) ? 1 : 0);
      return { d, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  const out: Source[] = [];
  let left = MAX_CHARS;
  for (const s of [agenda, ...ranked.map((r) => r.d)]) {
    if (left < 200) break;
    const text = s.text.slice(0, Math.min(MAX_PER_SOURCE, left));
    if (!text.trim()) continue;
    out.push({ title: s.title, text });
    left -= text.length;
  }
  return out;
}
