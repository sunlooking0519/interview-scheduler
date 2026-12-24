export const cardLimit = 400_000;
export type CardSlot = "card" | "card2";
export type MailTemplate = { card?: string | null; card2?: string | null; prefer_second?: boolean; name: string; subject: string; body: string; revision: string };
export function defaultCard(template: MailTemplate): CardSlot {
  return template.card2 && (template.prefer_second || !template.card) ? "card2" : "card";
}

export type MailContext = { organization: string; contact: string | null; title: string; address: string };
export const senderName = "김경희";
export const variables = ["기관명", "담당자명", "제안서명", "회사명", "총국명", "회신메일"] as const;

export function validTemplate({name, subject, body}: Pick<MailTemplate, "name" | "subject" | "body">) {
  if (!name.trim() || name.length > 80 || !subject.trim() || subject.length > 180 ||
      /[\r\n]/.test(subject) || !body.trim() || body.length > 8000) return false;
  return [body, subject].every(text =>
    !/[{}]/.test(variables.reduce((s, key) => s.replaceAll("{" + key + "}", ""), text)));
}

export function personalize(template: MailTemplate, context: MailContext) {
  const values = new Map([
    ["기관명", context.organization], ["담당자명", context.contact?.trim() || "담당자"],
    ["제안서명", context.title], ["회사명", "와이즈교육"], ["총국명", "김경희총국"], ["회신메일", context.address],
  ]);
  const fill = (text: string) => text.replace(/\{([^{}]+)\}/g, (_, key) =>
    (values.get(key) ?? "").replace(/\s+/g, " ").trim());
  return { subject: fill(template.subject), body: fill(template.body) };
}
