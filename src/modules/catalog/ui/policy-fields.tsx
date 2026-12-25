import { useId } from "react";
import { Icon } from "@/components/ui/icon";
import { t } from "@/i18n";
import type { CredentialKind } from "@/kinds";
import { httpOperations, modes, totpOperations, type Policy, type Operation } from "../models/policy.js";
import { services } from "./shared";

export function PolicyFields({ policy, hasLock, kind, change }: {
  policy: Policy; hasLock: boolean; kind: CredentialKind; change: (value: Policy) => void;
}) {
  const id = useId();
  const action = policy.operation;
  const isTotp = kind === "totp";
  const availableOps: readonly Operation[] = kind === "secret" ? httpOperations : isTotp ? totpOperations : [];
  const hasActions = availableOps.length > 0;

  return <section className="ec-card ec-policy">
    <h2>{t("policy")}</h2>
    {!hasLock && <p>{t("lockFirst")}</p>}
    {modes.map(mode => <label key={mode} className={"ec-choice " + (policy.mode === mode ? "ec-active" : "")}>
      <input type="radio" name={id} value={mode} checked={policy.mode === mode}
        disabled={!hasLock && mode !== "ordinary"}
        onChange={() => change({ mode, operation: mode === "ordinary" ? null : action })} />
      <span><strong>{t(mode)}</strong><small className={mode === "ordinary" && !isTotp ? "ec-warning" : ""}>
        {t(mode === "ordinary" ? (isTotp ? "totpOrdinaryHint" : "ordinaryHint") : mode === "strict" ? "strictHint" : "protectedHint")}
      </small></span>
    </label>)}
    {policy.mode === "ordinary" ? <label className="ec-line">
      <input type="checkbox" required />{t(isTotp ? "allowTotpCodes" : "allowRead")}
    </label> : <>
      {hasActions && <>
        <label className="ec-field">{t("action")}
          <select value={action ?? ""} onChange={e => change({ ...policy, operation: (e.target.value || null) as Operation | null })}>
            <option value="">{t("ownerOnly")}</option>
            {availableOps.map(op => <option key={op} value={op}>{t(op)}</option>)}
          </select>
        </label>
        {action && <div className="ec-flow ec-strict">
          <div><strong><Icon name="Bot" />{t("agent")}</strong><small>{t("request")}</small></div>
          <Icon name="ArrowRight" />
          <div><strong><Icon name="SecurityCheck" />Env Catalog</strong><small>{t(action === "totp.code" ? "totpGenerates" : "addsKey")}</small></div>
          <Icon name="ArrowRight" />
          <div><strong>{action === "totp.code" ? t("totpCodeFlow") : services[action]}</strong><small>{t(action === "totp.code" ? "totpSecretHidden" : "result")}</small></div>
        </div>}
      </>}
      <p>{!hasActions && t("ownerOnly") + ". "}{action && kind === "secret" && t("serviceWarning") + " "}{t("retainLock")}</p>
    </>}
  </section>;
}
