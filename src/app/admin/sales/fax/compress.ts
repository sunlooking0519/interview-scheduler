import { PDFDocument } from "pdf-lib";

// Leave space below the mobile app's decimal 8 MB cutoff.
export const limit = 7_500_000;
export type Sheet = { width:number; height:number; jpg:Uint8Array };

async function pack(sheets:Sheet[]):Promise<Uint8Array[]> {
  const doc = await PDFDocument.create();
  for (const {width,height,jpg} of sheets) {
    const image = await doc.embedJpg(jpg);
    doc.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
  }
  const bytes = await doc.save();
  if (bytes.length <= limit) return [bytes];
  if (sheets.length === 1) throw new Error("한 페이지가 8MB를 넘습니다. 원본 크기를 줄여 주세요.");
  const mid = Math.ceil(sheets.length/2);
  return [...await pack(sheets.slice(0,mid)), ...await pack(sheets.slice(mid))];
}

export async function shrink(pdf:Uint8Array,cache?:Map<number,Sheet>,cover=false) {
  const engine = await import("pdfjs-dist");
  const root = "/fax-pdf/";
  engine.GlobalWorkerOptions.workerSrc = root+"build/pdf.worker.min.mjs?v="+engine.version;
  const task = engine.getDocument({data:pdf,cMapUrl:root+"cmaps/",cMapPacked:true,
    standardFontDataUrl:root+"standard_fonts/",wasmUrl:root+"wasm/",isEvalSupported:false});
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d",{willReadFrequently:true});
  if (!ctx) throw new Error("PDF 압축을 지원하는 브라우저에서 다시 시도하세요.");
  const parts:Uint8Array[] = [];
  let sheets:Sheet[] = [], size = 0;
  try {
    const source = await task.promise;
    const render=async (i:number):Promise<Sheet>=>{
      const page = await source.getPage(i);
      const {width,height} = page.getViewport({scale:1});
      const viewport = page.getViewport({scale:2200/Math.max(width,height)});
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({canvas,viewport,background:"white"}).promise;
      page.cleanup();
      const pixels = ctx.getImageData(0,0,canvas.width,canvas.height);
      const data = pixels.data;
      for(let k=0;k<data.length;k+=4) {
        data[k]=data[k+1]=data[k+2]=(77*data[k]+150*data[k+1]+29*data[k+2])>>8;
      }
      ctx.putImageData(pixels,0,0);
      const blob = await new Promise<Blob>((resolve,reject)=>canvas.toBlob(
        b=>b ? resolve(b) : reject(new Error("페이지 압축에 실패했습니다.")),"image/jpeg",0.82));
      return {width,height,jpg:new Uint8Array(await blob.arrayBuffer())};
    }
    for(let i=1;i<=source.numPages;i++) {
      const index=cover?i-1:i;
      const sheet=(index>0 && cache?.get(index)) || await render(i);
      if(index>0 && cache && !cache.has(index)) cache.set(index,sheet);
      const cost=sheet.jpg.byteLength+2048;
      if(sheets.length && size+cost>limit) {
        parts.push(...await pack(sheets));
        sheets=[]; size=0;
      }
      sheets.push(sheet);
      size+=cost;
    }
    if(sheets.length) parts.push(...await pack(sheets));
    return parts;
  } finally {
    canvas.width=canvas.height=0;
    await task.destroy();
  }
}
