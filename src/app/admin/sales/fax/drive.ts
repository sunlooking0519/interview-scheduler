function authorize():Promise<string> {
  return new Promise((resolve,reject)=>{
    const popup=window.open("/admin/google/drive","_blank","popup,width=540,height=720");
    if(!popup) return reject(new Error("팝업을 허용하고 다시 시도하세요."));
    const deadline=Date.now()+300000;
    const timer=window.setInterval(()=>{
      if(popup.closed || Date.now()>deadline) finish("");
    },1000);
    function receive(event:MessageEvent) {
      if(event.source===popup && event.origin===location.origin && event.data?.type==="fax-drive")
        finish(event.data.token);
    }
    function finish(token:string) {
      clearInterval(timer);
      window.removeEventListener("message",receive);
      if(token) resolve(token);
      else reject(new Error("Google Drive 연결을 완료하지 못했습니다. 계정과 저장 권한을 확인하세요."));
    }
    window.addEventListener("message",receive);
  });
}

export async function saveDrive(files:File[],saved:(index:number,url:string)=>void,start:number) {
  const token=await authorize();
  for(let i=start;i<files.length;i++) {
    const file=files[i];
    const init=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size",{
      method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",
        "X-Upload-Content-Type":file.type,"X-Upload-Content-Length":String(file.size)},
      body:JSON.stringify({name:file.name,mimeType:file.type}),signal:AbortSignal.timeout(30000)
    });
    const session=init.headers.get("Location");
    if(init.ok && (!session || new URL(session).origin!=="https://www.googleapis.com"))
      throw new Error("Google Drive 업로드 주소를 확인하지 못했습니다.");
    const res=init.ok && session ? await fetch(session,{
      method:"PUT",body:file,signal:AbortSignal.timeout(120000)
    }) : init;
    if(!res.ok) {
      const error=await res.json().catch(()=>null);
      if(error?.error?.details?.some((d:{reason:string})=>d.reason==="SERVICE_DISABLED"))
        throw new Error("Google Cloud에서 Google Drive API를 사용 설정해야 합니다.");
      throw new Error("Drive 저장에 실패했습니다. 계정 권한과 남은 용량을 확인하세요.");
    }
    const result=await res.json();
    if(!result.id || Number(result.size)!==file.size) throw new Error("드라이브에서 저장 결과를 확인하세요.");
    saved(i,"https://drive.google.com/file/d/"+encodeURIComponent(result.id)+"/view");
  }
}
