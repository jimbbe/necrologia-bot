import type { NecrologioData } from "../session.js";
import { visibleName } from "../draft.js";

export interface EditorField { selectors: string[]; value: string; required?: boolean }
export function editorFields(data: NecrologioData): EditorField[] {
  const field = (name: string, value = "", required = false): EditorField => ({
    selectors: [`[name="${name}"]`], value, required,
  });
  const fields = [
    field("CENTER_1_82_nome-defunto-obbligatorio", visibleName(data), true),
    field("RIGHT_1_76_ver", data.versetto), field("LEFT_1_90_tes", data.testo_apertura, true),
    field("CENTER_1_79_tit", data.titolo_defunto), field("LEFT_1_87_tes", data.testo_chiusura),
    field("LEFT_1_88_loc", data.localita, true), field("CENTER_1_437_sot", data.sottotitolo_defunto),
    field("LEFT_1_89_tes", data.testo_centrale), field("LEFT_1_84_ono-funebri", data.onoranze_funebri),
  ];
  if (["anniversario", "ringraziamento-trigesimo"].includes(data.tipologia)) {
    const names = ["CENTER_1_78_titolo-necrologio-obbligatorio", "CENTER_2_78_titolo-necrologio-obbligatorio"];
    if (data.tipologia === "anniversario") names.reverse();
    fields.push({ selectors: names.map(name => `[name="${name}"]`), value: data.titolo_necrologio!, required: true });
  }
  if (data.tipologia === "anniversario") fields.push(
    field("LEFT_3_81_dat", data.data_morte, true), field("RIGHT_1_502_dat", data.data_anniversario, true));
  return fields;
}
