"use client";

import { useEffect, useRef, useState } from "react";
import { chooseFromDrive, preparePicker, type PickerConfig } from "@/lib/google-picker";
import { ACCEPTED, readLocalFile, type LocalDoc } from "@/lib/local-docs";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Attachments({
  files,
  onAdd,
  onRemove,
  onSummarize,
  canSummarize,
  disabled,
  picker,
  email,
}: {
  files: LocalDoc[];
  onAdd: (docs: LocalDoc[]) => void;
  onRemove: (id: string) => void;
  onSummarize: (doc: LocalDoc) => void;
  canSummarize: boolean;
  disabled: boolean;
  picker: PickerConfig | null;
  email: string;
}) {
  const [reading, setReading] = useState(false);
  const [driveReady, setDriveReady] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!picker) return;
    let alive = true;
    preparePicker()
      .then(() => alive && setDriveReady(true))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [picker]);

  async function fromComputer(list: FileList | null) {
    if (!list?.length) return;
    setError("");
    setReading(true);
    const results = await Promise.allSettled([...list].map((f) => readLocalFile(f.name, f)));
    onAdd(results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])));
    setError(results.flatMap((r) => (r.status === "rejected" ? [errorText(r.reason)] : [])).join(" "));
    setReading(false);
    if (input.current) input.current.value = "";
  }

  async function fromDrive() {
    setError("");
    setReading(true);
    try {
      const { docs, errors } = await chooseFromDrive(picker!, email);
      onAdd(docs);
      setError(errors.join(" "));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReading(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Documents à lire</h2>
        <div className="chips">
          <input ref={input} type="file" accept={ACCEPTED} multiple hidden onChange={(e) => fromComputer(e.target.files)} />
          <button type="button" className="btn" onClick={() => input.current?.click()} disabled={disabled || reading}>
            Joindre un PDF ou un texte
          </button>
          {picker && (
            <button type="button" className="btn" onClick={fromDrive} disabled={disabled || reading || !driveReady}>
              Choisir dans le Drive
            </button>
          )}
        </div>
      </div>
      <p className="meta">
        Les fichiers sont lus dans ton navigateur et oubliés quand tu quittes la page : rien n&apos;est envoyé à nos serveurs ni
        enregistré.
        {!picker && " Le choix dans le Drive n'est pas encore configuré."}
      </p>
      {reading && (
        <p className="meta" role="status">
          Lecture…
        </p>
      )}
      {error && <p className="alert">{error}</p>}
      {files.length > 0 && (
        <ul className="rows">
          {files.map((f) => (
            <li key={f.id} className="row">
              <div className="row-main">
                <span className="row-title">{f.name}</span>
                <span className="meta">
                  {f.text.length.toLocaleString("fr-FR")} caractères{f.truncated ? " · trop long, seul le début est lu" : ""}
                </span>
              </div>
              <button type="button" className="btn small" onClick={() => onSummarize(f)} disabled={!canSummarize}>
                Résumer
              </button>
              <button type="button" className="icon-btn" aria-label={`Retirer ${f.name}`} onClick={() => onRemove(f.id)} disabled={disabled}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
