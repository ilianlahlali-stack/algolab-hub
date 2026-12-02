"use client";

import type { MLCEngineInterface } from "@mlc-ai/web-llm";
import { useEffect, useRef, useState } from "react";
import { Attachments } from "@/components/attachments";
import type { PickerConfig } from "@/lib/google-picker";
import { pickPassages, pickSources, type Source } from "@/lib/llm-context";
import { chunk, type LocalDoc } from "@/lib/local-docs";

/** Tailles de téléchargement : somme des fichiers de poids publiés sur Hugging Face. */
const MODELS = [
  { id: "Llama-3.2-1B-Instruct", label: "Léger · Llama 3.2 1B", size: "environ 0,7 Go", gb: 0.7 },
  { id: "Qwen2.5-1.5B-Instruct", label: "Équilibré · Qwen 2.5 1,5B", size: "environ 0,9 Go", gb: 0.87 },
  { id: "Qwen2.5-3B-Instruct", label: "Meilleur · Qwen 2.5 3B", size: "environ 1,7 Go", gb: 1.74 },
];

type Message = { role: "user" | "assistant"; content: string; sources?: string[] };
type Gpu = { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> };

// Gardé hors du composant : changer d'onglet dans l'app ne recharge pas le modèle.
let loaded: { id: string; engine: MLCEngineInterface; worker: Worker } | null = null;

