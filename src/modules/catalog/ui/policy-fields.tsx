import { useId } from "react";
import { Icon } from "@/components/ui/icon";
import { t } from "@/i18n";
import { modes, operations, type Policy, type Operation } from "../models/policy.js";
import { services } from "./shared";

export function PolicyFields({ policy, hasLock, apiKey, change }: {
  policy: Policy; hasLock: boolean; apiKey: boolean; change: (value: Policy) => void;
}) {
  const id = useId();
  const action = policy.operation;
  return <section className="ec-card ec-policy">
    <h2>{t("policy")}</h2>
    {!hasLock && <p>{t("lockFirst")}</p>}
    {modes.map(mode => <label key={mode} className={"ec-choice " + (policy.mode === mode ? "ec-active" : "")}>
      <input type="radio" name={id} value={mode} checked={policy.mode === mode}
        disabled={!hasLock && mode !== "ordinary"}
        onChange={() => change({ mode, operation: mode === "ordinary" ? null : action })} />
      <span><strong>{t(mode)}</strong><small className={mode === "ordinary" ? "ec-warning" : ""}>
        {t(mode === "ordinary" ? "ordinaryHint" : mode === "strict" ? "strictHint" : "protectedHint")}
      </small></span>
    </label>)}
    {policy.mode === "ordinary" ? <label className="ec-line">
      <input type="checkbox" required />{t("allowRead")}
    </label> : <>
      {apiKey && <>
        <label className="ec-field">{t("action")}
          <select value={action ?? ""} onChange={e => change({ ...policy, operation: (e.target.value || null) as Operation | null })}>
            <option value="">{t("ownerOnly")}</option>
            {operations.map(op => <option key={op} value={op}>{t(op)}</option>)}
          </select>
        </label>
        {action && <div className="ec-flow ec-strict">
          <div><strong><Icon name="Bot" />{t("agent")}</strong><small>{t("request")}</small></div>
          <Icon name="ArrowRight" />
          <div><strong><Icon name="SecurityCheck" />Env Catalog</strong><small>{t("addsKey")}</small></div>
          <Icon name="ArrowRight" />
          <div><strong>{services[action]}</strong><small>{t("result")}</small></div>
        </div>}
      </>}
      <p>{!apiKey && t("ownerOnly") + ". "}{action && apiKey && t("serviceWarning") + " "}{t("retainLock")}</p>
    </>}
  </section>;
}
