import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { t } from "@/i18n";
import type { EnvSummary } from "@/server";
import type { JournalEntry } from "@/lib/journal";
import { modes } from "../models/policy.js";
import { TotpCard, type TotpCodeSnapshot } from "../../totp/ui/totp-card";
import { eventTime, Filter, Heading, KindIcon, ModeBadge, services } from "./shared";

export type Filters = { query: string; kind: string; mode: string };
export const emptyFilters: Filters = { query: "", kind: "", mode: "" };

type CatalogProps = {
  items: EnvSummary[];
  events: JournalEntry[];
  filters: Filters;
  filter: (next: Filters) => void;
  selected: string;
  select: (name: string) => void;
  add: () => void;
  edit: (name: string) => void;
  remove: (name: string) => void;
  journal: (name: string) => void;
  reveal: (name: string) => Promise<string>;
  totpCode: (name: string) => Promise<TotpCodeSnapshot>;
  report: (error: unknown) => void;
};

function Details({ item, event, back, edit, remove, journal, reveal, totpCode, report }: Pick<CatalogProps,
  "edit" | "remove" | "journal" | "reveal" | "totpCode" | "report"> & {
  item: EnvSummary; event?: JournalEntry; back: () => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const { name, policy: { mode, operation } } = item;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (value === null) return;
    const timer = setTimeout(() => setValue(null), 30000);
    return () => clearTimeout(timer);
  }, [value]);

  async function toggle() {
    if (value !== null) return setValue(null);
    setBusy(true);
    try { setValue(await reveal(name)); } catch (error) { report(error); } finally { setBusy(false); }
  }
  async function copy(part: "name" | "value") {
    try {
      await navigator.clipboard.writeText(part === "name" ? name : value ?? await reveal(name));
      setCopied(part);
    } catch { report(t("copyFailed")); }
  }
  return <aside className="ec-card ec-detail" aria-label={name}>
    <button className="ec-back ec-btn" onClick={back}><Icon name="ChevronLeft" />{t("back")}</button>
    <div className="ec-line">
      <h2 className="ec-mono">{name}</h2>
      <button title={t("copyName")} aria-label={t("copyName")} onClick={() => copy("name")}><Icon name={copied === "name" ? "Check" : "Copy"} /></button>
      <button className="ec-end" title={t("delete")} aria-label={t("delete")} onClick={() => remove(name)}><Icon name="Trash2" /></button>
    </div>
    <p>{item.description || item.service}</p>
    <ModeBadge mode={mode} />
    <hr />
    <strong>{t("agentCan")}</strong>
    <div className={"ec-permission ec-" + mode}>
      <Icon name={mode === "ordinary" && item.kind !== "totp" ? "Eye" : "SecurityCheck"} />
      <div>{operation ? <>
        <strong>{t(operation)}</strong><code>{operation}</code>
        <small>{operation === "totp.code" ? t("totpProtectedDetail") : t("receivedBy", { service: services[operation] })}</small>
      </> : t(mode === "ordinary" ? (item.kind === "totp" ? "totpOrdinaryHint" : "ordinaryHint") : "ownerOnly")}</div>
    </div>
    {item.kind === "totp" && <TotpCard name={name} fetchCode={totpCode} report={report} />}
    <p>{t("colValue")}</p>
    <div className="ec-line">
      <code className="ec-secret">{value ?? "•••• •••• •••• ••••"}</code>
      <button disabled={busy} className="ec-end" title={t(value === null ? "reveal" : "hide")}
        aria-label={t(value === null ? "reveal" : "hide")} onClick={toggle}>
        <Icon name={value === null ? "Eye" : "EyeOff"} />
      </button>
      <button title={t("copy")} aria-label={t("copy")} onClick={() => copy("value")}><Icon name={copied === "value" ? "Check" : "Copy"} /></button>
    </div>
    <hr />
    <p>{t("lastEvent")}</p>
    <strong>{event ? [eventTime(event.at, true), event.projectName || event.threadTitle].filter(Boolean).join(" · ") : t("noEvents")}</strong>
    <div className="ec-actions">
      <button className="ec-btn" onClick={() => edit(name)}><Icon name="SlidersHorizontal" />{t("configure")}</button>
      <button className="ec-btn" onClick={() => journal(name)}><Icon name="Clock" />{t("journal")}</button>
    </div>
  </aside>;
}

