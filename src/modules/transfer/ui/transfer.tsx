import { useId, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { t } from "@/i18n";
import type { EnvSummary } from "@/server";
import { Heading } from "../../catalog/ui/shared";

type Format = "env" | "json";
type FileInput = { format: Format; content: string };
interface TransferProps {
  items: EnvSummary[];
  hasLock: boolean;
  preview: (input: FileInput) => Promise<string[]>;
  save: (input: FileInput & { overwrite: boolean }) => Promise<number>;
  download: (input: { format: Format; names: string[] }) => Promise<string>;
  report: (error: unknown) => void;
}

function ImportPanel({ items, hasLock, preview, save, report }: TransferProps) {
  const file = useRef<HTMLInputElement>(null);
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const existing = new Map(items.map(item => [item.name, item.policy.mode]));
  const conflicts = names.some(name => existing.get(name) === "ordinary");
  const include = (name: string) => !existing.has(name) || (overwrite && existing.get(name) === "ordinary");
  const count = names.filter(include).length;
  function reset(text: string, label = "") {
    setContent(text);
    setSource(label);
    setNames([]);
    setOverwrite(false);
    setMessage("");
  }
  async function load(input?: File) {
    if (!input || busy) return;
    setBusy(true);
    reset("");
    try {
      const text = await input.text();
      if (!text.trim()) return report(t("badImport"));
      reset(text, input.name);
    } catch { report(t("fileError")); } finally { setBusy(false); }
  }
  async function submit() {
    const input: FileInput = { content, format: content.trim().startsWith("[") ? "json" : "env" };
    setBusy(true);
    try {
      if (!names.length) setNames(await preview(input));
      else {
        const n = await save({ ...input, overwrite: overwrite && conflicts });
        reset("");
        setMessage(t("imported", { n }));
      }
    } catch (error) {
      report(String(error).includes("Invalid catalog import") ? t("badImport") : error);
    } finally { setBusy(false); }
  }
  return <form className="ec-card" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <h2>{t("import")}</h2><p>{t("formats")}</p>
    {!names.length ? <>
      <div className="ec-drop" onDragOver={event => event.preventDefault()}
        onDrop={event => { event.preventDefault(); void load(event.dataTransfer.files[0]); }}>
        <Icon name="FolderExport" /><strong>{t("drop")}</strong>
        <input ref={file} type="file" hidden onChange={event => {
          void load(event.target.files?.[0]);
          event.target.value = "";
        }} />
        <button type="button" className="ec-btn" disabled={busy} onClick={() => file.current?.click()}><Icon name="Folder" />{t("chooseFile")}</button>
      </div>
      {source ? <div className="ec-fact" role="status">
        <Icon name="File" /><strong>{source}</strong>
        <button type="button" className="ec-btn ec-end" disabled={busy} onClick={() => reset("")}>{t("cancel")}</button>
      </div> : <label className="ec-field">{t("orPaste")}
        <textarea value={content} placeholder="NAME=value" autoComplete="off" disabled={busy} spellCheck={false}
          rows={3} onChange={event => reset(event.target.value)}
          onPaste={event => {
            const text = event.clipboardData.getData("text");
            if (!text.trim() || content) return;
            event.preventDefault();
            reset(text, t("pasted"));
          }} />
      </label>}
    </> : <>
      <div className="ec-checks">
        {names.map(name => <div key={name} className="ec-line">
          <code>{name}</code><span className="ec-end">{t(!existing.has(name) ? "newEntry" : include(name) ? "replace" : "skip")}</span>
        </div>)}
      </div>
      {conflicts && <label className="ec-line"><input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)} />{t("replaceExisting")}</label>}
      <p>{t(hasLock ? "importVault" : "ordinaryHint")}</p>
      {!hasLock && <label className="ec-line"><input type="checkbox" required />{t("allowImportRead")}</label>}
    </>}
    {message && <p role="status" className="ec-success">{message}</p>}
    <div className="ec-actions">
      <button className="ec-btn ec-primary" type="submit" disabled={busy || !content.trim() || (!!names.length && !count)}>
        <Icon name="ListTodo" />{names.length ? t("importAction") + " (" + count + ")" : t("checkFile")}
      </button>
      {!!names.length && <button className="ec-btn" type="button" disabled={busy} onClick={() => reset("")}>{t("cancel")}</button>}
    </div>
  </form>;
}

function ExportPanel({ items, download, report }: TransferProps) {
  const available = items.filter(item => item.policy.mode === "ordinary").map(item => item.name);
  const [format, setFormat] = useState<Format>("json");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const id = useId();
  const names = selected ? available.filter(name => selected.includes(name)) : available;

  async function output(copy: boolean) {
    setBusy(true);
    try {
      const content = await download({ names, format });
      if (copy) {
        await navigator.clipboard.writeText(content);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
        return;
      }
      const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "env-catalog." + format;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { report(copy ? t("copyFailed") : error); } finally { setBusy(false); }
  }
  return <section className="ec-card">
    <h2>{t("export")}</h2><p>{t("ordinaryOnly")}</p>
    <div className="ec-fact"><Icon name="File" />{t("inFile")}<strong className="ec-end ec-success">{names.length}</strong></div>
    <div className="ec-fact"><Icon name="SecurityCheck" />{t("notInFile")}<strong className="ec-end">{items.length - names.length}</strong></div>
    <fieldset className="ec-field">
      <legend>{t("format")}</legend>
      <div className="ec-switch">
        {(["json", "env"] as const).map(f => <label key={f} className={format === f ? "ec-checked" : ""}>
          <input type="radio" name={id} value={f} checked={format === f} onChange={() => setFormat(f)} />
          {f === "json" ? "JSON" : ".env"}
        </label>)}
      </div>
      {format === "env" && <p>{t("flatten")}</p>}
    </fieldset>
    <div className="ec-notice ec-ordinary"><Icon name="AlertTriangle" /><div><strong>{t("plain")}</strong><small>{t("keepSafe")}</small></div></div>
    {selected && <div className="ec-checks">
      <button className="ec-btn" onClick={() => setSelected(names.length === available.length ? [] : available)}>
        {t(names.length === available.length ? "chooseNone" : "selectAll")}
      </button>
      {available.map(name => <label key={name} className="ec-line ec-mono">
        <input type="checkbox" checked={names.includes(name)} onChange={event =>
          setSelected(event.target.checked ? [...names, name] : names.filter(n => n !== name))} />{name}
      </label>)}
    </div>}
    <div className="ec-actions">
      {selected ? <>
        <button className="ec-btn ec-primary" disabled={busy || !names.length} onClick={() => output(false)}><Icon name="Download" />{t("download")}</button>
        <button className="ec-btn" disabled={busy || !names.length} onClick={() => output(true)}><Icon name={copied ? "Check" : "Copy"} />{t(copied ? "copied" : "copy")}</button>
        <button className="ec-btn" disabled={busy} onClick={() => setSelected(null)}>{t("cancel")}</button>
      </> : <button className="ec-btn" disabled={!available.length} onClick={() => setSelected(available)}>
        <Icon name="SlidersHorizontal" />{t("chooseEntries")}
      </button>}
    </div>
  </section>;
}

export function Transfer(props: TransferProps) {
  return <>
    <Heading title={t("transferHeading")} hint={t("transferDesc")} />
    <div className="ec-columns ec-transfer"><ImportPanel {...props} /><ExportPanel {...props} /></div>
  </>;
}
