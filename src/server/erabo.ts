// One Erabo chapter becomes one native question. Do not import untrusted
// HTML, SVG, callback addresses, scripts or asset paths from a studio spec.
import type { EraboBrief } from "../shared/types";
type RecordData = Record<string, unknown>;

function object(value: unknown, name: string): RecordData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(name+" must be an object");
  return value as RecordData;
}
function plain(value: unknown, limit: number, name: string, optional = false): string {
  if (value == null && optional) return "";
  if (typeof value !== "string" || (!value.trim() && !optional) || Array.from(value).length>limit) throw new Error(name+" must be text of at most "+limit+" characters");
  return value.trim();
}
function flag(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error("Erabo flags must be boolean");
  return value;
}

export function fromErabo(input: RecordData): { ask: RecordData; brief?: EraboBrief } {
  if (input.erabo === undefined) return {ask:input};
  if (["questions","question","options","multi","recommended"].some(key=>input[key]!==undefined))
    throw new Error("Use one erabo chapter or a plain question, not both");
  const c=object(input.erabo,"erabo"), q=object(c.question,"erabo.question");
  const prompt=plain(q.title,200,"title");
  const id=plain(q.id,96,"question.id");
  const subtitle=plain(q.subtitle,140,"subtitle",true);
  const risk=plain(q.riskNote,160,"riskNote",true);
  const analogy=plain(c.analogy,180,"analogy",true);
  const details=plain(c.techDetails,8000,"techDetails",true);
  if (!Array.isArray(q.options)||q.options.length<2||q.options.length>4) throw new Error("Erabo cards take 2 to 4 options");
  const ids=new Set<string>();
  let recommended:number|undefined, risky=!!risk;
  const options=q.options.map((item,i)=>{
    const v=object(item,"option"), key=plain(v.id,32,"option.id");
    if (ids.has(key)) throw new Error("Duplicate Erabo option.id");
    ids.add(key);
    const summary=plain(v.desc,35,"option.desc");
    const source=plain(v.sourceText,500,"option.sourceText",true);
    if (flag(v.recommended,false)) {
      if (recommended!==undefined) throw new Error("Choose at most one recommendation");
      recommended=i;
    }
    if (v.reversible!==undefined && v.reversible!==true && v.reversible!=="yes") risky=true;
    return {id:key,label:plain(v.title,100,"option.title"),summary,source:source||summary,reversible:v.reversible,why:v.why};
  });
  const requireExplicit=flag(q.requireExplicit,false)||risky||!flag(q.preselect,true)||recommended===undefined;
  const brief:EraboBrief={
    questionId:id, requireExplicit, showFull:flag(c.showFull,false),
    options:options.map(({id,summary,source})=>({id,summary,source}))
  };
  const context=[plain(input.context,12000,"context",true),analogy,...options.map(o=>o.label+"\n"+o.source),details].filter(Boolean).join("\n\n");
  const ask={...input,title:input.title??c.title??prompt,decide:prompt,question:prompt,stopped:input.stopped??subtitle,
    reassurance:risk||input.reassurance,context,
    options:options.map(({label,reversible,why})=>({label,reversible,why})),
    ...(recommended!==undefined?{recommended}:{})};
  return {ask,brief};
}
