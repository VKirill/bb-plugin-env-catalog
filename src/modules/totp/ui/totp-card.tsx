/**
 * Live 2FA / TOTP code widget shown inside the Catalog details panel.
 * Requests only the current code and window timing from the server — never the raw secret.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { t } from "@/i18n";
import { formatTotpCode } from "../models/otpauth.js";

export interface TotpCodeSnapshot {
  name: string;
  code: string;
  remainingSeconds: number;
  period: number;
  digits: number;
  expiresAtMs: number;
  issuer: string | null;
  account: string | null;
  service: string | null;
}

export function TotpCard({
  name,
  fetchCode,
  report,
}: {
  name: string;
  fetchCode: (name: string) => Promise<TotpCodeSnapshot>;
  report: (error: unknown) => void;
}) {
  const [snapshot, setSnapshot] = useState<TotpCodeSnapshot | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(true);
  const [copied, setCopied] = useState(false);
  const targetMsRef = useRef(0);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setBusy(true);
    try {
      const next = await fetchCode(name);
      if (requestSeq.current !== seq) return;
      setSnapshot(next);
      const leftMs = Math.max(200, Math.min(next.period * 1000, next.remainingSeconds * 1000));
      targetMsRef.current = Date.now() + leftMs;
      setRemaining(Math.max(1, Math.ceil(leftMs / 1000)));
    } catch (cause) {
      if (requestSeq.current === seq) report(cause);
    } finally {
      if (requestSeq.current === seq) setBusy(false);
    }
  }, [name, fetchCode, report]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!snapshot) return;
    let refreshing = false;
    const id = setInterval(() => {
      const msLeft = targetMsRef.current - Date.now();
      if (msLeft <= 0) {
        if (!refreshing) {
          refreshing = true;
          void load();
        }
        return;
      }
      setRemaining(Math.max(1, Math.ceil(msLeft / 1000)));
    }, 250);
    return () => clearInterval(id);
  }, [snapshot, load]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyCode() {
    if (!snapshot) return;
    try {
      await navigator.clipboard.writeText(snapshot.code);
      setCopied(true);
    } catch {
      report(t("copyFailed"));
    }
  }

  const period = snapshot?.period ?? 30;
  const pct = Math.max(0, Math.min(100, (remaining / period) * 100));
  const low = remaining > 0 && remaining <= 5;
  const subtitle = [snapshot?.issuer, snapshot?.account].filter(Boolean).join(" · ");

  return (
    <div className="ec-totp-card" aria-live="polite">
      <div className="ec-totp-head">
        <span>{t("totpCurrentCode")}</span>
        <span className={low ? "ec-totp-timer ec-warning" : "ec-totp-timer"}>
          <Icon name="Clock" />
          {snapshot ? t("totpSecondsLeft", { s: remaining }) : "—"}
        </span>
      </div>
      <div className="ec-line">
        <code className={low ? "ec-totp-code ec-warning" : "ec-totp-code"}>
          {snapshot ? formatTotpCode(snapshot.code) : busy ? "••• •••" : "—"}
        </code>
        <button
          type="button"
          className="ec-btn ec-end"
          disabled={!snapshot}
          onClick={() => void copyCode()}
          aria-label={t("totpCopyCode")}
        >
          <Icon name={copied ? "Check" : "Copy"} />
          {copied ? t("copied") : t("totpCopyCode")}
        </button>
      </div>
      <div className="ec-totp-bar" aria-hidden="true">
        <span className={low ? "ec-warning" : ""} style={{ width: `${pct}%` }} />
      </div>
      {subtitle && <small className="ec-totp-meta">{subtitle}</small>}
    </div>
  );
}
