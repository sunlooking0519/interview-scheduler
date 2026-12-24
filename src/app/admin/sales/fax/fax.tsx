"use client";

import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { extractFax } from "@/features/admin/sales-card-ocr";
import { recognizeBusinessCard } from "@/features/admin/recognize-business-card";

type Proposal = {id:string; title:string};
export type Job = {
  id:string; number:string; organization:string; recipient:string; cover:boolean;
  files:Proposal[]; created_at:string;
};
export type Workspace = {
  kind:string; org:string; number:string|null; organization:string; files:Proposal[];
  job:Job|null; history:(Job & {result:string; recorded_at:string})[];
};
type Action = (form:FormData)=>Promise<void>;
const panel="space-y-4 rounded-2xl border border-slate-200 bg-white p-5";
const field="mt-1 block w-full rounded-xl border border-slate-300 p-3";
const button="inline-block rounded-xl border border-slate-300 px-4 py-3 text-sm font-bold disabled:opacity-40";
const primary=button+" bg-indigo-700 text-white";

function Submit({value, label, disabled=false}: {value:string; label:string; disabled?:boolean}) {
  const {pending} = useFormStatus();
  return <button name="action" value={value} disabled={disabled || pending} className={value==="failed"?button:primary}>{label}</button>;
}

export function Fax({workspace:w,action,suggestions}:{workspace:Workspace;action:Action;suggestions:string[]}) {
  const [number,setNumber]=useState(w.number || "");
  const [reading,read]=useState(false);
  const [note,notify]=useState("");
  const [ids,select]=useState<string[]>([]);
  const digits=number.replace(/[\s()-]/g,"");
  if (w.job) return <Prepared job={w.job} action={action}/>;
  return <>
    <form className={panel} action={action}>
      <label className="block font-bold">수신 팩스번호
        <input className={field} type="tel" name="number" value={number} disabled={reading} maxLength={24}
          placeholder="지역번호 포함" onChange={e=>setNumber(e.target.value)}/>
      </label>
      {suggestions.length>0 && <div className="flex flex-wrap items-center gap-2 text-sm">
        저장된 명함에서 찾은 번호
        {suggestions.map(fax=><button type="button" className={button} key={fax} disabled={reading}
          onClick={()=>{setNumber(fax);notify("명함 원본과 대조한 뒤 번호를 저장하세요.");}}>{fax}</button>)}
      </div>}
      <label className="block text-sm">명함에서 팩스번호 인식
        <input className={field} type="file" accept="image/jpeg,image/png,image/webp" disabled={reading} onChange={async e=>{
          const file=e.target.files?.[0];
          e.target.value="";
          if (!file) return;
          read(true);
          notify("명함을 읽고 있습니다…");
          try {
            const fax=extractFax((await recognizeBusinessCard(file)).text);
            if (fax) setNumber(fax);
            notify(fax?"인식한 번호를 원본과 대조한 뒤 저장하세요.":"팩스번호를 찾지 못했습니다. 직접 입력하세요.");
          } catch { notify("명함을 읽지 못했습니다. 10MB 이하 이미지를 선택하거나 직접 입력하세요."); }
          finally { read(false); }
        }}/>
      </label>
      {note && <p role="status">{note}</p>}
      {digits && !/^0[2-9][0-9]{7,10}$/.test(digits) && <p role="alert">지역번호를 포함한 팩스번호를 확인하세요.</p>}
      <Submit value="save" label={digits?"팩스번호 저장":"저장한 번호 삭제"}
        disabled={reading || digits===(w.number||"") || (!!digits && !/^0[2-9][0-9]{7,10}$/.test(digits))}/>
    </form>
    <form className={panel} action={action}>
      <input type="hidden" name="number" value={w.number || ""}/>
      <h2 className="font-bold">팩스 자료 선택 · 최대 4개</h2>
      <p className="text-sm">선택한 순서로 PDF 한 개를 만듭니다. 원본 합계 최대 32MB입니다. 휴대폰 팩스 앱에서 직접 발송하세요.</p>
      {w.files.length===0 && <p>보관함에서 발송용 제안서를 먼저 지정하세요.</p>}
      {w.files.map(f=><label key={f.id} className="flex items-center gap-2">
        <input type="checkbox" checked={ids.includes(f.id)} disabled={ids.length>=4&&!ids.includes(f.id)}
          onChange={e=>select(e.target.checked?[...ids,f.id]:ids.filter(id=>id!==f.id))}/>
        {ids.includes(f.id) && (ids.indexOf(f.id)+1)+". "}{f.title}
      </label>)}
      {ids.map(id=><input key={id} type="hidden" name="pdf" value={id}/>)}
      <label className="block">수신 담당자 (선택)<input name="recipient" maxLength={60} className={field}/></label>
      <label className="block"><input name="cover" type="checkbox" defaultChecked/> 표지 추가 · 와이즈교육 김경희총국</label>
      {(!w.number || digits!==w.number) && <p className="text-sm text-indigo-800">팩스번호를 먼저 저장하세요.</p>}
      <Submit value="prepare" label="PDF · 휴대폰 QR 준비" disabled={reading||!ids.length||!w.number||digits!==w.number}/>
    </form>
  </>;
}

