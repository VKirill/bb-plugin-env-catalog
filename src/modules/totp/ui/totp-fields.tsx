/**
 * 2FA / TOTP editor controls: QR screenshot upload/drop/paste, otpauth:// &
 * Google Authenticator migration URL parsing, manual Base32 key entry, and
 * multi-account batch selection preview.
 */
import { useId, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import {
  TOTP_ALGORITHMS,
  parseTotpInput,
  suggestTotpName,
  type ParsedTotpAccount,
  type TotpAlgorithm,
} from "../models/otpauth.js";
import { decodeQrFromBlob } from "./qr-decode.js";

export interface TotpFormValues {
  name: string;
  service: string;
  description: string;
  totpSecret: string;
  totpIssuer: string;
  totpAccount: string;
  totpAlgorithm: TotpAlgorithm;
  totpDigits: string;
  totpPeriod: string;
}

export interface TotpBatchItem {
  id: string;
  selected: boolean;
  name: string;
  service: string;
  description: string;
  account: ParsedTotpAccount;
}

export interface TotpBatchState {
  items: TotpBatchItem[];
  skippedHotp: number;
  overwrite: boolean;
}

export function buildTotpBatch(
  accounts: ParsedTotpAccount[],
  skippedHotp: number,
  existingNames: Iterable<string>,
): TotpBatchState {
  const taken = new Set<string>();
  const existingSet = new Set(Array.from(existingNames, (n) => n.toUpperCase()));
  const items: TotpBatchItem[] = accounts.map((acc, idx) => {
    const name = suggestTotpName(acc.issuer, acc.account, taken);
    taken.add(name.toUpperCase());
    const service = acc.issuer || "";
    const description = [acc.issuer, acc.account].filter(Boolean).join(" / ");
    return {
      id: `${idx}-${name}`,
      selected: true,
      name,
      service,
      description,
      account: acc,
    };
  });
  return {
    items,
    skippedHotp,
    overwrite: items.some((it) => existingSet.has(it.name.toUpperCase())),
  };
}

export function TotpFields({
  values,
  nameLocked,
  existingNames = [],
  onChange,
  onBatchDetected,
}: {
  values: TotpFormValues;
  nameLocked: boolean;
  existingNames?: string[];
  onChange: (patch: Partial<TotpFormValues>) => void;
  onBatchDetected?: (batch: TotpBatchState) => void;
}) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [qrStatus, setQrStatus] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  function applyParsedString(raw: string, fromQr: boolean) {
    setQrError(null);
    const trimmed = raw.trim();
    if (!trimmed) {
      onChange({ totpSecret: "" });
      setQrStatus(null);
      return;
    }

    const isUri = /^otpauth(?:-migration)?:\/\//i.test(trimmed);
    if (!isUri && !fromQr) {
      onChange({ totpSecret: raw });
      setQrStatus(null);
      return;
    }

    try {
      const parsed = parseTotpInput(trimmed);
      if (parsed.accounts.length > 1) {
        if (onBatchDetected && !nameLocked) {
          onBatchDetected(buildTotpBatch(parsed.accounts, parsed.skippedHotp, existingNames));
          return;
        }
        setQrError(t("totpMultiNeedsAdd"));
        return;
      }

      const acc = parsed.accounts[0]!;
      const patch: Partial<TotpFormValues> = {
        totpSecret: acc.secret,
        totpIssuer: acc.issuer || values.totpIssuer,
        totpAccount: acc.account || values.totpAccount,
        totpAlgorithm: acc.algorithm,
        totpDigits: String(acc.digits),
        totpPeriod: String(acc.period),
      };
      if (!nameLocked && !values.name.trim()) {
        patch.name = suggestTotpName(acc.issuer, acc.account, existingNames);
      }
      if (!values.service.trim() && acc.issuer) {
        patch.service = acc.issuer;
      }
      if (!values.description.trim() && (acc.issuer || acc.account)) {
        patch.description = [acc.issuer, acc.account].filter(Boolean).join(" / ");
      }
      onChange(patch);
      const label = [acc.issuer, acc.account].filter(Boolean).join(" · ") || acc.secret.slice(0, 4) + "…";
      setQrStatus(t(fromQr ? "totpQrDecoded" : "totpUriDecoded", { label }));
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause);
      setQrError(msg);
      setQrStatus(null);
    }
  }

  async function handleImageFile(file?: Blob | null) {
    if (!file || decoding) return;
    setDecoding(true);
    setQrError(null);
    setQrStatus(null);
    try {
      const payload = await decodeQrFromBlob(file);
      applyParsedString(payload, true);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause);
      setQrError(msg.includes("No QR code") ? t("totpQrNotFound") : msg);
    } finally {
      setDecoding(false);
    }
  }

  return (
    <div
      className="grid gap-3"
      onPaste={(event) => {
        const items = event.clipboardData?.items;
        if (!items) return;
        for (const item of Array.from(items)) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
              event.preventDefault();
              void handleImageFile(file);
              return;
            }
          }
        }
      }}
    >
      <div
        className="ec-qr-drop"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const file = event.dataTransfer.files?.[0];
          if (file) void handleImageFile(file);
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => {
            void handleImageFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <div className="ec-qr-drop-copy">
          <strong>{t("totpQrTitle")}</strong>
          <small>{t(onBatchDetected && !nameLocked ? "totpQrHintBulk" : "totpQrHint")}</small>
        </div>
        <button
          type="button"
          className="ec-btn"
          disabled={decoding}
          onClick={() => fileRef.current?.click()}
        >
          <Icon name={decoding ? "Spinner" : "Folder"} />
          {decoding ? t("totpQrDecoding") : t("totpQrUpload")}
        </button>
      </div>

      {qrStatus && (
        <p role="status" className="ec-success">
          {qrStatus}
        </p>
      )}
      {qrError && (
        <p role="alert" className="ec-error">
          {qrError}
        </p>
      )}

      <div className="grid gap-1.5">
        <label htmlFor={id + "-secret"} className="text-xs font-medium">
          {t("totpSecretOrUrl")}
        </label>
        <div className="ec-value">
          <Input
            id={id + "-secret"}
            required
            type={visible ? "text" : "password"}
            autoComplete="new-password"
            spellCheck={false}
            placeholder={t("totpSecretPlaceholder")}
            value={values.totpSecret}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text");
              if (/^otpauth(?:-migration)?:\/\//i.test(pasted.trim())) {
                event.preventDefault();
                applyParsedString(pasted, false);
              }
            }}
            onChange={(event) => applyParsedString(event.target.value, false)}
          />
          <button
            type="button"
            aria-label={t(visible ? "hide" : "reveal")}
            onClick={() => setVisible(!visible)}
          >
            <Icon name={visible ? "EyeOff" : "Eye"} className="size-4" />
          </button>
        </div>
      </div>

      <div className="flex gap-2">
        <label className="min-w-0 flex-1 text-xs font-medium">
          {t("totpIssuer")}
          <Input
            placeholder={t("totpIssuerPlaceholder")}
            value={values.totpIssuer}
            onChange={(e) => onChange({ totpIssuer: e.target.value })}
            className="mt-1"
          />
        </label>
        <label className="min-w-0 flex-1 text-xs font-medium">
          {t("totpAccount")}
          <Input
            placeholder={t("totpAccountPlaceholder")}
            value={values.totpAccount}
            onChange={(e) => onChange({ totpAccount: e.target.value })}
            className="mt-1"
          />
        </label>
      </div>

      <details className="ec-totp-advanced">
        <summary>{t("totpAdvanced")}</summary>
        <div className="mt-3 flex gap-2">
          <label className="min-w-0 flex-1 text-xs font-medium">
            {t("totpAlgorithm")}
            <select
              className="mt-1"
              value={values.totpAlgorithm}
              onChange={(e) => onChange({ totpAlgorithm: e.target.value as TotpAlgorithm })}
            >
              {TOTP_ALGORITHMS.map((alg) => (
                <option key={alg} value={alg}>
                  {alg}
                </option>
              ))}
            </select>
          </label>
          <label className="w-24 text-xs font-medium">
            {t("totpDigits")}
            <select
              className="mt-1"
              value={values.totpDigits}
              onChange={(e) => onChange({ totpDigits: e.target.value })}
            >
              <option value="6">6</option>
              <option value="8">8</option>
            </select>
          </label>
          <label className="w-28 text-xs font-medium">
            {t("totpPeriod")}
            <Input
              type="number"
              min={15}
              max={120}
              value={values.totpPeriod}
              onChange={(e) => onChange({ totpPeriod: e.target.value })}
              className="mt-1"
            />
          </label>
        </div>
      </details>
    </div>
  );
}

