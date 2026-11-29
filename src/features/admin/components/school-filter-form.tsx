"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { cleanSchoolFilters, schoolFiltersHref, schoolLevels, schoolProvinces, type SchoolFilters } from "@/features/admin/school-filters";
import type { SchoolAssignee } from "./school-table";

export function SchoolFilterForm({ filters, locations, assignees, admin }: {
  filters: SchoolFilters; locations: { province: string; district: string }[];
  assignees: SchoolAssignee[]; admin: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [province, setProvince] = useState(filters.province);
  const [district, setDistrict] = useState(filters.district);
  const districts = [...new Set(locations.filter((item) => !province || item.province === province).map((item) => item.district))]
    .sort((a, b) => a.localeCompare(b, "ko"));
  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const nextFilters = cleanSchoolFilters({
      view: filters.view,
      province: String(values.get("province") ?? ""),
      district: String(values.get("district") ?? ""),
      level: String(values.get("level") ?? ""),
      assignment: String(values.get("assignment") ?? ""),
      q: String(values.get("q") ?? ""),
    });
    startTransition(() => router.push(schoolFiltersHref(nextFilters), { scroll: false }));
  }

  return <form method="get" action="/admin/schools#school-list" onSubmit={applyFilters} aria-busy={pending} className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(5,minmax(0,1fr))_minmax(96px,auto)]">
    <input type="hidden" name="view" value={filters.view} />
    <label className="text-sm font-medium text-slate-700">광역지역<select name="province" value={province} onChange={(event) => { setProvince(event.target.value); setDistrict(""); }} className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3"><option value="">전체</option>{schoolProvinces.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
    <label className="text-sm font-medium text-slate-700">지역<select name="district" value={district} onChange={(event) => setDistrict(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3"><option value="">전체</option>{districts.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
    <label className="text-sm font-medium text-slate-700">학교급<select name="level" defaultValue={filters.level} className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3"><option value="">전체</option>{schoolLevels.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
    {admin && <label className="text-sm font-medium text-slate-700">담당자<select name="assignment" defaultValue={filters.assignment} className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3"><option value="">전체</option><option value="unassigned">미배정</option>{assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>}
    <label className="text-sm font-medium text-slate-700">학교명 검색<input name="q" defaultValue={filters.q} placeholder="학교명 입력" className="mt-1 w-full rounded-xl border border-slate-300 bg-white p-3" /></label>
    <button type="submit" disabled={pending} className="self-end rounded-xl bg-indigo-600 px-5 py-3 font-bold text-white disabled:opacity-60">{pending ? "검색 중…" : "적용"}</button>
  </form>;
}
