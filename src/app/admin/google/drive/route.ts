import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireSalesStaff } from "@/server/admin-auth";
import { calendarConfig } from "@/server/google-calendar";
import { driveScope } from "@/server/fax-drive";

export async function GET(req:NextRequest) {
  const {user} = await requireSalesStaff();
  const config = calendarConfig();
  if(req.nextUrl.origin !== config.origin) return new Response("운영 주소에서 다시 시도하세요.",{status:400});
  const state = "fax-"+randomUUID();
  const params = new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,
    scope:driveScope,response_type:"code",prompt:"select_account",state});
  const response = NextResponse.redirect("https://accounts.google.com/o/oauth2/v2/auth?"+params);
  response.cookies.set("fax_oauth",user.id+"."+state,{httpOnly:true,secure:config.origin.startsWith("https:"),sameSite:"lax",path:"/admin/google",maxAge:300});
  return response;
}
