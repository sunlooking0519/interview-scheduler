const base="https://www.googleapis.com/drive/v3/files";
const folderMime="application/vnd.google-apps.folder";
const fields="id,name,mimeType,trashed,permissions(type,role),capabilities(canAddChildren)";
export class DriveError extends Error {}

export async function checkDrive(response:Response) {
  if(response.ok) return;
  const body=await response.json().catch(()=>null);
  const reason=body?.error?.errors?.[0]?.reason;
  const disabled=body?.error?.details?.find((d:{reason:string})=>d.reason==="SERVICE_DISABLED");
  if(reason==="accessNotConfigured" || disabled) {
    const project=String(disabled?.metadata?.consumer ?? "").match(/^projects\/(\d+)$/)?.[1] ||
      process.env.GOOGLE_CLIENT_ID?.match(/^(\d+)-/)?.[1];
    throw new DriveError("Google Cloud에서 Google Drive API를 사용 설정한 후 다시 저장하세요."+(project?" 프로젝트 번호 "+project:""));
  }
  if(reason==="storageQuotaExceeded") throw new DriveError("Google Drive 저장 공간이 부족합니다.");
  if(response.status===401) throw new DriveError("계정 연결이 만료되었습니다. 다시 저장해 주세요.");
  if(response.status===404) throw new DriveError("이 계정 또는 앱에서 폴더에 접근할 수 없습니다. Google 폴더 선택을 눌러 저장할 폴더를 직접 선택하세요.");
  throw new DriveError("Drive 요청에 실패했습니다 ("+response.status+"). 폴더 쓰기 권한을 확인하세요.");
}

export async function resolveFolder(token:string,input:string) {
  const name=input.trim();
  const link=name.match(/^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)(?:[/?#].*)?$/);
  const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
  async function api(url:string,body?:object) {
    const res=await fetch(url,{headers,method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
      cache:"no-store",signal:AbortSignal.timeout(20000)});
    await checkDrive(res);
    return res.json();
  }
  let folder;
  if(link) {
    folder=await api(base+"/"+link[1]+"?supportsAllDrives=true&fields="+fields);
  } else {
    if(!name || name.length>100 || /[\\/\u0000-\u001f]/.test(name) || /^https?:/i.test(name))
      throw new DriveError("폴더 이름 한 개 또는 Google Drive 폴더 링크를 입력하세요.");
    const escaped=name.replaceAll("'","\\'");
    const q="trashed=false and mimeType='"+folderMime+"' and name='"+escaped+"' and 'root' in parents";
    const list=await api(base+"?"+new URLSearchParams({q,fields:"nextPageToken,files("+fields+")",pageSize:"2"}));
    if(list.nextPageToken || list.files.length>1) throw new DriveError("같은 이름의 폴더가 여러 개입니다. 저장할 폴더 링크를 입력하세요.");
    folder=list.files[0] ?? await api(base+"?fields="+fields,{name,mimeType:folderMime,parents:["root"]});
  }
  if(!folder.id || folder.trashed || folder.mimeType!==folderMime || !folder.capabilities?.canAddChildren)
    throw new DriveError("파일을 추가할 수 있는 폴더를 선택하세요.");
  return {id:folder.id as string,name:folder.name as string,linkEditable:folder.permissions?.some((p:{type:string;role:string})=>p.type==="anyone" && p.role==="writer") ?? false};
}
