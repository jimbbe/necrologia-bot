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
  if (!data.nome_visualizzato?.trim()) throw new FlowError("invalid_draft", "Manca il nome da mostrare.");
  return data.nome_visualizzato;
}

export function validateDraft(value: unknown): NecrologioData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FlowError("invalid_draft", "Dati non validi.");
  const data = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(data)) {
    if (!editableFields.has(key) || (key === "foto_colonne"
      ? item !== 1 && item !== 2
      : typeof item !== "string" || item.length > 12000)) throw new FlowError("invalid_draft", `Campo non valido: ${key}`);
  }
  if (!types.includes(data.tipologia as string)) throw new FlowError("invalid_draft", "Tipologia non valida.");
  const required = ["cognome_defunto", "nome_defunto", "nome_visualizzato", "localita"];
  if (["partecipazione", "annuncio_famiglia"].includes(data.tipologia as string)) required.push("testo_apertura");
  if (data.tipologia === "annuncio_famiglia") required.push("comune_nascita", "comune_morte", "data_morte");
  if (data.tipologia === "anniversario") required.push("data_morte", "data_anniversario", "titolo_necrologio");
  if (data.tipologia === "ringraziamento-trigesimo") required.push("titolo_necrologio");
  if (required.some(key => typeof data[key] !== "string" || !(data[key] as string).trim())) {
    throw new FlowError("required_field", "Manca un campo obbligatorio.");
  }
  for (const key of ["nome_defunto", "cognome_defunto", "nome_visualizzato"]) {
    if ((data[key] as string).length > 200 || /[\r\n]/.test(data[key] as string)) throw new FlowError("invalid_draft", "Nome non valido.");
  }
  if (data.simbolo && !["croce_cristiana", "croce_david"].includes(data.simbolo as string)) throw new FlowError("invalid_draft", "Simbolo non valido.");
  if (data.foto_tipo && !["colore", "bn"].includes(data.foto_tipo as string)) throw new FlowError("invalid_draft", "Foto non valida.");
  for (const key of ["comune_nascita", "comune_morte"]) {
    if (data[key] && !/^\d{6}$/.test(data[key] as string)) throw new FlowError("invalid_draft", "Codice comune non valido.");
  }
  for (const key of ["data_morte", "data_anniversario"]) {
    if (!data[key]) continue;
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(data[key] as string);
    if (!match) throw new FlowError("invalid_draft", "Data non valida: usare gg/mm/aaaa.");
    const [, day, month, year] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new FlowError("invalid_draft", "Data non valida.");
  }
  return { ...data } as unknown as NecrologioData;
}

// No model-authored prose: all visible values must be copied from an input.
// Also account for every source line, so a supplied closing paragraph cannot vanish.
export function validateSourceFidelity(data: NecrologioData, sources: readonly string[]): void {
  const rendered = normalize(textFields.map(key => data[key] || "").join("\n"));
  for (const name of [data.nome_defunto, data.cognome_defunto]) {
    if (!sources.some(source => normalize(source).toLocaleLowerCase("it").includes(normalize(name).toLocaleLowerCase("it")))) throw new FlowError("invalid_draft", "Identità non presente nei messaggi originali.");
  }
  for (const key of textFields) {
    const value = data[key];
    if (value && !sources.some(source => source.includes(value))) throw new FlowError("source_invented", "Un campo non è una copia letterale.");
  }
  // A source occurrence can belong to only one visible field. Allocate longest
  // fragments first so a name inside a greeting cannot steal its standalone name.
  const available = sources.map(source => source.replace(/^(?:fai|crea|prepara|scrivi)\s+(?:(?:una?|un)\s+)?(?:partecipazione|annuncio(?: famiglia)?|anniversario|ringraziamento(?:-trigesimo)?)\s+per\s+.+$/gim,
    line => " ".repeat(line.length)));
  const occupied = available.map(source => new Uint8Array(source.length));
  const values = textFields.filter(key => data[key]).sort((a, b) => data[b]!.length - data[a]!.length);
  for (const key of values) {
    const value = data[key]!;
    let found = false;
    for (let i = 0; i < available.length && !found; i++) {
      // A display name supplied only in the instruction header is legitimate;
      // prose fields must never copy that instruction into the announcement.
      const source = key === "nome_visualizzato" ? sources[i] : available[i];
      for (let at = source.indexOf(value); at >= 0; at = source.indexOf(value, at + 1)) {
        if (occupied[i].subarray(at, at + value.length).some(Boolean)) continue;
        occupied[i].fill(1, at, at + value.length);
        found = true;
        break;
      }
    }
    if (!found) throw new FlowError("source_overlap", "Una stessa parte dell'originale compare in più campi.");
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
          throw new FlowError("invalid_draft", "Il nome su riga separata deve comparire una sola volta e senza aggiunte.");
        }
      }
      const position = rendered.indexOf(normalize(candidate), cursor);
      if (position < 0) throw new FlowError("source_missing", "Un passaggio originale manca o è stato spostato. Conservo l'originale.");
      cursor = position + normalize(candidate).length;
    }
  }
}

