import type { NecrologioData } from "./session.js";
import { FlowError } from "./errors.js";
import { trace } from "./telemetry.js";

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
  if (!data.nome_visualizzato?.trim()) throw new FlowError("invalid_draft", "Manca il nome da mostrare.");
  return data.nome_visualizzato;
}

// Only presentation metadata is canonicalized. Announcement text stays literal.
function visualValue(field: string, value: unknown): unknown {
  if (!["simbolo", "foto_tipo", "foto_colonne"].includes(field)) return value;
  if (value === null) return field === "foto_colonne" ? undefined : "";
  if (typeof value !== "string") return value;
  const label = value.trim().toLocaleLowerCase("it");
  if (field === "foto_colonne") return label === "1" ? 1 : label === "2" ? 2 : value;
  if (["", "nessuno", "nessuna", "none"].includes(label)) return "";
  if (field === "foto_tipo") {
    if (["colore", "colori", "a colori", "color"].includes(label)) return "colore";
    if (["bn", "b/n", "bianco e nero"].includes(label)) return "bn";
  }
  if (field === "simbolo" && ["croce_cristiana", "croce_david"].includes(label)) return label;
  return value;
}

function invalidField(field: string, rule: string, reason: "invalid_draft" | "required_field" = "invalid_draft"): never {
  // Unknown keys and values may contain personal content; only known field labels leave this boundary.
  const details = { field: editableFields.has(field) ? field : undefined, rule };
  trace("draft.validation", { ...details, reason, outcome: "failed" });
  throw new FlowError(reason, "Campo della bozza non valido.", details);
}

export function validateDraft(value: unknown): NecrologioData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FlowError("invalid_draft", "Dati non validi.");
  const data: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!editableFields.has(key)) invalidField(key, "unknown_field");
    const item = visualValue(key, raw);
    if (key === "foto_colonne" && item === undefined) continue;
    if (key === "foto_colonne"
      ? item !== 1 && item !== 2
      : typeof item !== "string" || item.length > 12000) invalidField(key, key === "foto_colonne" ? "columns" : "string");
    data[key] = item;
  }
  if (!types.includes(data.tipologia as string)) invalidField("tipologia", "enum");
  const required = ["cognome_defunto", "nome_defunto", "nome_visualizzato", "localita"];
  if (["partecipazione", "annuncio_famiglia"].includes(data.tipologia as string)) required.push("testo_apertura");
  if (data.tipologia === "annuncio_famiglia") required.push("comune_nascita", "comune_morte", "data_morte");
  if (data.tipologia === "anniversario") required.push("data_morte", "data_anniversario", "titolo_necrologio");
  if (data.tipologia === "ringraziamento-trigesimo") required.push("titolo_necrologio");
  for (const key of required) if (typeof data[key] !== "string" || !(data[key] as string).trim()) invalidField(key, "required", "required_field");
  for (const key of ["nome_defunto", "cognome_defunto", "nome_visualizzato"]) {
    if ((data[key] as string).length > 200 || /[\r\n]/.test(data[key] as string)) invalidField(key, "name");
  }
  if (data.simbolo && !["croce_cristiana", "croce_david"].includes(data.simbolo as string)) invalidField("simbolo", "enum");
  if (data.foto_tipo && !["colore", "bn"].includes(data.foto_tipo as string)) invalidField("foto_tipo", "enum");
  for (const key of ["comune_nascita", "comune_morte"]) {
    if (data[key] && !/^\d{6}$/.test(data[key] as string)) invalidField(key, "municipality");
  }
  for (const key of ["data_morte", "data_anniversario"]) {
    if (!data[key]) continue;
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(data[key] as string);
    if (!match) invalidField(key, "date");
    const [, day, month, year] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) invalidField(key, "date");
  }
  return { ...data } as unknown as NecrologioData;
}

export type DraftEdit =
  | { op: "remove_surname" }
  | { op: "replace"; field: string; before: string; after: string }
  | { op: "set"; field: string; before: string | number | null; value: string | number | null }
  | { op: "delete"; field: string; text: string; before_context?: string; after_context?: string }
  | { op: "move"; from: string; to: string; text: string; position?: "start" | "end" };

const fold = (value: string) => value.toLocaleLowerCase("it");

function locate(text: string, target: string, metrics: { phase: "proposal" | "apply"; field: string; operationIndex: number }, beforeContext?: string, afterContext?: string): { start: number; end: number } {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...text.matchAll(new RegExp(escaped, "giu"))].filter(match =>
    (beforeContext === undefined || fold(text.slice(0, match.index).trimEnd()).endsWith(fold(beforeContext.trimEnd())))
    && (afterContext === undefined || fold(text.slice(match.index! + match[0].length).trimStart()).startsWith(fold(afterContext.trimStart()))));
  trace("edit.operation", { ...metrics, matchCount: matches.length });
  if (!matches.length) throw new FlowError("target_missing", "Non trovo quel passaggio nella bozza corrente.");
  if (matches.length !== 1) throw new FlowError("ambiguous", "Il passaggio compare più volte: indica quale.");
  return { start: matches[0].index!, end: matches[0].index! + matches[0][0].length };
}

