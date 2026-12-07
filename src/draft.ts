import type { NecrologioData } from "./session.js";

export const textFields = [
  "titolo_necrologio", "versetto", "testo_apertura", "titolo_defunto",
  "nome_visualizzato", "sottotitolo_defunto", "testo_centrale", "testo_chiusura",
  "localita", "onoranze_funebri",
] as const;
const stringFields = ["tipologia", "cognome_defunto", "nome_defunto", "comune_nascita",
  "comune_morte", "data_morte", "data_anniversario", "simbolo", "foto_tipo", ...textFields] as const;
const types = ["partecipazione", "annuncio_famiglia", "anniversario", "ringraziamento-trigesimo"];
const editableFields = new Set<string>([...stringFields, "foto_colonne"]);
const bodyFields = new Set(["testo_apertura", "testo_centrale", "testo_chiusura"]);
const normalize = (s: string) => s.replace(/\s+/gu, " ").trim();
export const comuneCodes: Record<string, string> = {
  Sassari: "090064", Alghero: "090003", Olbia: "090044", Nuoro: "091051", Cagliari: "092009",
  "Tempio Pausania": "090067", Ozieri: "090050", "Porto Torres": "090055", Sorso: "090066",
  Ittiri: "090034", Thiesi: "090071", Bonorva: "090010", Bosa: "091008", Macomer: "091044",
  Oristano: "095032", Iglesias: "111033", Carbonia: "111012", "Quartu Sant'Elena": "092051",
  Selargius: "092068", Monserrato: "092105", Sinnai: "092073", Ploaghe: "090054", Ossi: "090049",
  Arzachena: "090004", "La Maddalena": "090035", Castelsardo: "090020", Valledoria: "090082",
  Nulvi: "090046", Sedini: "090061", Perfugas: "090053", Chiaramonti: "090021", Martis: "090039",
  Laerru: "090036", Tergu: "090069", Osilo: "090048",
};

export function visibleName(data: NecrologioData): string {
  if (!data.nome_visualizzato?.trim()) throw new Error("Manca il nome da mostrare.");
  return data.nome_visualizzato;
}

export function validateDraft(value: unknown): NecrologioData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Dati non validi.");
  const data = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(data)) {
    if (!editableFields.has(key) || (key === "foto_colonne"
      ? item !== 1 && item !== 2
      : typeof item !== "string" || item.length > 12000)) throw new Error(`Campo non valido: ${key}`);
  }
  if (!types.includes(data.tipologia as string)) throw new Error("Tipologia non valida.");
  const required = ["cognome_defunto", "nome_defunto", "nome_visualizzato", "localita"];
  if (["partecipazione", "annuncio_famiglia"].includes(data.tipologia as string)) required.push("testo_apertura");
  if (data.tipologia === "annuncio_famiglia") required.push("comune_nascita", "comune_morte", "data_morte");
  if (data.tipologia === "anniversario") required.push("data_morte", "data_anniversario", "titolo_necrologio");
  if (data.tipologia === "ringraziamento-trigesimo") required.push("titolo_necrologio");
  if (required.some(key => typeof data[key] !== "string" || !(data[key] as string).trim())) {
    throw new Error(`Servono: ${required.filter(key => !String(data[key] ?? "").trim()).join(", ")}.`);
  }
  for (const key of ["nome_defunto", "cognome_defunto", "nome_visualizzato"]) {
    if ((data[key] as string).length > 200 || /[\r\n]/.test(data[key] as string)) throw new Error("Nome non valido.");
  }
  if (data.simbolo && !["croce_cristiana", "croce_david"].includes(data.simbolo as string)) throw new Error("Simbolo non valido.");
  if (data.foto_tipo && !["colore", "bn"].includes(data.foto_tipo as string)) throw new Error("Foto non valida.");
  for (const key of ["comune_nascita", "comune_morte"]) {
    if (data[key] && !/^\d{6}$/.test(data[key] as string)) throw new Error("Codice comune non valido.");
  }
  for (const key of ["data_morte", "data_anniversario"]) {
    if (!data[key]) continue;
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(data[key] as string);
    if (!match) throw new Error("Data non valida: usare gg/mm/aaaa.");
    const [, day, month, year] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error("Data non valida.");
  }
  return { ...data } as unknown as NecrologioData;
}

