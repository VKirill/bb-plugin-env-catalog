import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { detectLocale, t } from "@/i18n";
import type { EnvSummary } from "@/server";
import type { Mode, Operation } from "../models/policy.js";

export const services: Record<Operation, string> = {
  "tavily.search": "Tavily",
  "github.profile": "GitHub",
  "openai.models": "OpenAI",
  "totp.code": "Env Catalog",
};
export const sections = { catalog: "GridView", journal: "Clock", security: "SecurityCheck", transfer: "ArrowUpDown" };
export type Section = keyof typeof sections;

export function Heading({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return <div className="ec-heading">
    <div><h1>{title}</h1>{hint && <p>{hint}</p>}</div>
    {children && <div className="ec-actions">{children}</div>}
  </div>;
}

export function ModeBadge({ mode }: { mode: Mode }) {
  return <span className={"ec-badge ec-" + mode}>
    <Icon name={mode === "ordinary" ? "Eye" : "SecurityCheck"} />{t(mode)}
  </span>;
}

export function KindIcon({ item }: { item: EnvSummary }) {
  const name = item.kind === "totp" ? "Smartphone" : item.kind === "ssh" ? "Terminal" : item.kind === "ftp" ? "Folder" : item.kind === "login" ? "Mail"
    : /github/i.test(item.service ?? "") ? "Github" : /tavily/i.test(item.service ?? "") ? "Search"
    : /openai/i.test(item.service ?? "") ? "Zap" : "Cloud";
  return <span className="ec-kind"><Icon name={name} /></span>;
}

export function eventTime(at: string, full = false) {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(detectLocale(), {
    dateStyle: today ? undefined : "medium", timeStyle: today || full ? "short" : undefined,
  }).format(date);
}

export function Filter({ label, value, options, onChange }: {
  label: string; value: string; options: [string, string][]; onChange: (value: string) => void;
}) {
  return <select value={value} aria-label={label} onChange={e => onChange(e.target.value)}>
    <option value="">{label}</option>
    {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select>;
}
