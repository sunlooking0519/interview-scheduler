import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireSalesStaff } from "@/server/admin-auth";
import { calendarConfig, decryptToken, encryptToken } from "@/server/google-calendar";
import { cookieOptions, driveScope, requestId } from "@/server/fax-drive";
import { checkDrive, DriveError, resolveFolder } from "@/server/drive-folder";

export async function GET(req:NextRequest) {
  const {user} = await requireSalesStaff();
  const config = calendarConfig();
  const id=req.nextUrl.searchParams.get("id") ?? "";
  if(!requestId.test(id) || req.nextUrl.origin !== config.origin) return new Response("운영 주소에서 다시 시도하세요.",{status:400});
  const state = "fax-"+id+(req.nextUrl.searchParams.get("picker")==="1"?"-pick-":"-")+randomUUID();
  const params = new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,
    scope:driveScope,response_type:"code",prompt:"select_account",state});
  const response = NextResponse.redirect("https://accounts.google.com/o/oauth2/v2/auth?"+params);
  response.cookies.set("fax_oauth_"+id,user.id+"."+state,{...cookieOptions,maxAge:300});
  return response;
}

export async function POST(req:NextRequest) {
  const {user}=await requireSalesStaff();
  const id=req.headers.get("x-fax-id") ?? "";
  if(!requestId.test(id) || req.headers.get("origin")!==calendarConfig().origin)
    return Response.json({error:"저장 요청을 확인할 수 없습니다."},{status:403});
  const key="fax_drive_"+id;
  const cookie=req.cookies.get(key)?.value;
  if(!cookie) return Response.json({pending:true},{status:202});
  try {
    const auth=JSON.parse(decryptToken(cookie));
    if(auth.user!==user.id || auth.id!==id || !(auth.until>Date.now())) throw new DriveError("계정 연결이 만료되었습니다.");
    if(!auth.token) throw new DriveError(auth.error);
    const headers={Authorization:"Bearer "+auth.token};
    const action=req.nextUrl.searchParams.get("action");
    if(action==="picker" && auth.picker) {
      const appId=calendarConfig().clientId.match(/^(\d+)-/)?.[1];
      if(!appId) throw new DriveError("Google Picker 프로젝트 번호를 확인하세요.");
      return Response.json({appId,token:auth.token,developerKey:process.env.GOOGLE_PICKER_BROWSER_KEY},
        {headers:{"Cache-Control":"private, no-store"}});
    }
    if(action==="finish") {
      const res=NextResponse.json({done:true});
      res.cookies.set(key,"",{...cookieOptions,maxAge:0});
      return res;
    }
    if(action==="chunk") {
      const session=JSON.parse(decryptToken(req.headers.get("x-fax-session") ?? ""));
      const offset=Number(req.headers.get("x-fax-offset"));
      const bytes=await req.arrayBuffer();
      const end=offset+bytes.byteLength;
      if(session.id!==id || !Number.isSafeInteger(offset) || offset<0 || end>session.size || !bytes.byteLength || bytes.byteLength>3145728)
        throw new DriveError("파일 조각을 확인할 수 없습니다.");
      const result=await fetch(session.url,{method:"PUT",redirect:"manual",headers:{...headers,
        "Content-Type":"application/pdf","Content-Range":"bytes "+offset+"-"+(end-1)+"/"+session.size},
        body:bytes,signal:AbortSignal.timeout(45000)});
      if(result.status===308 && end<session.size && result.headers.get("range")==="bytes=0-"+(end-1))
        return Response.json({next:end});
      await checkDrive(result);
      const file=await result.json();
      if(!file.id || Number(file.size)!==session.size || !file.parents?.includes(session.folder))
        throw new DriveError("저장된 파일 크기와 위치를 확인하지 못했습니다. 폴더를 확인하세요.");
      return Response.json({file:file.id});
    }
    const data=await req.json();
    if(action==="choose" && auth.picker) {
      if(typeof data.id!=="string" || !/^[\w-]+$/.test(data.id)) throw new DriveError("폴더를 다시 선택하세요.");
      const folder=await resolveFolder(auth.token,"https://drive.google.com/drive/folders/"+data.id);
      if(folder.id!==data.id) throw new DriveError("선택한 폴더가 일치하지 않습니다.");
      const {createServiceClient}=await import("../../../../../lib/supabase/service");
      const {error}=await createServiceClient().schema("scheduler").from("fax_drive_preferences")
        .upsert({owner_id:user.id,folder_id:folder.id,folder_name:folder.name,link_editable:folder.linkEditable},{onConflict:"owner_id"});
      if(error) throw new DriveError("기본 폴더를 저장하지 못했습니다. 다시 선택하세요.");
      return Response.json(folder);
    }
    if(action==="folder") return Response.json(await resolveFolder(auth.token,data.folder));
    if(action!=="start" || !/^[\w-]+$/.test(data.folder) || !Number.isSafeInteger(data.size) || data.size<1 ||
       data.size>7500000 || typeof data.name!=="string" || !data.name.endsWith(".pdf"))
      throw new DriveError("발송용 PDF 정보를 확인하세요.");
    const init=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,size,parents",{
      method:"POST",headers:{...headers,"Content-Type":"application/json","X-Upload-Content-Type":"application/pdf",
        "X-Upload-Content-Length":String(data.size)},body:JSON.stringify({name:data.name,mimeType:"application/pdf",parents:[data.folder]}),
      signal:AbortSignal.timeout(20000)});
    await checkDrive(init);
    const url=init.headers.get("location");
    if(!url || new URL(url).origin!=="https://www.googleapis.com") throw new DriveError("Drive 업로드 주소를 확인하지 못했습니다.");
    return Response.json({session:encryptToken(JSON.stringify({url,id,size:data.size,folder:data.folder}))});
  } catch(error) {
    return Response.json({error:error instanceof DriveError?error.message:"Drive 처리 중 오류가 발생했습니다. 연결 상태를 확인하세요."},{status:400});
  }
}