// No model-authored prose: all visible values must be copied from an input.
// Also account for every source line, so a supplied closing paragraph cannot vanish.
export function validateSourceFidelity(data: NecrologioData, sources: readonly string[]): void {
  const rendered = normalize(textFields.map(key => data[key] || "").join("\n"));
  for (const name of [data.nome_defunto, data.cognome_defunto]) {
    if (!sources.some(source => normalize(source).toLocaleLowerCase("it").includes(normalize(name).toLocaleLowerCase("it")))) throw new Error("Identità non presente nei messaggi originali.");
  }
  for (const key of textFields) {
    const value = data[key];
    if (value && !sources.some(source => source.includes(value))) throw new Error(`Il testo di ${key} non è una copia letterale.`);
  }
  for (const source of sources) {
    let cursor = 0;
    const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const raw of source.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || /^(ok|sì|si|va bene)[.!]?$/i.test(line)) continue;
      const header = /^(?:fai|crea|prepara|scrivi)\s+(?:(?:una?|un)\s+)?(?:partecipazione|annuncio(?: famiglia)?|anniversario|ringraziamento(?:-trigesimo)?)\s+per\s+(.+)$/i.exec(line);
      if (header && [data.nome_visualizzato, `${data.nome_defunto} ${data.cognome_defunto}`, `${data.cognome_defunto} ${data.nome_defunto}`]
        .some(name => normalize(name || "").toLocaleLowerCase("it") === normalize(header[1]).toLocaleLowerCase("it"))) continue;
      const labelled = /^(nome|cognome|localit[aà]|data morte|data anniversario|comune nascita|comune morte)\s*:\s*(.+)$/i.exec(line);
      const candidate = labelled ? labelled[2] : line;
      const identities = [data.cognome_defunto, data.nome_defunto, `${data.nome_defunto} ${data.cognome_defunto}`, `${data.cognome_defunto} ${data.nome_defunto}`];
      if ((labelled || lines.length === 1) && [...identities, data.data_morte, data.data_anniversario, data.tipologia]
        .some(value => normalize(value || "").toLocaleLowerCase("it") === normalize(candidate).toLocaleLowerCase("it"))) continue;
      const code = Object.entries(comuneCodes).find(([name]) => name.toLocaleLowerCase("it") === candidate.toLocaleLowerCase("it"))?.[1];
      if ((labelled || lines.length === 1) && code && [data.comune_nascita, data.comune_morte].includes(code)) continue;
      if (lines.length > 1 && identities.slice(1).some(name => name.toLocaleLowerCase("it") === line.toLocaleLowerCase("it"))) {
        if (visibleName(data) !== line || [...bodyFields].some(field => String(data[field as keyof NecrologioData] || "").split(/\r?\n/).some(part => part.trim() === line))) {
          throw new Error("Il nome su riga separata deve comparire una sola volta e senza aggiunte.");
        }
      }
      const position = rendered.indexOf(normalize(candidate), cursor);
      if (position < 0) throw new Error("Un passaggio originale manca o è stato spostato. Conservo l'originale.");
      cursor = position + normalize(candidate).length;
    }
  }
}

export type DraftEdit =
  | { op: "remove_surname" }
  | { op: "replace"; field: string; before: string; after: string }
  | { op: "set"; field: string; before: string | number; value: string | number }
  | { op: "move"; from: string; to: string; text: string; position?: "start" | "end" };

export function isEditRequest(message: string): boolean {
  return /^(?:no[,.:!]?\s*)?(?:togli|rimuovi|elimina|leva|ometti|metti|sposta|sostituisci|cambia|correggi|aggiungi|inserisci|usa|scrivi|lascia|voglio|vorrei|puoi\s+(?:togliere|rimuovere|mettere|spostare|cambiare|sostituire))\b/iu.test(message.trim());
}

export function applyEdits(current: NecrologioData, operations: unknown, request: string): NecrologioData {
  if (!isEditRequest(request) || !Array.isArray(operations) || !operations.length || operations.length > 8) throw new Error("Indica una modifica precisa.");
  const data = { ...current } as unknown as Record<string, string | number>;
  const readField = (key: unknown) => {
    if (typeof key !== "string" || !editableFields.has(key)) throw new Error("Campo di modifica non valido.");
    return key;
  };
  for (const item of operations) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Modifica non valida.");
    const op = item as Record<string, unknown>;
    if (op.op === "remove_surname") {
      if (!/\b(?:togli|rimuovi|elimina|leva|ometti|togliere|rimuovere)\b/iu.test(request)
        || (!/\bcognome\b/iu.test(request) && !request.toLocaleLowerCase("it").includes(current.cognome_defunto.toLocaleLowerCase("it")))) throw new Error("Conferma quale cognome togliere.");
      const name = String(data.nome_visualizzato);
      const surname = current.cognome_defunto;
      const start = name.toLocaleLowerCase("it").indexOf(surname.toLocaleLowerCase("it"));
      if (start >= 0) {
        if ((start && name[start - 1] !== " ") || (start + surname.length < name.length && name[start + surname.length] !== " ")) throw new Error("Cognome ambiguo.");
        data.nome_visualizzato = (name.slice(0, start) + name.slice(start + surname.length)).trim().replace(/ {2,}/g, " ");
      }
    } else if (op.op === "move") {
      const from = readField(op.from), to = readField(op.to);
      if (!bodyFields.has(from) || !bodyFields.has(to) || from === to || typeof op.text !== "string" || !op.text) throw new Error("Spostamento non valido.");
      const old = String(data[from] || "");
      if (old.split(op.text).length !== 2) throw new Error("Il passaggio da spostare è assente o ambiguo.");
      if (op.position !== undefined && op.position !== "start" && op.position !== "end") throw new Error("Posizione non valida.");
      data[from] = old.replace(op.text, "");
      data[to] = !data[to] ? op.text : op.position === "end" ? `${data[to]}\n${op.text}` : `${op.text}\n${data[to]}`;
    } else if (op.op === "set" || op.op === "replace") {
      const field = readField(op.field);
      const before = data[field] ?? "";
      const value = op.op === "set" ? op.value : op.after;
      if ((typeof value !== "string" && typeof value !== "number") || (value === "" && !/\b(?:togli|rimuovi|elimina|leva|svuota)\b/iu.test(request))
        || (value !== "" && !request.includes(String(value)))) throw new Error("Il nuovo testo deve essere indicato esattamente nella richiesta.");
      if (op.op === "set") {
        if (before !== op.before) throw new Error("La bozza è cambiata: modifica non applicata.");
        data[field] = value;
      } else {
        if (typeof before !== "string" || typeof op.before !== "string" || !op.before || before.split(op.before).length !== 2) throw new Error("Testo da sostituire assente o ambiguo.");
        data[field] = before.replace(op.before, String(value));
      }
    } else throw new Error("Operazione non supportata.");
  }
  return validateDraft(data);
}

export function draftFingerprint(data: NecrologioData): string {
  // A stable content identity; no hashing dependency or persisted personal data.
  return JSON.stringify(Object.entries(data).sort(([a], [b]) => a.localeCompare(b)));
}
