import { useBbNavigate, useSettings } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { t } from "@/i18n";
import type { EnvSummary } from "@/server";
import { LOCK_LIMITS, type LockKind } from "@/contracts";
import { modes } from "../models/policy.js";
import { Heading, KindIcon, ModeBadge } from "./shared";

export function Security({ items, edit, lock, openLock }: {
  items: EnvSummary[]; edit: (name: string) => void;
  lock: { enabled: boolean; kind: LockKind; autoLockMs: number }; openLock: () => void;
}) {
  const { values } = useSettings();
  const navigate = useBbNavigate();
  const ordinary = items.filter(item => item.policy.mode === "ordinary");
  const groups = modes.map(mode => ({ mode, count: items.filter(item => item.policy.mode === mode).length }));
  const kind = t(lock.kind === "pin" ? "wordPin" : "wordPassword");
  return <>
    <Heading title={t("security")} hint={t("securityDesc")} />
    <div className="ec-columns ec-security">
      <section className="ec-card">
        <h2>{t("securityHeading")}</h2>
        <div className="ec-meter" aria-hidden="true">
          {groups.map(({ mode, count }) => count > 0 && <span key={mode} style={{ flex: count }} className={"ec-" + mode} />)}
        </div>
        {groups.map(({ mode, count }) => <div key={mode} className="ec-group">
          <ModeBadge mode={mode} />
          <span>{t(mode === "ordinary" ? "ordinaryShort" : mode === "strict" ? "strictShort" : "protectedShort")}</span>
          <strong>{count}</strong>
        </div>)}
        <hr />
        <h2>{ordinary.length ? t("review", { n: ordinary.length }) : t("noDirect")}</h2>
        {ordinary.length > 0 && <p>{t("risk")}</p>}
        {ordinary.map(item => <div className="ec-fact" key={item.name}>
          <KindIcon item={item} />
          <div><strong className="ec-mono">{item.name}</strong><small>{item.service}</small></div>
          <button className="ec-btn ec-end" onClick={() => edit(item.name)}><Icon name="SlidersHorizontal" />{t("configure")}</button>
        </div>)}
      </section>
      <section className="ec-card">
        <h2>{t("pageLock")}</h2>
        <div className="ec-fact"><Icon name="Lock" />{kind}<strong className={lock.enabled ? "ec-end ec-success" : "ec-end"}>{t(lock.enabled ? "set" : "unset")}</strong></div>
        <div className="ec-fact"><Icon name="Clock" />{t("idle")}<span className="ec-end">{t("minutes", { n: lock.autoLockMs / 60000 })}</span></div>
        <div className="ec-fact"><Icon name="SecurityCheck" />{t("attempts")}<span className="ec-end">{String(values?.maxAttempts ?? LOCK_LIMITS.maxAttempts.default)}</span></div>
        <div className="ec-fact"><Icon name="Clock" />{t("delay")}<span className="ec-end">{t("minutes", { n: Number(values?.lockoutMinutes ?? LOCK_LIMITS.lockoutMinutes.default) })}</span></div>
        <div className="ec-notice"><Icon name="Info" />{t(items.length > ordinary.length ? "retainLock" : "lockHint")}</div>
        <div className="ec-actions">
          <button className="ec-btn" onClick={openLock}><Icon name="Lock" />
            {lock.enabled ? t("changeLock", { kind }) : t(lock.kind === "pin" ? "lockSetPin" : "lockSetPassword")}</button>
          <button className="ec-btn" onClick={() => navigate.experimental_toSettings()}><Icon name="Settings" />{t("settings")}</button>
        </div>
      </section>
    </div>
  </>;
}