function Prepared({job,action}:{job:Job;action:Action}) {
  const [pdf,setPdf]=useState<{file:File;pages:number;url:string}|null>(null);
  const [error,fail]=useState("");
  const [note,notify]=useState("");
  const [qr,setQr]=useState("");
  const [shareable,allowShare]=useState(false);
  useEffect(()=>{
    let closed=false, url="";
    import("./document").then(m=>m.buildFax(job)).then(result=>{
      if (closed) return;
      url=URL.createObjectURL(result.file);
      setPdf({...result,url});
      allowShare(!!navigator.canShare?.({files:[result.file]}));
    }).catch(e=>{
      if (!closed) fail(e instanceof Error && /[가-힣]/.test(e.message)?e.message:"PDF를 만들 수 없습니다. 암호 설정이나 파일 손상 여부를 확인하세요.");
    });
    return ()=>{closed=true;if(url) URL.revokeObjectURL(url);};
  },[job]);
  return <>
    <section className={panel}>
      <h2 className="text-xl font-bold">{job.number} · {job.recipient || "담당자"}</h2>
      <p>{job.cover && "표지 · "}{job.files.map(f=>f.title).join(" · ")}</p>
      <p className="text-sm">번호를 복사하고 PDF를 팩스 앱으로 공유한 뒤, 앱에서 수신번호와 요금을 확인하고 발송하세요. 공유만으로 발송되지 않습니다.</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} onClick={async()=>{
          try {await navigator.clipboard.writeText(job.number);notify("팩스번호를 복사했습니다.");}
          catch {notify("위 번호를 길게 눌러 복사하세요.");}
        }}>번호 복사</button>
        <button className={button} onClick={()=>setQr(qr?"":location.origin+"/admin/sales/fax?job="+job.id)}>{qr?"QR 닫기":"휴대폰 QR 보기"}</button>
      </div>
      {qr && <div className="grid justify-items-center gap-2 text-sm">
        <QRCodeSVG value={qr} size={210} marginSize={4} title="휴대폰에서 팩스 자료 열기"/>
        같은 계정으로 로그인하세요. 준비 후 30분간 유효합니다.
      </div>}
      {error ? <p role="alert" className="text-red-700">{error}</p> : !pdf ? <p role="status">PDF 준비 중…</p> : <>
        <p className="font-bold">총 {pdf.pages}쪽 · {(pdf.file.size/1048576).toFixed(2)}MB</p>
        <div className="flex flex-wrap gap-2">
          <a href={pdf.url} target="_blank" rel="noopener noreferrer" className={button}>미리보기</a>
          <a href={pdf.url} download="fax.pdf" className={button}>PDF 저장</a>
          {shareable && <button className={primary} onClick={async()=>{
            try {await navigator.share({files:[pdf.file]});notify("공유 후 팩스 앱에서 발송 결과를 확인하세요.");}
            catch(e){if (!(e instanceof Error && e.name==="AbortError")) notify("공유할 수 없습니다. PDF를 저장한 뒤 앱에서 첨부하세요.");}
          }}>팩스 앱으로 공유</button>}
        </div>
        <p className="text-sm text-slate-600">공유 버튼이나 팩스 앱이 보이지 않으면 PDF를 저장한 뒤 앱에서 첨부하세요.</p>
      </>}
      {note && <p role="status">{note}</p>}
    </section>
    <form className={panel} action={action}>
      <h2 className="font-bold">발송 결과 직접 기록</h2>
      <p className="text-sm">준비 후 30분 이내에 한 기기에서만 기록하세요. 기록하면 QR 링크가 만료됩니다.</p>
      <label className="block"><input type="checkbox" required/> 팩스 앱에서 실제 발송 결과를 확인했습니다.</label>
      <div className="flex flex-wrap gap-2"><Submit value="sent" label="성공 기록"/><Submit value="failed" label="실패 기록"/></div>
    </form>
  </>;
}
