"use client";

import { chooseFolder, type Connection, saveDrive, folderUrl, type Folder } from "./drive";
import { defaultFaxRecipient } from "./recipient";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { extractFax } from "@/features/admin/sales-card-ocr";
import { recognizeBusinessCard } from "@/features/admin/recognize-business-card";

import { ProposalPicker, selectedProposals, type Proposal } from "./proposals";
export type Job = {
  id:string; number:string; organization:string; recipient:string; cover:boolean;
  files:Proposal[]; created_at:string;
};
type DriveSettings = { pickerProject?:string; driveFolder?:Folder & {linkEditable:boolean}; driveUnavailable?:boolean };
export type Workspace = DriveSettings & {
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

export function Fax({workspace:w,action,suggestions,files,owner}:{owner:string;workspace:Workspace;files:string;action:Action;suggestions:string[]}) {
  const [number,setNumber]=useState(w.number || "");
  const [reading,read]=useState(false);
  const [note,notify]=useState("");
  const initial = selectedProposals(files,w.files);
  const changed = !!files && initial.join(",") !== files;
  const [ids,select]=useState<string[]>(changed ? [] : initial);
  const digits=number.replace(/[\s()-]/g,"");
  if (w.job) return <Prepared pickerProject={w.pickerProject} driveFolder={w.driveFolder} driveUnavailable={w.driveUnavailable} owner={owner} job={w.job} action={action}/>;
  return <>
    <form className={panel} action={action}>
      <input type="hidden" name="files" value={ids.join(",")}/>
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
      {changed && !ids.length && <p role="alert">발송 가능한 자료가 변경되었습니다. 제안서를 다시 선택하세요.</p>}
      <ProposalPicker files={w.files} ids={ids} select={select}/>
      {ids.map(id=><input key={id} type="hidden" name="pdf" value={id}/>)}
      <label className="block">수신 담당자 (선택)<input name="recipient" placeholder={defaultFaxRecipient} maxLength={60} className={field}/></label>
      <label className="block"><input name="cover" type="checkbox" defaultChecked/> 흑백 팩스 표지 추가 · 와이즈교육 김경희총국</label>
      {(!w.number || digits!==w.number) && <p className="text-sm text-indigo-800">팩스번호를 먼저 저장하세요.</p>}
      <Submit value="prepare" label="PDF · 휴대폰 QR 준비" disabled={reading||!ids.length||!w.number||digits!==w.number}/>
    </form>
  </>;
}

function Prepared({job,action,owner,pickerProject,driveFolder:initialFolder,driveUnavailable}:DriveSettings & {owner:string;job:Job;action:Action}) {
  const [pdf,setPdf]=useState<{files:File[];pages:number;originalSize:number;urls:string[]}|null>(null);
  const [error,fail]=useState("");
  const [note,notify]=useState("");
  const [qr,setQr]=useState("");
  const [driveFolder,remember]=useState<Folder|undefined>(initialFolder);
  const [connection,setConnection]=useState<Connection>();
  const [picking,setPicking]=useState(false);
  const storageKey="fax-drive-folder:"+owner;
  const [folder,setFolder]=useState(()=>{
    if(driveFolder) return folderUrl(driveFolder);
    try { return localStorage.getItem(storageKey) || "팩스 발송"; }
    catch { return "팩스 발송"; }
  });
  const [waiting,setWaiting]=useState<AbortController|null>(null);
  const [target,setTarget]=useState<Folder|null>(null);
  const [status,progress]=useState("");
  const [driveError,setDriveError]=useState("");
  const [saving,setSaving]=useState(false);
  const [links,setLinks]=useState<string[]>([]);
  useEffect(()=>{
    let closed=false;
    let urls:string[]=[];
    import("./document").then(m=>m.buildFax(job)).then(result=>{
      if (closed) return;
      urls=result.files.map(file=>URL.createObjectURL(file));
      setPdf({...result,urls});
    }).catch(e=>{
      if (!closed) fail(e instanceof Error && /[가-힣]/.test(e.message)?e.message:"PDF를 만들 수 없습니다. 암호 설정이나 파일 손상 여부를 확인하세요.");
    });
    return ()=>{closed=true;urls.forEach(url=>URL.revokeObjectURL(url));};
  },[job]);
  return <>
    <section className={panel}>
      <h2 className="text-xl font-bold">{job.number} · {job.recipient?.trim() || (job.cover ? defaultFaxRecipient : "담당자")}</h2>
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
        <p className="font-bold">총 {pdf.pages}쪽 · 원본 {(pdf.originalSize/1e6).toFixed(2)}MB · 발송용 {pdf.files.length}개</p>
        {pdf.originalSize>7500000 && <p>모바일팩스용으로 압축했습니다. 미리보기에서 작은 글씨를 확인하세요.</p>}
        {pdf.files.length>1 && <p className="font-semibold text-amber-900">번호순으로 한 파일씩 따로 발송하세요. 모든 파일을 보낸 뒤 성공을 기록하세요.</p>}
        <div className="space-y-3 rounded-xl border border-slate-200 p-4">
          <button type="button" className={button} disabled={saving || !!links.length} onClick={async()=>{
            setDriveError("");
            setPicking(true);
            setSaving(true);
            setConnection(undefined);
            const controller=new AbortController();
            setWaiting(controller);
            try {
              const selected=await chooseFolder(progress,controller.signal);
              remember(selected.folder);
              setFolder(folderUrl(selected.folder));
              setTarget(null);
              setConnection(selected.session);
              progress(selected.folder.name+" 폴더를 기본 위치로 지정했습니다. PDF 저장 버튼을 눌러 주세요.");
            } catch(e) {
              progress("");
              setDriveError(e instanceof Error && /[가-힣]/.test(e.message)?e.message:"Google Picker API 설정과 네트워크 연결을 확인하세요.");
            } finally {setPicking(false);setWaiting(null);setSaving(false);}
          }}>{picking?"폴더 선택 중…":"Google 폴더 선택"}</button>
          <p className="text-sm">기존 폴더는 처음 한 번 직접 선택하세요. 선택한 위치는 이 계정에 저장됩니다. 공유 폴더의 PDF는 다른 사람도 볼 수 있습니다.</p>
          <label className="block font-semibold">Google Drive 저장 폴더
            <input className={field} value={folder} disabled={saving || !!links.length}
              onChange={e=>{setFolder(e.target.value);setConnection(undefined);setTarget(null);progress("");setDriveError("");}} placeholder="폴더 이름 또는 Google Drive 폴더 링크"/>
          </label>
          {driveFolder && folder===folderUrl(driveFolder) ? <div className="text-sm">
            <a href={folder} target="_blank" rel="noopener noreferrer" className="font-bold underline">기본 저장 위치 · {driveFolder.name} ↗</a>
            {driveFolder.linkEditable && <p className="font-bold text-amber-900">설정 당시 링크가 있는 누구나 편집할 수 있는 폴더입니다. 저장 전에 공유 범위를 확인하세요.</p>}
          </div> : <p className="text-sm">이름을 입력하면 내 드라이브 최상위에 앱 전용 폴더를 만들거나 재사용합니다. 기존 폴더는 앱에 접근 권한이 있는 폴더 링크를 붙여넣으세요. 공유 폴더는 다른 사람도 PDF를 볼 수 있습니다.</p>}
          {driveUnavailable && !driveFolder && <p role="alert">저장 위치를 불러오지 못했습니다. 새로고침하세요.</p>}
          <button type="button" className={primary} disabled={(driveUnavailable && !driveFolder) || !folder.trim() || saving || links.length===pdf.files.length} onClick={async()=>{
            setDriveError("");
            setSaving(true);
            const controller=new AbortController();
            setWaiting(controller);
            try {
              setConnection(undefined);
              await saveDrive(pdf.files,folder,links.length?target:null,links.length,destination=>{
                setWaiting(null);
                setTarget(destination);
                try { localStorage.setItem(storageKey,folderUrl(destination)); } catch { /* optional */ }
              },url=>setLinks(prev=>[...prev,url]),progress,controller.signal,connection);
            } catch(e) {
              progress("");
              setDriveError(e instanceof Error && /[가-힣]/.test(e.message) ? e.message : "저장 연결이 끊겼습니다. 폴더에서 파일을 확인한 뒤 다시 시도하세요.");
            } finally { setWaiting(null); setSaving(false); }
          }}>{saving ? "처리 중…" : links.length===pdf.files.length ? "Drive 저장 완료" : links.length ? "남은 PDF 저장 · Google Drive" : "PDF 저장 · Google Drive"}</button>
          {waiting && <button className={button} type="button" onClick={()=>waiting.abort()}>연결 대기 취소</button>}
          {target && <a className={button} href={folderUrl(target)} target="_blank" rel="noopener noreferrer">{target.name} 폴더 열기 ↗</a>}
          {(picking || driveError.includes("Google Picker")) && <p className="text-sm">선택기가 열리지 않으면 <a className="font-bold underline" target="_blank" rel="noopener noreferrer"
            href={"https://console.cloud.google.com/apis/library/picker.googleapis.com"+(pickerProject?"?project="+pickerProject:"")}>이 프로젝트의 Google Picker API 설정</a>을 확인하세요.</p>}
          {driveError && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-900">
            <strong>Drive 저장 미완료</strong><p>{driveError}</p>
            {driveError.includes("Google Drive API") && <a className="font-bold underline" target="_blank" rel="noopener noreferrer"
              href={"https://console.cloud.google.com/apis/library/drive.googleapis.com"+(driveError.match(/프로젝트 번호 (\d+)/)?.[1] ? "?project="+driveError.match(/프로젝트 번호 (\d+)/)?.[1] : "")}>Google Drive API 사용 설정 열기 ↗</a>}
          </div>}
          {status && <p className="text-sm font-semibold" role="status">{status}</p>}
        </div>
        {pdf.files.map((file,i)=><div key={file.name} className="space-y-2">
          <p className="break-all">{file.name} · {(file.size/1e6).toFixed(2)}MB</p>
          <div className="flex flex-wrap gap-2">
          <a href={pdf.urls[i]} target="_blank" rel="noopener noreferrer" className={button}>미리보기</a>
          <a href={pdf.urls[i]} download={file.name} className={button}>기기에 저장</a>
          {links[i] && <a className={button} href={links[i]} target="_blank" rel="noopener noreferrer">Drive에서 열기</a>}
          {navigator.canShare?.({files:[file]}) && <button className={primary} onClick={async()=>{
            try {await navigator.share({files:[file]});notify("공유 후 팩스 앱에서 발송 결과를 확인하세요.");}
            catch(e){if (!(e instanceof Error && e.name==="AbortError")) notify("공유할 수 없습니다. PDF를 저장한 뒤 앱에서 첨부하세요.");}
          }}>팩스 앱으로 공유</button>}
          </div>
        </div>)}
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
