export type Folder={id:string;name:string;linkEditable?:boolean};
export const folderUrl=(folder:Folder)=>"https://drive.google.com/drive/folders/"+encodeURIComponent(folder.id);

export type Connection={id:string;expires:number};
type Progress=(message:string)=>void;
function connection(picking:boolean,existing?:Connection) {
  const reuse=existing && existing.expires>Date.now();
  const id=reuse?existing.id:crypto.randomUUID();
  const endpoint="/admin/google/drive";
  if(!reuse) {
    const popup=window.open(endpoint+"?id="+id+(picking?"&picker=1":""),"_blank","popup,width=540,height=720");
    if(!popup) throw new Error("팝업을 허용하고 다시 시도하세요.");
  }
  async function request(action:string,body:BodyInit,headers:Record<string,string>={}) {
    const response=await fetch(endpoint+"?action="+action,{method:"POST",headers:{"x-fax-id":id,...headers},
      body,signal:AbortSignal.timeout(55000)});
    if(response.redirected) throw new Error("스케줄러에 다시 로그인하세요.");
    const data=await response.json();
    if(!response.ok) throw new Error(data.error || "Drive 요청에 실패했습니다.");
    if(data.pending && action!=="folder" && action!=="picker") throw new Error("Drive 연결이 만료되었습니다. 다시 시도하세요.");
    return data;
  }
  async function wait(action:string,body:string,progress:Progress,signal:AbortSignal) {
    progress(reuse?"저장 폴더 확인 중…":"새 창에서 Google 계정을 선택하세요.");
    const deadline=Date.now()+300000;
    while(Date.now()<deadline) {
      if(!reuse) await new Promise(resolve=>setTimeout(resolve,1500));
      if(signal.aborted) throw new Error("계정 연결 대기를 취소했습니다.");
      const data=await request(action,body);
      if(signal.aborted) throw new Error("계정 연결 대기를 취소했습니다.");
      if(!data.pending) return data;
      if(reuse) throw new Error("연결이 만료되었습니다. 다시 저장해 주세요.");
    }
    throw new Error("계정 연결 시간이 만료되었습니다. 다시 시도하세요.");
  }
  return {id,request,wait,finish:()=>void request("finish","").catch(()=>{})};
}

export async function chooseFolder(progress:Progress,signal:AbortSignal) {
  const login=connection(true);
  try {
    const setup=await login.wait("picker","",progress,signal);
    progress("Google Drive에서 기본 저장 폴더를 선택하세요.");
    const {pickFolder}=await import("./picker");
    const id=await pickFolder(setup,signal);
    progress("쓰기 권한을 확인하고 기본 폴더를 저장하는 중입니다.");
    const folder:Folder=await login.request("choose",JSON.stringify({id}));
    return {folder,session:{id:login.id,expires:Date.now()+120000}};
  } catch(error) {
    login.finish();
    throw error;
  }
}

export async function openDrive(folder:string,previous:Folder|null,progress:Progress,signal:AbortSignal,existing?:Connection) {
  const login=connection(false,existing);
  const {request,wait,finish}=login;
  try {
    const target:Folder=await wait("folder",JSON.stringify({folder:previous?folderUrl(previous):folder}),progress,signal);
    if(!target.id || (previous && previous.id!==target.id)) throw new Error("이전에 저장한 폴더를 확인하세요.");
    async function upload(files:File[],start:number,saved:(url:string)=>void) {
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
    }
    return {target,upload,finish,session:{id:login.id,expires:existing && existing.id===login.id ? existing.expires : Date.now()+480000}};
  } catch(error) {
    finish();
    throw error;
  }
}

export async function saveDrive(files:File[],folder:string,previous:Folder|null,start:number,
  onFolder:(target:Folder)=>void,saved:(url:string)=>void,progress:Progress,signal:AbortSignal,existing?:Connection) {
  const drive=await openDrive(folder,previous,progress,signal,existing);
  try {
    onFolder(drive.target);
    await drive.upload(files,start,saved);
    progress(drive.target.name+" 폴더에 PDF "+files.length+"개를 저장했습니다.");
  } finally { drive.finish(); }
}
