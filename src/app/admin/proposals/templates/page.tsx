import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/server/admin-auth";
import { officialMail } from "@/server/naver-smtp";
import { cardLimit, validTemplate } from "@/features/admin/mail-template";
import { Editor } from "./editor";

const path = "/admin/proposals/templates";
async function save(form: FormData) {
  "use server";
  const { supabase } = await requireAdmin();
  const field = (key: string) => String(form.get(key) ?? "").trim().replace(/\r\n/g, "\n");
  const card = field("card") || null;
  const card2 = field("card2") || null;
  for (const image of [card, card2]) {
    if (!image) continue;
    if (image.length > cardLimit || !image.startsWith("/9j/")) redirect(path + "?result=invalid");
    const bytes = Buffer.from(image, "base64");
    if (bytes.toString("base64") !== image || bytes.at(-2) !== 255 || bytes.at(-1) !== 217)
      redirect(path + "?result=invalid");
  }
  const prefer_second = !!card2 && (!card || field("cardSlot") === "card2");
  const fields = { card, card2, prefer_second, name: field("name"), subject: field("subject"), body: field("body"), enabled: form.has("enabled") };
  if (!validTemplate(fields)) redirect(path + "?result=invalid");
  const revision = field("revision");
  const table = supabase.schema("scheduler").from("proposal_templates");
  const query = revision ? table.update(fields).eq("revision",revision) : table.insert(fields);
  const { error } = await query.select("revision").single();
  if (error) redirect(path + "?result=error");
  revalidatePath(path);
  redirect(path + "?result=saved");
}

export default async function Templates({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  const { supabase } = await requireAdmin();
  const { data, error } = await supabase.schema("scheduler").from("proposal_templates")
    .select("name,subject,body,enabled,revision,card,card2,prefer_second").order("updated_at",{ ascending: false });
  const { result } = await searchParams;
  return <div className="space-y-5">
    <Link href="/admin/proposals" className="text-sm font-semibold text-indigo-700">← 제안서 보관함</Link>
    <header><h1 className="text-3xl font-bold">메일 양식 관리</h1>
      <p className="mt-2 text-sm text-slate-600">사용 중인 양식만 강사가 선택할 수 있습니다. 발신과 회신은 {officialMail}로 고정됩니다.</p>
    </header>
    {result === "saved" && <p role="status" className="text-emerald-800">양식을 저장했습니다.</p>}
    {(error || result === "error" || result === "invalid") && <p role="alert" className="text-red-700">
      {error ? "양식을 불러오지 못했습니다." : result === "invalid" ? "입력 내용과 자동 입력 항목을 확인하세요." : "다른 관리자의 수정 여부를 확인한 후 다시 저장하세요."}
    </p>}
    {!error && <Editor key={data?.map(item => item.revision).join()} templates={data ?? []} save={save} address={officialMail} />}
  </div>;
}