export function TotpBatchPreview({
  batch,
  existingNames,
  onChange,
  onCancelBatch,
}: {
  batch: TotpBatchState;
  existingNames: Set<string>;
  onChange: (next: TotpBatchState) => void;
  onCancelBatch: () => void;
}) {
  const selectedCount = batch.items.filter((it) => it.selected).length;
  const hasConflicts = batch.items.some((it) => it.selected && existingNames.has(it.name.trim().toUpperCase()));

  return (
    <div className="ec-totp-batch">
      <div className="ec-line">
        <strong>{t("totpBatchFound", { n: batch.items.length })}</strong>
        <button type="button" className="ec-btn ec-end" onClick={onCancelBatch}>
          {t("totpBatchSingle")}
        </button>
      </div>
      {batch.skippedHotp > 0 && <small>{t("totpSkippedHotp", { n: batch.skippedHotp })}</small>}
      <div className="ec-totp-batch-list">
        {batch.items.map((item, idx) => {
          const exists = existingNames.has(item.name.trim().toUpperCase());
          const subtitle = [item.account.issuer, item.account.account].filter(Boolean).join(" · ");
          return (
            <div key={item.id} className="ec-totp-batch-row">
              <input
                type="checkbox"
                checked={item.selected}
                aria-label={item.name}
                onChange={(e) => {
                  const nextItems = batch.items.map((row, i) =>
                    i === idx ? { ...row, selected: e.target.checked } : row,
                  );
                  onChange({ ...batch, items: nextItems });
                }}
              />
              <div className="min-w-0 flex-1">
                <Input
                  value={item.name}
                  className="font-mono text-sm uppercase"
                  onChange={(e) => {
                    const nextItems = batch.items.map((row, i) =>
                      i === idx ? { ...row, name: e.target.value } : row,
                    );
                    onChange({ ...batch, items: nextItems });
                  }}
                />
                <small>
                  {subtitle || t("kindTotp")}
                  {exists ? ` · ${t(batch.overwrite ? "replace" : "skip")}` : ""}
                </small>
              </div>
            </div>
          );
        })}
      </div>
      {hasConflicts && (
        <label className="ec-line">
          <input
            type="checkbox"
            checked={batch.overwrite}
            onChange={(e) => onChange({ ...batch, overwrite: e.target.checked })}
          />
          {t("replaceExisting")}
        </label>
      )}
      <small>{t("totpBatchSelected", { n: selectedCount })}</small>
    </div>
  );
}