function unload() {
  loaded?.worker.terminate();
  loaded = null;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isDamagedCache = (e: unknown) => /shard size|tensor-cache/i.test(errorText(e));

/** Retire du cache les morceaux du modèle arrivés vides (téléchargement interrompu). Renvoie leur nombre. */
async function dropEmptyShards(modelId: string): Promise<number> {
  const cache = await caches.open("webllm/model");
  let removed = 0;
  for (const request of await cache.keys()) {
    if (!request.url.includes(`/${modelId}/`)) continue;
    const response = await cache.match(request);
    if (!response || (await response.blob()).size === 0) {
      await cache.delete(request);
      removed++;
    }
  }
  return removed;
}

/** Taille d'un morceau à résumer, et du texte maximal repris dans la synthèse finale. */
const SUMMARY_CHUNK = 3500;

export function AssistantChat({
  agenda,
  documents,
  picker = null,
  email = "",
}: {
  agenda: Source;
  documents: Source[];
  picker?: PickerConfig | null;
  email?: string;
}) {
  const [files, setFiles] = useState<LocalDoc[]>([]);
  const [step, setStep] = useState("");
  const stopped = useRef(false);
  const [support, setSupport] = useState<"checking" | "no" | "f16" | "f32">("checking");
  const [model, setModel] = useState(MODELS[1].id);
  const [ready, setReady] = useState<string | null>(null);
  const [cached, setCached] = useState(false);
  const [progress, setProgress] = useState<{ text: string; value: number } | null>(null);
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [useContext, setUseContext] = useState(true);
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  // Certaines cartes graphiques ne gèrent pas les calculs 16 bits : on prend alors la variante 32 bits.
  const fullId = `${model}-q4${support === "f32" ? "f32" : "f16"}_1-MLC`;

  useEffect(() => {
    let alive = true;
    (async () => {
      const gpu = (navigator as Navigator & { gpu?: Gpu }).gpu;
      const adapter = await gpu?.requestAdapter().catch(() => null);
      if (!alive) return;
      setSupport(!adapter ? "no" : adapter.features.has("shader-f16") ? "f16" : "f32");
      if (loaded) {
        setReady(loaded.id);
        const known = MODELS.find((m) => loaded!.id.startsWith(`${m.id}-`));
        if (known) setModel(known.id);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (support === "checking" || support === "no") return;
    let alive = true;
    import("@mlc-ai/web-llm")
      .then((m) => m.hasModelInCache(fullId))
      .then((v) => alive && setCached(v))
      .catch(() => alive && setCached(false));
    return () => {
      alive = false;
    };
  }, [fullId, support, ready]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages]);

  async function load() {
    setError("");
    setProgress({ text: "Préparation…", value: 0 });
    unload();
    setReady(null);
    let worker: Worker | null = null;
    try {
      const { CreateWebWorkerMLCEngine, deleteModelAllInfoInCache } = await import("@mlc-ai/web-llm");
      if (!cached) {
        const { quota, usage = 0 } = (await navigator.storage?.estimate?.()) ?? {};
        const needed = MODELS.find((m) => m.id === model)!.gb * 1.1;
        if (quota && (quota - usage) / 1e9 < needed)
          throw new Error(
            `ce navigateur n'accorde que ${((quota - usage) / 1e9).toFixed(1)} Go de stockage au site. Libère de la place, quitte la navigation privée ou choisis un modèle plus petit.`,
          );
      }
      const start = async () => {
        worker = new Worker(new URL("../lib/llm.worker.ts", import.meta.url), { type: "module" });
        return CreateWebWorkerMLCEngine(worker, fullId, {
          initProgressCallback: (p) => setProgress({ text: p.text, value: p.progress }),
        });
      };
      let engine: MLCEngineInterface;
      try {
        engine = await start();
      } catch (e) {
        if (!isDamagedCache(e)) throw e;
        // Un fichier du cache est vide ou incomplet : on le retire (ou tout le modèle à défaut) et on réessaie une fois.
        (worker as Worker | null)?.terminate();
        setProgress({ text: "Fichier incomplet détecté, nouveau téléchargement…", value: 0 });
        if ((await dropEmptyShards(fullId)) === 0) await deleteModelAllInfoInCache(fullId);
        engine = await start();
      }
      loaded = { id: fullId, engine, worker: worker! };
      setReady(fullId);
    } catch (e) {
      (worker as Worker | null)?.terminate();
      setError(
        isDamagedCache(e)
          ? "Le téléchargement arrive incomplet. Vérifie l'espace libre sur le disque et la connexion, puis réessaie, de préférence dans Chrome ou Edge hors navigation privée."
          : `Le modèle n'a pas pu être chargé : ${errorText(e)}`,
      );
    } finally {
      setProgress(null);
    }
  }

  async function remove() {
    setError("");
    try {
      if (loaded?.id === fullId) {
        unload();
        setReady(null);
      }
      const { deleteModelAllInfoInCache } = await import("@mlc-ai/web-llm");
      await deleteModelAllInfoInCache(fullId);
      setCached(false);
    } catch (e) {
      setError(`Suppression impossible : ${errorText(e)}`);
    }
  }

  const stop = () => {
    stopped.current = true;
    loaded?.engine.interruptGenerate();
  };

  /** Ajoute un échange au fil et renvoie la fonction qui écrit la réponse au fur et à mesure. */
  function open(question: string, sources: string[]) {
    setMessages((all) => [...all, { role: "user", content: question }, { role: "assistant", content: "", sources }]);
    return (text: string) => setMessages((all) => [...all.slice(0, -1), { ...all[all.length - 1], content: text }]);
  }

  async function answer(messages: { role: "system" | "user" | "assistant"; content: string }[], write: (t: string) => void) {
    let text = "";
    const stream = await loaded!.engine.chat.completions.create({ messages, stream: true, temperature: 0.3, max_tokens: 700 });
    for await (const part of stream) {
      text += part.choices[0]?.delta?.content ?? "";
      write(text);
    }
    if (!text) write("(réponse vide)");
  }

  async function run(question: string, sources: string[], work: (write: (t: string) => void) => Promise<void>) {
    setError("");
    setBusy(true);
    stopped.current = false;
    const write = open(question, sources);
    let written = "";
    try {
      await work((t) => write((written = t)));
      if (stopped.current && !written) write("(arrêté)");
    } catch (err) {
      write(written || "(pas de réponse)");
      setError(`Le modèle s'est arrêté : ${errorText(err)}`);
    } finally {
      setStep("");
      setBusy(false);
    }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const question = input.trim();
    if (!question || busy || !loaded) return;
    setInput("");

    // Des fichiers joints priment sur le contenu du portail : la place dans le modèle est comptée.
    const sources = files.length ? pickPassages(question, files) : useContext ? pickSources(question, agenda, documents) : [];
    const system = [
      "Tu es l'assistant d'un groupe d'étudiants qui enquête sur l'algorithme VisuDSN. Réponds en français, clairement et brièvement.",
      // Sans ces faits, un petit modèle invente la réponse quand on l'interroge sur lui-même.
      `À propos de toi : tu es le modèle ${MODELS.find((m) => loaded!.id.startsWith(`${m.id}-`))?.id ?? loaded.id}. Tu tournes en local, dans le navigateur de la personne, sur sa carte graphique (WebLLM et WebGPU). Ses questions ne sont envoyées à aucun serveur d'IA. Tu n'es pas VisuDSN.`,
      files.length
        ? sources.every((s) => s.title.endsWith("(document complet)"))
          ? "Les documents ci-dessous sont les fichiers joints par la personne, en entier."
          : "Les extraits ci-dessous viennent de fichiers joints par la personne. Tu n'en vois qu'une partie."
        : "Tu n'as pas lu les fichiers du Drive, dont les journaux d'enquête. Si on t'interroge sur leur contenu, dis qu'il faut les joindre dans « Documents à lire ». N'en déduis pas qu'ils n'existent pas.",
      sources.length
        ? `Pour les questions sur le projet, appuie-toi sur les extraits ci-dessous. Si la réponse n'y est pas, dis-le. N'invente rien.\n\n${sources.map((s) => `### ${s.title}\n${s.text}`).join("\n\n")}`
        : "Si tu ne sais pas, dis-le.",
    ].join("\n\n");
    // Seuls les derniers échanges sont renvoyés au modèle, pour rester dans sa fenêtre de contexte.
    const history = messages.slice(-2).map((m) => ({ role: m.role, content: m.content.slice(0, 900) }));

    await run(
      question,
      sources.map((s) => s.title),
      (write) => answer([{ role: "system", content: system }, ...history, { role: "user", content: question }], write),
    );
  }

  /** Résume un fichier entier : chaque morceau d'abord, puis une synthèse des notes obtenues. */
  async function summarize(doc: LocalDoc) {
    if (busy || !loaded) return;
    await run(`Résume « ${doc.name} »`, [doc.name], async (write) => {
      const condense = async (text: string) => {
        const r = await loaded!.engine.chat.completions.create({
          messages: [
            { role: "system", content: "Résume ce passage en français en 5 puces au plus. Garde les dates, les noms, les décisions et ce qui reste à faire. N'ajoute rien." },
            { role: "user", content: text },
          ],
          temperature: 0.2,
          max_tokens: 250,
        });
        return r.choices[0]?.message.content ?? "";
      };

      let text = doc.text;
      for (let round = 1; round <= 3 && text.length > SUMMARY_CHUNK; round++) {
        const parts = chunk(text, SUMMARY_CHUNK);
        const notes: string[] = [];
        for (const [i, part] of parts.entries()) {
          if (stopped.current) return;
          setStep(`Lecture ${round > 1 ? `des notes (passe ${round}) ` : ""}: partie ${i + 1} sur ${parts.length}…`);
          notes.push(await condense(part));
        }
        text = notes.join("\n");
      }
      if (stopped.current) return;
      setStep("Rédaction de la synthèse…");
      await answer(
        [
          { role: "system", content: "À partir de ce texte, rédige en français une synthèse courte : de quoi il s'agit, où en est le travail, ce qui reste à faire. Si un point n'apparaît pas, dis-le. N'invente rien." },
          { role: "user", content: text.slice(0, SUMMARY_CHUNK) },
        ],
        write,
      );
    });
  }

  if (support === "checking") return <p className="muted">Vérification de la carte graphique…</p>;
  if (support === "no")
    return (
      <p className="alert">
        Ce navigateur ne donne pas accès à la carte graphique (WebGPU). Essaie avec une version récente de Chrome ou d&apos;Edge sur
        ordinateur.
      </p>
    );

  const current = MODELS.find((m) => m.id === model)!;
  const isReady = ready === fullId;

  return (
    <>
      <section className="card">
        <div className="composer-foot">
          <label htmlFor="llm-model" className="sr-only">
            Modèle
          </label>
          <select id="llm-model" value={model} onChange={(e) => setModel(e.target.value)} disabled={!!progress || busy}>
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} ({m.size})
              </option>
            ))}
          </select>
          {isReady ? (
            <span className="pill ok">Modèle prêt</span>
          ) : (
            <button type="button" className="btn primary" onClick={load} disabled={!!progress || busy}>
              {cached ? "Charger le modèle" : `Télécharger (${current.size})`}
            </button>
          )}
          {(cached || !!error) && !progress && (
            <button type="button" className="link-btn danger" onClick={remove} disabled={busy}>
              Supprimer de cet ordinateur
            </button>
          )}
        </div>
        {progress && (
          <div className="llm-progress" role="status">
            <progress value={progress.value} max={1} />
            <span className="meta">{progress.text}</span>
          </div>
        )}
        <p className="meta">
          Le modèle est téléchargé depuis Hugging Face et GitHub, puis gardé dans ce navigateur. Tes questions et ses réponses restent
          sur ton ordinateur et ne sont pas enregistrées. C&apos;est un petit modèle : vérifie ce qu&apos;il affirme.
        </p>
      </section>

      {error && <p className="alert">{error}</p>}

      <Attachments
        files={files}
        onAdd={(docs) => setFiles((all) => [...all, ...docs])}
        onRemove={(id) => setFiles((all) => all.filter((f) => f.id !== id))}
        onSummarize={summarize}
        canSummarize={isReady && !busy}
        disabled={busy}
        picker={picker}
        email={email}
      />

      <section className="card">
        {messages.length === 0 && <p className="muted">Exemple : « Quelle est notre prochaine deadline et que reste-t-il à faire ? »</p>}
        <div className="llm-thread" aria-live="polite">
          {messages.map((m, i) => (
            <div key={i} className={`llm-msg ${m.role}`}>
              <span className="eyebrow">{m.role === "user" ? "Toi" : "Assistant"}</span>
              <div className="note-body">{m.content || "…"}</div>
              {!!m.sources?.length && <span className="meta">Extraits joints : {m.sources.join(" · ")}</span>}
            </div>
          ))}
          <div ref={end} />
        </div>
        {step && (
          <p className="meta" role="status">
            {step}
          </p>
        )}

        <form onSubmit={send} className="stack-form">
          <label htmlFor="llm-input" className="sr-only">
            Ta question
          </label>
          <textarea
            id="llm-input"
            rows={3}
            value={input}
            onChange={(e) => setInput(e.target.value.slice(0, 2000))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={isReady ? "Ta question… (Entrée pour envoyer)" : "Charge d'abord un modèle"}
          />
          <div className="composer-foot">
            <label className="llm-check">
              <input type="checkbox" checked={useContext && !files.length} disabled={!!files.length} onChange={(e) => setUseContext(e.target.checked)} />
              {files.length ? "Réponses fondées sur les documents joints" : "Utiliser les fiches, deadlines et séances du portail"}
            </label>
            <div className="chips">
              {messages.length > 0 && !busy && (
                <button type="button" className="btn" onClick={() => setMessages([])}>
                  Effacer
                </button>
              )}
              {busy ? (
                <button type="button" className="btn" onClick={stop}>
                  Arrêter
                </button>
              ) : (
                <button type="submit" className="btn primary" disabled={!isReady || !input.trim()}>
                  Envoyer
                </button>
              )}
            </div>
          </div>
        </form>
      </section>
    </>
  );
}
