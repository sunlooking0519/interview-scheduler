import Image from "next/image";

export function MailCard({ card }: { card?: string | null }) {
  if (!card) return null;
  return <Image src={"data:image/jpeg;base64," + card} alt="발신자 명함" unoptimized
    width={480} height={270} className="mt-4 h-auto w-full max-w-[480px]"/>;
}