export function prepareInitialDraft(value: unknown, sources: readonly string[]): NecrologioData {
  const data = validateDraft(value);
  let overlap: unknown;
  try { validateSourceFidelity(data, sources); return data; }
  catch (error) {
    if (!(error instanceof FlowError) || error.reason !== "source_overlap") throw error;
    overlap = error;
  }
  // Repair only the demonstrated extraction overlap: one original standalone
  // locality copied both into the end of the closing and the locality field.
  // Validate the entire repaired result; never deduplicate arbitrary prose.
  const locality = data.localita!;
  const lines = sources.flatMap(source => source.split(/\r?\n/));
  const closing = data.testo_chiusura || "";
  const suffix = /\r?\n[^\r\n]*$/.exec(closing);
  if (lines.filter(line => line.trim() === locality).length === 1
    && suffix && suffix[0].trim() === locality) {
    const candidate = { ...data, testo_chiusura: closing.slice(0, suffix.index) };
    validateSourceFidelity(candidate, sources);
    trace("draft.repaired", { reason: "source_overlap", field: "testo_chiusura", removedChars: suffix[0].length });
    return candidate;
  }
  throw overlap;
}

export type DraftEdit =
  | { op: "remove_surname" }
  | { op: "replace"; field: string; before: string; after: string }
  | { op: "set"; field: string; before: string | number; value: string | number }
  | { op: "delete"; field: string; text: string; before_context?: string; after_context?: string }
  | { op: "move"; from: string; to: string; text: string; position?: "start" | "end" };

export function isEditRequest(message: string): boolean {
  return /\b(?:togli(?:lo|la|li|le|ere)?|rimuovi(?:lo|la|li|le)?|rimuovere|elimina(?:lo|la|li|le|re)?|leva(?:lo|la|li|le|re)?|ometti|omettere|metti|mettere|sposta(?:lo|la|li|le|re)?|sostituisci|sostituire|cambia(?:lo|la|li|le|re)?|correggi|aggiungi|inserisci|usa|scrivi|lascia|voglio|vorrei)\b/iu.test(message);
}

export function isReadOnlyRequest(message: string): boolean {
  if (/^non\s+(?:togliere|rimuovere|eliminare|cambiare|modificare)\b[^,;.!?]*[.!?]?$/iu.test(message.trim())) return true;
  if (isEditRequest(message)) return false;
  return /^(?:(?:ok|sì|si|va bene|no|grazie)[.!?]*$|dove\b|che testo\b|qual[eè] testo\b|mostra(?:mi)?\b|fammi vedere\b|hai\b|non hai\b)/iu.test(message.trim());
}