function deleteSlice(value: string, start: number, end: number): string {
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const nextLine = value.indexOf("\n", end);
  const lineEnd = nextLine < 0 ? value.length : nextLine;
  if (!value.slice(lineStart, start).trim() && !value.slice(end, lineEnd).trim()) {
    if (nextLine >= 0) return value.slice(0, lineStart) + value.slice(nextLine + 1);
    return value.slice(0, lineStart ? lineStart - (value[lineStart - 2] === "\r" ? 2 : 1) : 0);
  }
  return value.slice(0, start) + value.slice(end);
}

export function applyEdits(current: NecrologioData, operations: unknown, _request: string, phase: "proposal" | "apply" = "apply"): NecrologioData {
  const started = Date.now();
  if (!Array.isArray(operations) || !operations.length || operations.length > 8) throw new FlowError("invalid_operation", "Indica una modifica precisa.");
  const data = { ...current } as unknown as Record<string, string | number>;
  const readField = (key: unknown) => {
    if (typeof key !== "string" || !editableFields.has(key)) throw new FlowError("invalid_operation", "Campo di modifica non valido.");
    return key;
  };
  for (const [index, item] of operations.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new FlowError("invalid_operation", "Modifica non valida.");
    const op = item as Record<string, unknown>;
    trace("edit.operation", { phase, operationIndex: index, operation: String(op.op), field: String(op.field || op.from || "nome_visualizzato") });
    if (op.op === "remove_surname") {
      const name = String(data.nome_visualizzato);
      const surname = current.cognome_defunto;
      const start = name.toLocaleLowerCase("it").indexOf(surname.toLocaleLowerCase("it"));
      if (start >= 0) {
        if ((start && name[start - 1] !== " ") || (start + surname.length < name.length && name[start + surname.length] !== " ")) throw new FlowError("ambiguous", "Cognome ambiguo.");
        data.nome_visualizzato = (name.slice(0, start) + name.slice(start + surname.length)).trim().replace(/ {2,}/g, " ");
      }
    } else if (op.op === "delete") {
      const field = readField(op.field);
      if (typeof op.text !== "string" || !op.text || [op.before_context, op.after_context].some(value => value !== undefined && (typeof value !== "string" || !value.trim()))) throw new FlowError("invalid_operation", "Eliminazione non valida.");
      const before = String(data[field] || "");
      const range = locate(before, op.text, { phase, field, operationIndex: index }, op.before_context as string | undefined, op.after_context as string | undefined);
      data[field] = deleteSlice(before, range.start, range.end);
      trace("edit.operation", { phase, operationIndex: index, operation: "delete", field, removedChars: before.length - String(data[field]).length, matchCount: 1 });
    } else if (op.op === "move") {
      const from = readField(op.from), to = readField(op.to);
      if (!bodyFields.has(from) || !bodyFields.has(to) || from === to || typeof op.text !== "string" || !op.text) throw new FlowError("invalid_draft", "Spostamento non valido.");
      const old = String(data[from] || "");
      if (old.split(op.text).length !== 2) throw new FlowError(old.includes(op.text) ? "ambiguous" : "target_missing", "Il passaggio da spostare è assente o ambiguo.");
      if (op.position !== undefined && op.position !== "start" && op.position !== "end") throw new FlowError("invalid_draft", "Posizione non valida.");
      data[from] = old.replace(op.text, "");
      data[to] = !data[to] ? op.text : op.position === "end" ? `${data[to]}\n${op.text}` : `${op.text}\n${data[to]}`;
    } else if (op.op === "set" || op.op === "replace") {
      const field = readField(op.field);
      const before = data[field] ?? "";
      const value = visualValue(field, op.op === "set" ? op.value : op.after);
      if (op.op === "set" && field === "foto_colonne" && value === undefined) {
        if (before !== (visualValue(field, op.before) ?? "")) throw new FlowError("stale_draft", "La bozza è cambiata: modifica non applicata.", { field });
        delete data[field];
        continue;
      }
      if (typeof value !== "string" && typeof value !== "number") throw new FlowError("invalid_operation", "Valore non valido.");
      if (op.op === "set") {
        const expected = ["simbolo", "foto_tipo", "foto_colonne"].includes(field) ? (visualValue(field, op.before) ?? "") : op.before;
        if (before !== expected) throw new FlowError("stale_draft", "La bozza è cambiata: modifica non applicata.", { field });
        data[field] = value;
      } else {
        if (typeof before !== "string" || typeof op.before !== "string" || !op.before) throw new FlowError("invalid_operation", "Sostituzione non valida.");
        const range = locate(before, op.before, { phase, field, operationIndex: index });
        data[field] = value === "" ? deleteSlice(before, range.start, range.end) : before.slice(0, range.start) + value + before.slice(range.end);
      }
    } else throw new FlowError("invalid_operation", "Operazione non supportata.");
  }
  const result = validateDraft(data);
  if (draftFingerprint(current) === draftFingerprint(result)) throw new FlowError("unchanged", "La proposta non cambia la bozza.");
  const changed = [...new Set([...Object.keys(current), ...Object.keys(result)])]
    .filter(key => result[key as keyof NecrologioData] !== current[key as keyof NecrologioData]);
  trace("edit.result", { phase, outcome: "applied", operationCount: operations.length,
    changedFields: changed.length, durationMs: Date.now() - started });
  return result;
}

export function draftFingerprint(data: NecrologioData): string {
  // A stable content identity; no hashing dependency or persisted personal data.
  return JSON.stringify(Object.entries(data).sort(([a], [b]) => a.localeCompare(b)));
}
