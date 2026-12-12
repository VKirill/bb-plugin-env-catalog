import { useState } from "react";
import { Icon } from "@/components/ui/icon";
import { t, type I18nKey } from "@/i18n";
import type { JournalEntry } from "@/lib/journal";
import { operations } from "../../catalog/models/policy.js";
import { eventTime, Filter, Heading } from "../../catalog/ui/shared";

const outcomes = new Map<string, I18nKey>([
  ["issued", "journalIssued"], ["used", "noSecret"], ["failed", "journalFailed"],
  ["saved", "journalSaved"], ["deleted", "journalDeleted"], ["denied", "journalDenied"],
  ["timeout", "journalTimeout"], ["cancelled", "journalCancelled"],
  ["lock-set", "journalLockSet"], ["lock-changed", "journalLockChanged"], ["lock-removed", "journalLockRemoved"],
]);

function action(row: JournalEntry) {
  const operation = operations.find(op => op === row.purpose);
  if (operation && ["used", "denied", "failed"].includes(row.outcome)) return t(operation);
  if (["issued", "denied"].includes(row.outcome)) return t("read");
  return t(outcomes.get(row.outcome) ?? "activity");
}

function options(strings: string[]): [string, string][] {
  return [...new Set(strings)].filter(Boolean).sort().map(key => [key, key]);
}

export function Journal({ entries, name, setName, refresh }: {
  entries: JournalEntry[]; name: string; setName: (name: string) => void; refresh: () => void;
}) {
  const [project, setProject] = useState("");
  const [activity, setActivity] = useState("");
  const [days, setDays] = useState("");
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - Number(days) + 1);
  const rows = entries.filter(row =>
    (!name || row.name === name) && (!project || (row.projectName || row.projectId) === project)
    && (!activity || action(row) === activity) && (!days || Date.parse(row.at) >= start.getTime()));
  const labels = (["time", "entry", "project", "source", "activity", "result"] as const).map(key => t(key));
  return <>
    <Heading title={t("journalHeading")} hint={t("journalDesc")}>
      <button className="ec-btn" title={t("refresh")} aria-label={t("refresh")} onClick={refresh}><Icon name="ArrowReloadHorizontal" /></button>
      <Filter label={t("anyTime")} value={days} onChange={setDays}
        options={[["1", t("today")], ["7", t("week")], ["30", t("month")]]} />
    </Heading>
    <section className="ec-card ec-log">
      <div className="ec-toolbar">
        <Filter label={t("allEntries")} options={options([name, ...entries.map(row => row.name)])} value={name} onChange={setName} />
        <Filter label={t("allProjects")} options={options(entries.map(row => row.projectName || row.projectId || ""))}
          value={project} onChange={setProject} />
        <Filter label={t("allActions")} options={options(entries.map(action))} value={activity} onChange={setActivity} />
        <small className="ec-end">{Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
      </div>
      {entries.length === 1000 && <p>{t("latestLimit")}</p>}
      <table aria-label={t("journalHeading")}>
        <thead><tr>{labels.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.map(row => {
          const color = row.outcome === "issued" ? "ec-warning" : row.outcome === "used" ? "ec-success"
            : ["denied", "failed"].includes(row.outcome) ? "ec-error" : "";
          return <tr key={row.id}>
            <td data-label={labels[0]}><time dateTime={row.at}>{eventTime(row.at, true)}</time></td>
            <th data-label={labels[1]} scope="row" className="ec-mono">{row.name}</th>
            <td data-label={labels[2]}>{row.projectName || row.projectId || "—"}</td>
            <td data-label={labels[3]}>
              <span className="ec-line"><Icon name={row.via === "cli" ? "Terminal" : row.via === "page" ? "GridView" : "Bot"} />
                {t(row.via === "cli" ? "terminal" : row.via === "page" ? "page" : "agent")}</span>
              <small>{row.threadTitle ?? row.threadId}</small>
            </td>
            <td data-label={labels[4]}>{action(row)}{row.outcome === "issued" && <small>{row.purpose}</small>}</td>
            <td data-label={labels[5]}><span className={"ec-line " + color}>
              <Icon name={color === "ec-error" ? "CircleX" : row.outcome === "issued" ? "Eye" : "CircleCheck"} />
              {t(outcomes.get(row.outcome) ?? "activity")}</span></td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <div className="ec-empty">{t("journalNone")}</div>}
    </section>
  </>;
}
