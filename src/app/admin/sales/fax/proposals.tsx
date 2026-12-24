"use client";

export type Proposal = { id: string; title: string };

export function selectedProposals(value: string, files: Proposal[]) {
  const available = new Set(files.map(file => file.id));
  return [...new Set(value.split(","))].filter(id => available.has(id)).slice(0,4);
}

export function ProposalPicker({ files, ids, select }: {
  files: Proposal[]; ids: string[]; select: (ids: string[]) => void;
}) {
  return <fieldset className="space-y-3">
    <legend className="font-bold">제안서 선택 · {ids.length}/4개</legend>
    <p className="text-sm text-slate-600">선택한 순서대로 하나의 PDF로 합칩니다. 원본 합계는 최대 32MB입니다.</p>
    {!files.length && <p>보관함에서 발송용 제안서를 먼저 지정하세요.</p>}
    {files.map(file => {
      const position = ids.indexOf(file.id);
      return <div key={file.id} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 break-all">
          <input className="size-4 shrink-0 accent-indigo-700" type="checkbox" checked={position >= 0}
            disabled={ids.length >= 4 && position < 0}
            onChange={e => select(e.target.checked ? [...ids,file.id] : ids.filter(id => id !== file.id))}/>
          {position >= 0 && <strong className="text-indigo-700">{position+1}.</strong>}
          {file.title}
        </label>
        <a className="text-sm font-semibold text-indigo-700 underline" target="_blank" rel="noopener noreferrer"
          href={"/admin/proposals/file?batch&id="+encodeURIComponent(file.id)}>미리보기 ↗</a>
      </div>;
    })}
  </fieldset>;
}