export function Catalog(props: CatalogProps) {
  const { items, events, filters, filter, selected, select, add } = props;
  const [detail, setDetail] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const direct = items.filter(item => item.policy.mode === "ordinary").length;
  const last = new Map<string, JournalEntry>();
  for (const event of events) if (!last.has(event.name)) last.set(event.name, event);
  const list = items.filter(item =>
    (!filters.mode || item.policy.mode === filters.mode) && (!filters.kind || item.kind === filters.kind)
    && [item.name, item.service, item.description, item.kind, ...(item.tags ?? [])]
      .some(field => field?.toLowerCase().includes(filters.query.trim().toLowerCase())));
  const current = list.find(item => item.name === selected) ?? list[0];
  const listRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!detail || !listRef.current || listRef.current.offsetWidth) return;
    listRef.current.closest(".ec-scroll")?.scrollTo(0, 0);
  }, [detail]);

  useEffect(() => {
    function focusSearch(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k" || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setDetail(false);
      requestAnimationFrame(() => search.current?.focus());
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  return <div className={detail && current ? "ec-catalog ec-open" : "ec-catalog"}>
    <Heading title={t("catalogHeading")} hint={t("catalogCount", { total: items.length, safe: items.length - direct, open: direct })}>
      <button className="ec-btn ec-primary" onClick={add}><Icon name="Plus" />{t("add")}</button>
    </Heading>
    <div className="ec-columns">
      <section ref={listRef} className="ec-card ec-list">
        <div className={"ec-toolbar" + (showFilters ? " ec-expanded" : "")}>
          <div className="ec-search">
            <Icon name="Search" />
            <input ref={search} type="search" aria-label={t("find")} placeholder={t("find")} value={filters.query}
              onChange={e => filter({ ...filters, query: e.target.value })} />
            <kbd>⌘ K</kbd>
            <button className={filters.kind || filters.mode ? "ec-filtered" : ""} aria-expanded={showFilters} aria-label={t("filters")} onClick={() => setShowFilters(!showFilters)}>
              <Icon name="SlidersHorizontal" />
            </button>
          </div>
          <Filter label={t("allTypes")} value={filters.kind} onChange={kind => filter({ ...filters, kind })}
            options={[["secret", t("kindSecret")], ["totp", t("kindTotp")], ["login", t("kindLogin")], ["ftp", "FTP"], ["ssh", "SSH"]]} />
          <Filter label={t("mode")} value={filters.mode} onChange={mode => filter({ ...filters, mode })}
            options={modes.map(mode => [mode, t(mode)])} />
        </div>
        <div className="ec-count">{t("allEntries")}<strong>{list.length}</strong></div>
        <div className="ec-rows">
          <div className="ec-row ec-labels" aria-hidden="true">
            <span>{t("entry")}</span><span>{t("serviceName")}</span><span>{t("mode")}</span><span>{t("recent")}</span>
          </div>
          {list.map(item => {
            const event = last.get(item.name);
            return <button key={item.name} className="ec-row" aria-pressed={current === item}
              onClick={() => { select(item.name); setDetail(true); }}>
              <span className="ec-identity"><KindIcon item={item} /><strong className="ec-mono" title={item.name}>{item.name}</strong></span>
              <span className="ec-service">{item.service ?? "—"}</span>
              <ModeBadge mode={item.policy.mode} />
              <span className="ec-time">{event ? eventTime(event.at) : "—"}</span>
              <Icon name="ChevronRight" />
            </button>;
          })}
          {!list.length && <div className="ec-empty">
            {items.length ? <>{t("notFound")}<button className="ec-btn" onClick={() => filter(emptyFilters)}>{t("resetFilters")}</button></> : t("empty")}
          </div>}
        </div>
      </section>
      {current && <Details {...props} key={current.name + ":" + current.updatedAt + ":" + detail} item={current}
        event={last.get(current.name)} back={() => setDetail(false)} />}
    </div>
  </div>;
}
