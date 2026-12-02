/** Choisit les extraits à joindre à une question. Tout se passe dans le navigateur. */
import { chunk, type LocalDoc } from "@/lib/local-docs";

export type Source = { title: string; text: string };

/** Le modèle a une fenêtre de 4 096 jetons : on garde les extraits sous environ 1 500 jetons. */
const MAX_CHARS = 4500;
const MAX_PER_SOURCE = 1600;
const PASSAGE = 1200;

const words = (s: string) =>
  new Set(
    s
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3),
  );

function score(question: Set<string>, s: Source): number {
  const title = words(s.title);
  const body = words(s.text);
  let n = 0;
  for (const w of question) n += (title.has(w) ? 3 : 0) + (body.has(w) ? 1 : 0);
  return n;
}

function fill(candidates: Source[]): Source[] {
  const out: Source[] = [];
  let left = MAX_CHARS;
  for (const s of candidates) {
    if (left < 200) break;
    const text = s.text.slice(0, Math.min(MAX_PER_SOURCE, left));
    if (!text.trim()) continue;
    out.push({ title: s.title, text });
    left -= text.length;
  }
  return out;
}

export function pickSources(question: string, agenda: Source, documents: Source[]): Source[] {
  const q = words(question);
  const ranked = documents
    .map((d) => ({ d, n: score(q, d) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n);
  return fill([agenda, ...ranked.map((r) => r.d)]);
}

/**
 * Passages des fichiers joints : ceux qui partagent des mots avec la question, puis, pour compléter,
 * la fin (les dernières entrées d'un journal) et le début de chaque fichier.
 */
export function pickPassages(question: string, files: LocalDoc[]): Source[] {
  const q = words(question);
  const perFile = files.map((f) => {
    const parts = chunk(f.text, PASSAGE);
    return parts.map((text, i) => ({ title: parts.length > 1 ? `${f.name} (partie ${i + 1}/${parts.length})` : f.name, text }));
  });
  const matching = perFile
    .flat()
    .map((s) => ({ s, n: score(q, { title: "", text: s.text }) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((r) => r.s);
  const edges = [...perFile.map((p) => p.at(-1)!), ...perFile.map((p) => p[0])];
  return fill([...new Set([...matching.slice(0, 2), ...edges, ...matching.slice(2)])]);
}
