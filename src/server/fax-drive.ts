import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { requireSalesStaff } from "./admin-auth";
import { calendarConfig, googleToken } from "./google-calendar";

export const driveScope = "https://www.googleapis.com/auth/drive.file";

export async function driveCallback(req:NextRequest,state:string) {
  const {user} = await requireSalesStaff();
  const config = calendarConfig();
  const code = req.nextUrl.searchParams.get("code");
  if (!code || req.cookies.get("fax_oauth")?.value !== user.id+"."+state)
    return new Response("Drive 연결이 취소되었습니다. 창을 닫고 다시 시도하세요.",{status:400});
  let token = "";
  try {
    const result = await googleToken({code,grant_type:"authorization_code",redirect_uri:config.redirectUri});
    if(result.scope?.split(" ").includes(driveScope)) token=result.access_token;
  } catch { /* Report a failed connection without exposing OAuth errors. */ }
  const payload = JSON.stringify({type:"fax-drive",token}).replaceAll("<","\\u003c");
  const response = new NextResponse(`<!doctype html><meta charset="utf-8"><p>기존 팩스 창에서 저장 결과를 확인하세요.</p>
    <script>window.opener?.postMessage(${payload},${JSON.stringify(config.origin)}); window.close()</script>`,
    {headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"}});
  response.cookies.set("fax_oauth","",{path:"/admin/google",maxAge:0});
  return response;
}
