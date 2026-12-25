"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { StartFax, type Destination } from "./start";
import { keyOf, pending, restore, startBatch, type Batch, type Item } from "./queue";
import { prepareSchool } from "./prepare";
import { chooseFolder, folderUrl, openDrive, type Connection, type Folder } from "../../sales/fax/drive";
import { defaultFaxRecipient } from "../../sales/fax/recipient";
import type { Proposal } from "../../sales/fax/proposals";
import type { Job } from "../../sales/fax/fax";
import type { BatchCache, buildFax } from "../../sales/fax/document";

type Props={owner:string;destinations:Destination[];files:Proposal[];folder:Folder|null};
type Ready={index:number;job:Job;pdf:Awaited<ReturnType<typeof buildFax>>};
const panel="rounded-2xl border border-slate-200 bg-white p-5 space-y-4";
const btn="inline-block rounded-xl border border-slate-300 px-4 py-3 text-sm font-bold disabled:opacity-40";
const primary=btn+" bg-indigo-700 text-white";
const message=(e:unknown)=>e instanceof Error && /[가-힣]/.test(e.message)?e.message:"작업에 실패했습니다. 연결과 Drive 저장 위치를 확인하세요.";

export function FaxWork(props:Props) {
  const storageKey="fax-work-v1:"+props.owner;
  const mounted=useSyncExternalStore(subscribe,()=>true,()=>false);
  if(!mounted) return <p role="status">학교 목록 불러오는 중…</p>;
  return <Workspace key={storageKey} {...props} storageKey={storageKey}/>;
}
function subscribe(){return ()=>{};}

function Workspace(props:Props & {storageKey:string}) {
  const {storageKey}=props;
  const [batch,setBatch]=useState<Batch|null>(()=>{
    try { return restore(localStorage.getItem(storageKey)); } catch { return null; }
  });
  const [active,setActive]=useState(()=>location.hash==="#work");
  const [warning,warn]=useState("");
  function commit(next:Batch) {
    setBatch(next);
    try {localStorage.setItem(storageKey,JSON.stringify(next));}
    catch {warn("작업 상태를 저장하지 못했습니다. 창을 닫지 마세요.");}
  }
  function toggle(value:boolean) {
    history.replaceState(history.state,"",location.pathname+(value?"#work":""));
    setActive(value);
    window.scrollTo(0,0);
  }
  return <>
    {warning && <p role="alert">{warning}</p>}
    {active && batch ? <Work {...props} batch={batch} commit={commit} exit={()=>toggle(false)}/> : <>
      {batch && <button className={primary} onClick={()=>toggle(true)}>이전 작업 이어서 하기 · {batch.current+1}/{batch.items.length} · 저장 완료 {batch.items.filter(r=>r.status==="저장 완료").length}곳</button>}
      <StartFax files={props.files} destinations={props.destinations} begin={(rows,ids,index)=>{
        if(batch && !confirm("이 브라우저의 이전 작업 목록을 교체할까요? Drive 파일은 유지됩니다.")) return;
        commit(startBatch(rows,ids,index,batch?.folder ?? props.folder));toggle(true);
      }}/>
    </>}
  </>;
}