const removalRequest = (request: string) => /\b(?:togli(?:lo|la|li|le|ere)?|rimuovi(?:lo|la|li|le)?|rimuovere|elimina(?:lo|la|li|le|re)?|leva(?:lo|la|li|le|re)?|ometti|svuota)\b/iu.test(request);
const fold = (value: string) => value.toLocaleLowerCase("it");
const localityCount = (data: NecrologioData) => textFields.reduce((count, key) =>
  count + fold(String(data[key] || "")).split(fold(data.localita!)).length - 1, 0);
const duplicateLocalityRequest = (data: NecrologioData, request: string) => removalRequest(request)
  && /\b(?:doppio|doppia|duplicato|duplicata)\b/iu.test(request) && fold(request).includes(fold(data.localita!));

export function requestAlreadySatisfied(data: NecrologioData, request: string): boolean {
  if (!removalRequest(request)) return false;
  const surname = /^(?:no[,.:!]?\s*)?(?:togli|rimuovi|elimina|leva|ometti)\s+(.+?)[.!]?$/iu.exec(request.trim());
  if (surname && ["cognome", "il cognome", fold(data.cognome_defunto)].includes(fold(surname[1]))
    && !fold(visibleName(data)).includes(fold(data.cognome_defunto))) return true;
  return duplicateLocalityRequest(data, request) && localityCount(data) === 1;
}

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

export function applyEdits(current: NecrologioData, operations: unknown, request: string, phase: "proposal" | "apply" = "apply"): NecrologioData {
  const started = Date.now();
  if (isReadOnlyRequest(request)) throw new FlowError("edit_not_authorized", "Una domanda non autorizza modifiche.");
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
      if (!removalRequest(request)
        || (!/\bcognome\b/iu.test(request) && !request.toLocaleLowerCase("it").includes(current.cognome_defunto.toLocaleLowerCase("it")))) throw new FlowError("edit_not_authorized", "Conferma quale cognome togliere.");
      const name = String(data.nome_visualizzato);
      const surname = current.cognome_defunto;
      const start = name.toLocaleLowerCase("it").indexOf(surname.toLocaleLowerCase("it"));
      if (start >= 0) {
        if ((start && name[start - 1] !== " ") || (start + surname.length < name.length && name[start + surname.length] !== " ")) throw new FlowError("ambiguous", "Cognome ambiguo.");
        data.nome_visualizzato = (name.slice(0, start) + name.slice(start + surname.length)).trim().replace(/ {2,}/g, " ");
      }
    } else if (op.op === "delete") {
      const field = readField(op.field);
      if (!removalRequest(request)) throw new FlowError("edit_not_authorized", "Conferma quale passaggio eliminare.");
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
      const value = op.op === "set" ? op.value : op.after;
      if ((typeof value !== "string" && typeof value !== "number") || (value === "" && !removalRequest(request))
        || (value !== "" && !request.includes(String(value)))) throw new FlowError("new_text_missing", "Il nuovo testo deve essere indicato esattamente nella richiesta.");
      if (op.op === "set") {
        if (before !== op.before) throw new FlowError("stale_draft", "La bozza è cambiata: modifica non applicata.");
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
  if (duplicateLocalityRequest(current, request)) {
    const field = changed[0] as keyof NecrologioData;
    const before = String(current[field] || ""), after = String(result[field] || "");
    const locality = current.localita!;
    let exactDeletion = false;
    for (let at = before.indexOf(locality); at >= 0; at = before.indexOf(locality, at + 1)) {
      if (deleteSlice(before, at, at + locality.length) === after) exactDeletion = true;
    }
    if (changed.length !== 1 || !bodyFields.has(field) || result.localita !== current.localita
      || !exactDeletion || localityCount(result) !== 1) {
      throw new FlowError("intent_unresolved", "La proposta non elimina soltanto la copia superflua della località.");
    }
  }
  trace("edit.result", { phase, outcome: "applied", operationCount: operations.length,
    changedFields: changed.length, durationMs: Date.now() - started });
  return result;
}

export function draftFingerprint(data: NecrologioData): string {
  // A stable content identity; no hashing dependency or persisted personal data.
  return JSON.stringify(Object.entries(data).sort(([a], [b]) => a.localeCompare(b)));
}
