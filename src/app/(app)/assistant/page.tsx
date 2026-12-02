import { AssistantChat } from "@/components/assistant-chat";
import { PageHead } from "@/components/ui";
import { requireMember } from "@/lib/auth";
import { fmtLongDay, todayParis } from "@/lib/format";
import type { Source } from "@/lib/llm-context";
import type { Deadline, Doc, Session, Task } from "@/lib/types";

export const metadata = { title: "Assistant · AlgoLab hub" };

export default async function AssistantPage() {
  const { sb, user } = await requireMember();
  // Identifiant client et clé du sélecteur : publics par nature (la clé est restreinte à l'adresse du site).
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_PICKER_API_KEY: apiKey } = process.env;
  const picker = clientId && apiKey ? { clientId, apiKey } : null;
  const today = todayParis();
  // L'annuaire et le Mur ne sont volontairement pas donnés au modèle.
  const [docsQ, deadlinesQ, tasksQ, sessionsQ] = await Promise.all([
    sb.from("documents").select("title,category,summary,body").order("position"),
    sb.from("deadlines").select("*").gte("due", today).order("due").limit(5),
    sb.from("tasks").select("*").eq("done", false).order("due", { ascending: true, nullsFirst: false }).limit(15),
    sb.from("sessions").select("*").gte("day", today).order("day").limit(5),
  ]);

  const deadlines = (deadlinesQ.data ?? []) as Deadline[];
  const tasks = (tasksQ.data ?? []) as Task[];
  const sessions = (sessionsQ.data ?? []) as Session[];
  const agenda: Source = {
    title: "Agenda du groupe",
    text: [
      `Aujourd'hui : ${fmtLongDay(today)} (${today}).`,
      ...deadlines.map((d) => `Deadline le ${d.due} : ${d.title}`),
      ...tasks.map((t) => `Tâche à faire : ${t.title}${t.owner ? ` (${t.owner})` : ""}${t.due ? `, pour le ${t.due}` : ""}`),
      ...sessions.map((s) => `Au calendrier le ${s.day} : ${s.title}`),
    ].join("\n"),
  };
  const documents: Source[] = ((docsQ.data ?? []) as Pick<Doc, "title" | "category" | "summary" | "body">[]).map((d) => ({
    title: d.title,
    text: [`Catégorie : ${d.category}`, d.summary, d.body].filter(Boolean).join("\n"),
  }));

  return (
    <>
      <PageHead title="Assistant" sub="Un modèle de langage qui tourne dans ton navigateur, sur ta carte graphique." />
      <AssistantChat agenda={agenda} documents={documents} picker={picker} email={user.email ?? ""} />
    </>
  );
}