function Work({batch:b,commit,exit,destinations,files}:Props & {batch:Batch;commit:(next:Batch)=>void;exit:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [status,progress]=useState("");
  const [error,fail]=useState("");
  const [list,show]=useState(false);
  const [ready,preview]=useState<Ready|null>(null);
  const controller=useRef<AbortController|null>(null);
  const session=useRef<Connection|undefined>(undefined);
  const cache=useRef<BatchCache>({sources:new Map(),sheets:new Map()});
  const lookup=new Map(destinations.map(d=>[keyOf(d),d]));
  const rows=b.items.map(r=>lookup.get(r.key));
  const i=b.current, item=b.items[i], row=rows[i], count=b.items.length;
  const done=b.items.filter(r=>r.status==="저장 완료").length;
  const failed=pending(b,true);
  const titles=b.ids.map(id=>files.find(f=>f.id===id)?.title);
  const valid=titles.every(Boolean);
  const pdf=ready?.index===i?ready:null;
  const partial=b.items.some(r=>r.links.length && r.status!=="저장 완료");

  function move(index:number,skip=false) {
    commit({...b,current:index,items:b.items.map((r,n)=>skip && n===i?{...r,status:"건너뜀"}:r)});
    preview(null);progress("");fail("");show(false);
  }
  async function prepare(index:number) {
    const school=rows[index];
    if(!school || !valid) throw new Error("학교 또는 제안서가 변경되었습니다. 목록에서 다시 선택하세요.");
    const job=await prepareSchool(school,b.ids,b.items[index].recipient ?? school.contact ?? "",b.cover);
    if(!job) throw new Error("최신 팩스번호와 제안서 권한을 확인한 뒤 다시 시도하세요.");
    const {buildFax}=await import("../../sales/fax/document");
    const result=await buildFax(job,cache.current);
    return {index,job,pdf:result};
  }
  async function run(task:(signal:AbortSignal)=>Promise<void>) {
    if(controller.current) return;
    const control=new AbortController();
    controller.current=control;
    setBusy(true);fail("");progress("");
    try { await task(control.signal); }
    catch(e) {fail(message(e));progress("");}
    finally {controller.current=null;setBusy(false);}
  }
  async function generate() {
    progress("표지와 PDF를 준비하고 있습니다.");
    const result=await prepare(i);
    preview(result);progress("");
  }
  function save(mode:"one"|"next"|"batch"|"retry") {
    const multiple=mode==="batch" || mode==="retry";
    const indexes=multiple?pending(b,mode==="retry"):[i];
    if(!indexes.length) return;
    if(multiple && !confirm(indexes.length+"곳의 PDF를 "+(b.folder?.name || "팩스 발송")+" 폴더에 순서대로 저장할까요? 저장 완료와 건너뛴 학교는 제외됩니다. 팩스는 전송되지 않습니다.")) return;
    if(!multiple && item.status==="저장 완료" && !confirm("이미 저장된 학교입니다. 새 PDF를 추가로 저장할까요?")) return;
    void run(async signal=>{
      const existing=session.current;
      session.current=undefined;
      const drive=await openDrive("팩스 발송",b.folder,progress,signal,existing);
      let next={...b,folder:drive.target};
      let successes=0;
      let problems=0;
      let firstFailure:number|undefined;
      const patch=(index:number,change:Partial<Item>)=>{
        next={...next,current:index,items:next.items.map((r,n)=>n===index?{...r,...change}:r)};
        commit(next);
      };
      try {
        if(!b.folder && !confirm("저장할 폴더는 ‘"+drive.target.name+"’입니다. 계속할까요?")) { drive.finish();progress("저장을 취소했습니다.");return; }
        for(const index of indexes) {
          if(signal.aborted) break;
          const old=next.items[index];
          const duplicate=old.status==="저장 완료";
          patch(index,{});
          const label=rows[index]?.name || "기관 확인 필요";
          progress(label+" PDF 생성 중…");
          try {
            const prepared=!multiple && pdf && !duplicate ? pdf : await prepare(index);
            preview(prepared);
            if(signal.aborted) break;
            const parts=prepared.pdf.files;
            const links=duplicate?[]:[...old.links];
            if(links.length && parts.length!==old.parts) throw new Error("분할 파일 수가 변경되었습니다. 기존 파일을 확인하세요.");
            await drive.upload(parts,links.length,url=>{
              links.push(url);
              patch(index,{links:[...links],parts:parts.length,error:undefined,status:links.length===parts.length?"저장 완료":"대기"});
            });
            successes++;
          } catch(e) {
            problems++;
            firstFailure??=index;
            const reason=message(e);
            patch(index,{status:duplicate && next.items[index].links===old.links?"저장 완료":"실패",error:reason});
            if(!multiple || /만료|권한|저장 공간|로그인/.test(reason)) throw e;
          }
        }
        if(mode==="next" && successes && i+1<count) {
          patch(i+1,{});preview(null);
        } else if(firstFailure!==undefined) patch(firstFailure,{});
        progress((signal.aborted?"작업 중지 · ":"")+"저장 완료 "+successes+"곳"+(problems?" · 실패 "+problems+"곳":""));
        if(!signal.aborted) session.current=drive.session;
      } catch(e) {drive.finish();throw e;}
      finally {if(signal.aborted) drive.finish();}
    });
  }
  return <div className="space-y-4">
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button className="text-sm font-semibold text-indigo-700" disabled={busy} onClick={exit}>← 학교 선택으로</button>
        <strong>현재 {i+1} / {count} · 저장 완료 {done}곳 · 실패 {failed.length}곳</strong>
        <button className={btn} aria-expanded={list} onClick={()=>show(!list)}>{list?"목록 닫기":"전체 목록 보기"}</button>
      </div>
      <progress className="block h-2 w-full accent-indigo-700" aria-label="Drive 저장 완료" value={done} max={count}/>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button className={btn} disabled={busy || !i} onClick={()=>move(i-1)}>← 이전 학교</button>
        <div className="text-center">
          <h2 className="text-xl font-bold">{row?.name || "기관 정보 확인 필요"} · {item.status}</h2>
          <p>{row?.area} · {row?.fax}</p>
        </div>
        <button className={btn} disabled={busy || i===count-1} onClick={()=>move(i+1)}>다음 학교 →</button>
      </div>
      <p className="text-right text-sm text-slate-600">{i===count-1?"마지막 학교입니다.":"다음 학교 · "+(rows[i+1]?.name || "기관 정보 확인 필요")}</p>
      {list && <div className="max-h-72 divide-y overflow-auto">
        {b.items.map((r,n)=><button key={r.key} disabled={busy} onClick={()=>move(n)}
          className={"flex w-full justify-between gap-3 p-3 text-left "+(n===i?"bg-indigo-50 font-bold":"")}>
          <span>{n+1}. {rows[n]?.name || "접근 불가"} · {rows[n]?.area}</span><span>{n===i?"현재 · ":""}{r.status}</span>
        </button>)}
      </div>}
    </section>
    <section className={panel}>
      <h3 className="font-bold">선택한 제안서 · {titles.join(" → ")}</h3>
      {!valid && <p role="alert">사용할 수 없는 제안서가 있습니다. 학교 선택 화면에서 다시 시작하세요.</p>}
      <label className="block"><input type="checkbox" checked={b.cover} disabled={busy || !!done || partial}
        onChange={e=>{commit({...b,cover:e.target.checked});preview(null);}}/> 전체 학교에 흑백 표지 추가</label>
      {b.cover && <label className="block">이 학교 수신 담당자
        <input maxLength={60} placeholder={defaultFaxRecipient} value={item.recipient ?? row?.contact ?? ""} disabled={busy || !!item.links.length}
          className="ml-2 max-w-full rounded-lg border p-2" onChange={e=>{
            preview(null);commit({...b,items:b.items.map((r,n)=>n===i?{...r,recipient:e.target.value}:r)});
          }}/>
      </label>}
      <div className="flex flex-wrap items-center gap-3">
        <button className={btn} disabled={busy || !row || !valid} onClick={()=>run(generate)}>PDF 생성 및 미리보기</button>
        {pdf && <a className="font-bold text-indigo-700" target="_blank" rel="noopener noreferrer" href={"/admin/sales/fax?job="+encodeURIComponent(pdf.job.id)}>휴대폰 QR · 공유 · 발송 결과 기록 ↗</a>}
      </div>
      {pdf && <Preview key={pdf.job.id} data={pdf}/>}
      {item.links.map((href,n)=><a key={href} className={btn} target="_blank" rel="noopener noreferrer" href={href}>저장한 PDF {n+1} 열기 ↗</a>)}
    </section>
    <section className={panel}>
      <div className="flex flex-wrap items-center gap-3">
        <strong>Google Drive 저장 위치</strong>
        {b.folder?<a className="underline" href={folderUrl(b.folder)} target="_blank" rel="noopener noreferrer">{b.folder.name} ↗</a>:"내 드라이브 / 팩스 발송"}
        <button className={btn} disabled={busy || partial} onClick={()=>run(async signal=>{
          const chosen=await chooseFolder(progress,signal);
          commit({...b,folder:chosen.folder});session.current=chosen.session;progress("기본 저장 폴더를 변경했습니다.");
        })}>Google 폴더 선택</button>
      </div>
      {b.folder?.linkEditable && <p className="text-amber-900">링크가 있는 누구나 편집할 수 있는 폴더입니다. 공유 범위를 확인하세요.</p>}
      {partial && <p>분할 파일 저장이 끝날 때까지 현재 폴더를 유지합니다.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={busy || !valid || !row} onClick={()=>save("one")}>PDF 저장</button>
        {i<count-1 && <button className={primary} disabled={busy || !valid || !row || item.status==="저장 완료"} onClick={()=>save("next")}>저장 후 다음 학교 →</button>}
        <button className={btn} disabled={busy || !!item.links.length || item.status==="건너뜀"} onClick={()=>move(Math.min(count-1,i+1),true)}>건너뛰기</button>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-4">
        <button className={primary} disabled={busy || !valid || !pending(b).length} onClick={()=>save("batch")}>전체 PDF 일괄 생성 및 저장 · {pending(b).length}곳</button>
        <button className={btn} disabled={busy || !valid || !failed.length} onClick={()=>save("retry")}>실패한 학교만 재시도 · {failed.length}곳</button>
        {busy && <button className={btn} onClick={()=>{controller.current?.abort();progress("진행 중인 파일 처리 후 중지합니다.");}}>작업 중지</button>}
      </div>
      {status && <p role="status" className="font-bold text-indigo-800">{status}</p>}
      {(error || item.error) && <p role="alert" className="text-red-700">{error || item.error}</p>}
      {done===count && <p className="font-bold text-emerald-800">선택한 {count}곳의 PDF 저장이 모두 끝났습니다.</p>}
      <p className="text-sm text-slate-600">저장 중에는 이 창을 열어 두세요. 저장 완료와 건너뛴 학교는 일괄 작업에서 제외됩니다. 이 브라우저에서 이어서 작업할 수 있습니다. 실제 발송은 모바일팩스에서 진행하세요.</p>
    </section>
  </div>;
}

function Preview({data}:{data:Ready}) {
  function attach(link:HTMLAnchorElement|null,file:File) {
    if(!link) return;
    const url=URL.createObjectURL(file);
    link.href=url;
    return ()=>URL.revokeObjectURL(url);
  }
  return <div className="space-y-2">
    {data.pdf.files.map(file=><div key={file.name} className="flex flex-wrap items-center gap-2">
      <span className="break-all">{file.name} · {(file.size/1e6).toFixed(2)}MB</span>
      <a className={btn} ref={link=>attach(link,file)} target="_blank" rel="noopener noreferrer">미리보기</a>
      <a className={btn} ref={link=>attach(link,file)} download={file.name}>기기에 저장</a>
    </div>)}
  </div>;
}
