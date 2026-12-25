import { limit, shrink, type Sheet } from "./compress";
import { defaultFaxRecipient } from "./recipient";
import { PDFDocument, PageSizes } from "pdf-lib";
import type { Job } from "./fax";

function coverImage(job: Job, pages: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 1240;
  canvas.height = 1754;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("표지를 생성하지 못했습니다.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0,0,1240,1754);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "middle";
  const font = (size: number) => {
    ctx.font = '700 ' + size + 'px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif';
  };
  const line = (text: string, x: number, y: number, size: number, width = 1140-x) => {
    font(size);
    ctx.fillText(text,x,y,width);
  };
  const rule = (y: number, weight = 3) => ctx.fillRect(100,y,1040,weight);
  // Keep long names and attachment titles on two balanced lines.
  const entry = (text: string, x: number, y: number, size: number) => {
    const width = 1140-x;
    font(size);
    if (ctx.measureText(text).width <= width) return line(text,x,y,size);
    const chars = Array.from(text);
    const mid = Math.ceil(chars.length/2);
    const split = chars.findIndex((c,i)=>c===" " && Math.abs(i-mid)<=chars.length/8);
    const at = split > 0 ? split : mid;
    line(chars.slice(0,at).join("").trim(),x,y-21,34);
    line(chars.slice(at).join("").trim(),x,y+21,34);
  };
  const date = new Date(job.created_at).toLocaleDateString("ko-KR",{timeZone:"Asia/Seoul"});
  line("FAX",100,152,94);
  line("제안서 송부",335,158,54);
  ctx.textAlign = "right";
  line(date,1140,130,32,340);
  line("표지 포함 총 "+pages+"쪽",1140,183,31,340);
  ctx.textAlign = "left";
  rule(239,9);
  line("수신 기관",100,334,34);
  entry(job.organization,325,334,57);
  rule(420);
  line("담당자",100,489,34);
  entry(job.recipient?.trim() || defaultFaxRecipient,325,489,45);
  rule(558);
  line("수신 팩스",100,624,34);
  line(job.number.replace(/^(02|0\d{2,3}?)(\d{3,4})(\d{4})$/, "$1-$2-$3"),325,624,51);
  rule(690,7);
  line("발신",100,762,34);
  line("와이즈교육 김경희총국",325,762,41);
  rule(832);
  line("첨부 자료",100,910,45);
  ctx.textAlign = "right";
  line("총 "+job.files.length+"건",1140,910,34,300);
  ctx.textAlign = "left";
  rule(960,6);
  job.files.forEach((file,i) => {
    const y = 1018+i*110;
    line(String(i+1).padStart(2,"0"),100,y,37);
    entry(file.title,210,y,38);
    if (i < job.files.length-1) rule(y+55);
  });
  rule(1420,7);
  line("수신하신 분께서는",100,1516,34,405);
  line("담당자에게 전달해 주세요.",100,1568,34,405);
  ctx.textAlign = "right";
  line("김경희/ 와이즈교육 41사업단 총국장",1140,1475,35,605);
  line("010.9646.0519",1140,1540,36,605);
  line("070.7123.9057",1140,1590,36,605);
  line("raccoon08@naver.com",1140,1640,34,605);
  return canvas.toDataURL("image/png");
}

// Each work session has a fixed ordered set of proposals. Never cache its recipient cover.
export type BatchCache = {sources:Map<string,ArrayBuffer>; sheets:Map<number,Sheet>};
export async function buildFax(job: Job, cache?: BatchCache) {
  const doc = await PDFDocument.create();
  let bytes = 0;
  for (const item of job.files) {
    let buffer = cache?.sources.get(item.id);
    if (!buffer) {
      const response = await fetch("/admin/proposals/file?batch&id="+encodeURIComponent(item.id), {cache:"no-store"});
      if (!response.ok || !response.headers.get("content-type")?.startsWith("application/pdf"))
        throw new Error("제안서 접근 권한과 로그인 상태를 확인하세요.");
      buffer = await response.arrayBuffer();

    }
    bytes += buffer.byteLength;
    if (bytes > 32*1024*1024) throw new Error("선택한 PDF 합계가 32MB를 넘습니다. 자료를 나누어 준비하세요.");
    cache?.sources.set(item.id,buffer);
    const source = await PDFDocument.load(buffer);
    if (!source.getPageCount()) throw new Error("빈 PDF는 사용할 수 없습니다.");
    const pages = await doc.copyPages(source, source.getPageIndices());
    pages.forEach(page => doc.addPage(page));
  }
  if (job.cover) {
    const image = await doc.embedPng(coverImage(job,doc.getPageCount()+1));
    const page = doc.insertPage(0,PageSizes.A4);
    page.drawImage(image,{x:0,y:0,...page.getSize()});
  }
  const pdf = await doc.save();
  const originalSize = pdf.length;
  const parts = originalSize > limit ? await shrink(pdf,cache?.sheets,job.cover) : [pdf];
  const name = job.organization.replace(/[^가-힣a-zA-Z0-9_-]/g,"_").slice(0,60)+"_팩스_"+job.id.slice(0,8);
  const files = parts.map((part,i)=>new File([new Uint8Array(part)],name+(parts.length>1?"_"+String(i+1).padStart(3,"0"):"")+".pdf",{type:"application/pdf"}));
  return { files, originalSize, pages:doc.getPageCount() };
}
