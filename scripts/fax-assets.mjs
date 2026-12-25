import { cpSync, mkdirSync } from "node:fs";
const dest = "public/fax-pdf";
mkdirSync(dest, {recursive:true});
for (const file of ["build/pdf.worker.min.mjs","cmaps","standard_fonts","wasm","LICENSE"]) {
  cpSync("node_modules/pdfjs-dist/"+file, dest+"/"+file, {recursive:true});
}
