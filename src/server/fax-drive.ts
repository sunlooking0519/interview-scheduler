import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { requireSalesStaff } from "./admin-auth";
import { calendarConfig, encryptToken, googleToken } from "./google-calendar";

export const driveScope = "https://www.googleapis.com/auth/drive.file";
export const requestId = /^[a-f0-9-]{36}$/;
export const cookieOptions = {httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"lax" as const,path:"/admin/google"};

export async function driveCallback(req:NextRequest,state:string) {
  const {user} = await requireSalesStaff();
  const id=state.slice(4,40);
  const key="fax_oauth_"+id;
  if (!requestId.test(id) || req.cookies.get(key)?.value !== user.id+"."+state)
    return new Response("Drive 연결이 만료되었습니다. 창을 닫고 다시 시도하세요.",{status:400});
  const code = req.nextUrl.searchParams.get("code");
  let token = "";
  let error = "계정 선택이 취소되었습니다. Drive 저장 권한을 허용해 주세요.";
  if (code) {
    try {
      const result=await googleToken({code,grant_type:"authorization_code",redirect_uri:calendarConfig().redirectUri});
      if(result.scope?.split(" ").includes(driveScope)) token=result.access_token;
      else error="Google Drive 파일 저장 권한이 필요합니다.";
    } catch { error="Google 인증 코드를 교환하지 못했습니다. 다시 연결해 주세요."; }
  }
  const response=new NextResponse(`<!doctype html><meta charset="utf-8"><p>${token?"계정 연결 완료. 팩스 창에서 저장 결과를 확인하세요.":error}</p><script>window.close()</script>`,
    {headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"}});
  response.cookies.set(key,"",{...cookieOptions,maxAge:0});
  response.cookies.set("fax_drive_"+id,encryptToken(JSON.stringify({user:user.id,id,token,error,picker:state.startsWith("fax-"+id+"-pick-"),until:Date.now()+600000})),{...cookieOptions,maxAge:600});
  return response;
}
