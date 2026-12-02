/**
 * Lecture de fichiers du Drive directement depuis le navigateur, avec le compte de la personne.
 * Portée « drive.file » + sélecteur Google : l'app n'accède qu'aux fichiers choisis. Le jeton reste en mémoire.
 */
import { readLocalFile, toDoc, type LocalDoc } from "@/lib/local-docs";

export type PickerConfig = { clientId: string; apiKey: string };

type Picked = { id: string; name: string; mimeType: string };
const GDOC = "application/vnd.google-apps.document";
const MIME_TYPES = [GDOC, "application/pdf", "text/plain", "text/markdown"].join(",");

/* eslint-disable @typescript-eslint/no-explicit-any -- bibliothèques Google chargées à la volée, sans types */
const w = () => window as any;

const scripts = new Map<string, Promise<void>>();
function script(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.async = true;
      el.onload = () => resolve();
      el.onerror = () => {
        scripts.delete(src);
        el.remove();
        reject(new Error("Impossible de charger les outils Google (bloqueur de publicités ?)."));
      };
      document.head.appendChild(el);
    });
    scripts.set(src, p);
  }
  return p;
}

/** À appeler avant le clic : la fenêtre de connexion Google doit s'ouvrir sans délai, sinon elle est bloquée. */
export async function preparePicker(): Promise<void> {
  await Promise.all([script("https://accounts.google.com/gsi/client"), script("https://apis.google.com/js/api.js")]);
  await new Promise<void>((resolve) => w().gapi.load("picker", () => resolve()));
}

function accessToken(clientId: string, hint: string): Promise<string> {
  return new Promise((resolve, reject) => {
    w()
      .google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: "https://www.googleapis.com/auth/drive.file",
        hint,
        callback: (r: { access_token?: string; error?: string }) =>
          r.access_token ? resolve(r.access_token) : reject(new Error(`Google a refusé l'accès (${r.error ?? "inconnu"}).`)),
        error_callback: (e: { type?: string }) =>
          reject(new Error(e.type === "popup_closed" ? "Connexion Google annulée." : "La fenêtre Google n'a pas pu s'ouvrir.")),
      })
      .requestAccessToken();
  });
}

function pick({ clientId, apiKey }: PickerConfig, token: string): Promise<Picked[]> {
  const { picker } = w().google;
  const view = (mine: boolean) => new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(MIME_TYPES).setOwnedByMe(mine);
  return new Promise((resolve) => {
    new picker.PickerBuilder()
      .addView(view(false).setLabel("Partagés avec moi"))
      .addView(view(true).setLabel("Mes fichiers"))
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .setOAuthToken(token)
      .setDeveloperKey(apiKey)
      .setAppId(clientId.split("-")[0]) // numéro du projet Google, requis avec « drive.file »
      .setLocale("fr")
      .setCallback((data: { action: string; docs?: Picked[] }) => {
        if (data.action === picker.Action.PICKED) resolve(data.docs ?? []);
        else if (data.action === picker.Action.CANCEL) resolve([]);
      })
      .build()
      .setVisible(true);
  });
}

async function download(file: Picked, token: string): Promise<LocalDoc> {
  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}`;
  const url = file.mimeType === GDOC ? `${base}/export?mimeType=text/plain` : `${base}?alt=media&supportsAllDrives=true`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Google n'a pas donné « ${file.name} » (erreur ${res.status}).`);
  if (file.mimeType === GDOC) return toDoc(file.name, await res.text());
  return readLocalFile(file.name, new Blob([await res.arrayBuffer()], { type: file.mimeType }));
}

export async function chooseFromDrive(config: PickerConfig, email: string): Promise<{ docs: LocalDoc[]; errors: string[] }> {
  const token = await accessToken(config.clientId, email);
  const results = await Promise.allSettled((await pick(config, token)).map((f) => download(f, token)));
  return {
    docs: results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
    errors: results.flatMap((r) => (r.status === "rejected" ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : [])),
  };
}
