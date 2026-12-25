export type Folder={id:string;name:string};
export const folderUrl=(folder:Folder)=>"https://drive.google.com/drive/folders/"+encodeURIComponent(folder.id);

export async function saveDrive(files:File[],folder:string,previous:Folder|null,start:number,
  onFolder:(target:Folder)=>void,saved:(url:string)=>void,progress:(message:string)=>void,signal:AbortSignal) {
  const id=crypto.randomUUID();
  const endpoint="/admin/google/drive";
  const popup=window.open(endpoint+"?id="+id,"_blank","popup,width=540,height=720");
  if(!popup) throw new Error("팝업을 허용하고 다시 시도하세요.");
  async function request(action:string,body:BodyInit,headers:Record<string,string>={}) {
    const response=await fetch(endpoint+"?action="+action,{method:"POST",headers:{"x-fax-id":id,...headers},
      body,signal:AbortSignal.timeout(55000)});
    if(response.redirected) throw new Error("스케줄러에 다시 로그인하세요.");
    const data=await response.json();
    if(!response.ok) throw new Error(data.error || "Drive 요청에 실패했습니다.");
    if(data.pending && action!=="folder") throw new Error("Drive 연결이 만료되었습니다. 다시 시도하세요.");
    return data;
  }
  progress("새 창에서 Google 계정을 선택하세요. 연결 후 폴더를 확인합니다.");
  const deadline=Date.now()+300000;
  try {
    let target;
    do {
      await new Promise(resolve=>setTimeout(resolve,1500));
      if(signal.aborted) throw new Error("계정 연결 대기를 취소했습니다.");
      if(Date.now()>deadline) throw new Error("계정 연결 시간이 만료되었습니다. 다시 시도하세요.");
      target=await request("folder",JSON.stringify({folder:previous?folderUrl(previous):folder}));
    } while(target.pending);
    if(signal.aborted) throw new Error("계정 연결 대기를 취소했습니다.");
    if(!target.id || (previous && previous.id!==target.id)) throw new Error("이전에 저장한 폴더를 확인하세요.");
    onFolder(target);
    for(let i=start;i<files.length;i++) {
      const file=files[i];
      progress(target.name+" 폴더에 저장 중 ("+(i+1)+"/"+files.length+")");
      const {session}=await request("start",JSON.stringify({name:file.name,size:file.size,folder:target.id}));
      const chunk=3*1024*1024;
      for(let offset=0;offset<file.size;offset+=chunk) {
        const part=file.slice(offset,offset+chunk);
        const result=await request("chunk",part,{"x-fax-session":session,"x-fax-offset":String(offset)});
        if(offset+part.size===file.size) {
          if(!result.file) throw new Error("Drive 저장 결과를 확인하지 못했습니다.");
          saved("https://drive.google.com/file/d/"+encodeURIComponent(result.file)+"/view");
        } else if(result.next!==offset+part.size) throw new Error("Drive 전송이 중단되었습니다.");
      }
    }
    progress(target.name+" 폴더에 PDF "+files.length+"개를 저장했습니다.");
  } finally {
    void request("finish","").catch(()=>{});
  }
}
