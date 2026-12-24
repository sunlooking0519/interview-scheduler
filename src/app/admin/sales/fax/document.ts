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
  ctx.fillStyle = "#111";
  const line = (text: string, y: number, size=34) => {
    ctx.font = "bold " + size + "px sans-serif";
    ctx.fillText(text, 95, y, 1050);
  };
  line("FAX   |   자료 송부", 185, 66);
  ctx.fillRect(95,230,1050,5);
  line("수신    " + job.organization,340);
  line("담당    " + (job.recipient || "담당자님"),425);
  line("팩스    " + job.number,510);
  line("발신    와이즈교육 김경희총국",630);
  line("작성일    " + new Date(job.created_at).toLocaleDateString("ko-KR",{timeZone:"Asia/Seoul"}),715);
  line("총 " + pages + "쪽 (표지 포함)",800);
  ctx.fillRect(95,870,1050,3);
  line("요청하신 자료를 보내드립니다.",985,40);
  job.files.forEach((file,i) => line((i+1)+". "+file.title,1100+i*95));
  line("감사합니다.",1580);
  return canvas.toDataURL("image/png");
}

export async function buildFax(job: Job) {
  const doc = await PDFDocument.create();
  let bytes = 0;
  for (const item of job.files) {
    const response = await fetch("/admin/proposals/file?batch&id="+encodeURIComponent(item.id), {cache:"no-store"});
    if (!response.ok || !response.headers.get("content-type")?.startsWith("application/pdf"))
      throw new Error("제안서 접근 권한과 로그인 상태를 확인하세요.");
    const buffer = await response.arrayBuffer();
    bytes += buffer.byteLength;
    if (bytes > 32*1024*1024) throw new Error("선택한 PDF 합계가 32MB를 넘습니다. 자료를 나누어 준비하세요.");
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
  return { file: new File([new Uint8Array(pdf)],"fax.pdf",{type:"application/pdf"}), pages:doc.getPageCount() };
}
