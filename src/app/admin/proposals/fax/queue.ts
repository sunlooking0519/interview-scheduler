import type { Folder } from "../../sales/fax/drive";
import type { Destination } from "./start";

export type Item = {
  key:string; status:"대기"|"저장 완료"|"건너뜀"|"실패";
  links:string[]; recipient?:string; error?:string; parts?:number;
};
export type Batch = {
  ids:string[]; items:Item[]; current:number; folder:Folder|null; cover:boolean;
};
export const keyOf=(row:Destination)=>row.kind+row.id;
export function startBatch(rows:Destination[],ids:string[],current:number,folder:Folder|null):Batch {
  return {ids,current,folder,cover:true,items:rows.map(row=>({key:keyOf(row),status:"대기",links:[]}))};
}
export function pending(batch:Batch,failedOnly=false) {
  return batch.items.flatMap((item,index)=>item.status==="실패" || (!failedOnly && item.status==="대기") ? [index] : []);
}
export function restore(raw:string|null):Batch|null {
  try {
    const b=JSON.parse(raw || "null");
    if(!b || !Array.isArray(b.items) || !Number.isInteger(b.current) || !b.items[b.current] ||
      !Array.isArray(b.ids) || b.ids.length<1 || b.ids.length>4 ||
      new Set(b.items.map((r:Item)=>r.key)).size!==b.items.length ||
      !b.items.every((r:Item)=>typeof r.key==="string" && (r.recipient===undefined || typeof r.recipient==="string") &&
        Array.isArray(r.links) && r.links.every(url=>/^https:\/\/drive\.google\.com\/file\/d\/[\w-]+\/view$/.test(url)))) return null;
    return b;
  } catch { return null; }
}
