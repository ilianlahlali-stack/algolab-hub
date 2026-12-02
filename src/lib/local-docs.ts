/** Documents joints à l'Assistant : lus et découpés dans le navigateur, jamais envoyés à nos serveurs. */
export type LocalDoc = { id: string; name: string; text: string; truncated: boolean };

const MAX_FILE_MB = 20;
const MAX_PDF_PAGES = 200;
export const MAX_TEXT = 120_000;
export const ACCEPTED = ".pdf,.txt,.md,application/pdf,text/plain,text/markdown";

export function toDoc(name: string, raw: string): LocalDoc {
  const text = raw.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error(`« ${name} » ne contient pas de texte lisible (PDF scanné ou fichier vide).`);
  return { id: crypto.randomUUID(), name, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
}

async function pdfText(data: ArrayBuffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
  const task = pdfjs.getDocument({ data });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    let length = 0;
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES) && length <= MAX_TEXT; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      const page = content.items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("");
      pages.push(page);
      length += page.length;
    }
    // Une page au-delà de la limite : le texte est signalé comme tronqué.
    return pages.join("\n\n") + (pdf.numPages > MAX_PDF_PAGES ? " ".repeat(MAX_TEXT) + "…" : "");
  } finally {
    await task.destroy();
  }
}

export async function readLocalFile(name: string, blob: Blob): Promise<LocalDoc> {
  if (blob.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`« ${name} » dépasse ${MAX_FILE_MB} Mo.`);
  if (blob.type === "application/pdf" || /\.pdf$/i.test(name)) return toDoc(name, await pdfText(await blob.arrayBuffer()));
  if (blob.type.startsWith("text/") || /\.(txt|md)$/i.test(name)) return toDoc(name, await blob.text());
  throw new Error(`« ${name} » : format non pris en charge (PDF, texte ou Google Doc).`);
}

/** Découpe en morceaux d'au plus « size » caractères, de préférence entre deux paragraphes ou deux lignes. */
export function chunk(text: string, size: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const window = rest.slice(0, size);
    let cut = window.lastIndexOf("\n\n");
    if (cut < size / 2) cut = window.lastIndexOf("\n");
    if (cut < size / 2) cut = window.lastIndexOf(" ");
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
