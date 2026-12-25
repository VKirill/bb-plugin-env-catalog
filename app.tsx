import "./app.css";
import { HugeiconsIcon } from "@hugeicons/react";
import { Key01Icon } from "@hugeicons/core-free-icons";
import { createContext, useId, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  definePluginApp,
  useRealtime,
  useRpc,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract, EnvSummary } from "./server";
import {
  ENV_CATALOG_LOCK_CHANGED,
  ENV_REQUEST_RENDERER_ID,
  LOCK_LIMITS,
  LOCKED_MESSAGE,
  parseLockFailure,
  passcodeProblem,
  type LockKind,
  envRequestPayloadSchema,
  envRequestResponseSchema,
} from "./contracts.js";
import { t } from "./i18n";
import type { JournalEntry } from "./lib/journal";
import { Catalog, emptyFilters } from "./src/modules/catalog/ui/catalog";
import { Security } from "./src/modules/catalog/ui/security";
import { Heading, sections, type Section } from "./src/modules/catalog/ui/shared";
import { Journal } from "./src/modules/journal/ui/journal";
import { Transfer } from "./src/modules/transfer/ui/transfer";
import {
  CREDENTIAL_KINDS,
  MAX_SECRET_BYTES,
  defaultPort,
  type CredentialKind,
  type FtpAccess,
  type LoginAccess,
  type SshAccess,
  type TotpAccess,
} from "./kinds.js";
import {
  TOTP_DEFAULT_DIGITS,
  TOTP_DEFAULT_PERIOD,
  type TotpAlgorithm,
} from "./src/modules/totp/models/otpauth.js";
import { TotpBatchPreview, TotpFields, type TotpBatchState } from "./src/modules/totp/ui/totp-fields";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PolicyFields } from "./src/modules/catalog/ui/policy-fields";
import { lockRequired, ordinary, restricted, vault, type Policy } from "./src/modules/catalog/models/policy.js";

const ENV_CATALOG_CHANGED = "env-catalog:changed";

const KIND_LABEL: Record<CredentialKind, "kindSecret" | "kindFtp" | "kindSsh" | "kindLogin" | "kindTotp"> = {
  secret: "kindSecret",
  ftp: "kindFtp",
  ssh: "kindSsh",
  login: "kindLogin",
  totp: "kindTotp",
};

interface SecretFormData {
  name: string;
  kind: CredentialKind;
  value: string;
  service: string;
  description: string;
  protocol: "ftp" | "ftps" | "sftp";
  host: string;
  port: string;
  username: string;
  password: string;
  root: string;
  fingerprint: string;
  privateKey: string;
  passphrase: string;
  url: string;
  totpSecret: string;
  totpIssuer: string;
  totpAccount: string;
  totpAlgorithm: TotpAlgorithm;
  totpDigits: string;
  totpPeriod: string;
}

function blankForm(kind: CredentialKind = "secret"): SecretFormData {
  return {
    name: "",
    kind,
    value: "",
    service: "",
    description: "",
    protocol: "ftps",
    host: "",
    port: String(defaultPort(kind, "ftps")),
    username: "",
    password: "",
    root: "/",
    fingerprint: "",
    privateKey: "",
    passphrase: "",
    url: "",
    totpSecret: "",
    totpIssuer: "",
    totpAccount: "",
    totpAlgorithm: "SHA1",
    totpDigits: String(TOTP_DEFAULT_DIGITS),
    totpPeriod: String(TOTP_DEFAULT_PERIOD),
  };
}

function formFromRecord(full: {
  name: string;
  kind?: CredentialKind | null;
  value?: string | null;
  access?: unknown;
  service?: string | null;
  description?: string | null;
}): SecretFormData {
  const kind = full.kind ?? "secret";
  const next = blankForm(kind);
  next.name = full.name;
  next.service = full.service ?? "";
  next.description = full.description ?? "";
  next.value = full.value ?? "";
  const access = (full.access ?? {}) as Record<string, unknown>;
  if (kind === "ftp") {
    const a = access as Partial<FtpAccess>;
    next.protocol = a.protocol ?? "ftps";
    next.host = a.host ?? "";
    next.port = String(a.port ?? defaultPort("ftp", a.protocol));
    next.username = a.username ?? "";
    next.password = a.password ?? "";
    next.root = a.root ?? "/";
    next.fingerprint = a.fingerprint ?? "";
  } else if (kind === "ssh") {
    const a = access as Partial<SshAccess>;
    next.host = a.host ?? "";
    next.port = String(a.port ?? 22);
    next.username = a.username ?? "";
    next.privateKey = a.privateKey ?? "";
    next.passphrase = a.passphrase ?? "";
    next.fingerprint = a.fingerprint ?? "";
  } else if (kind === "login") {
    const a = access as Partial<LoginAccess>;
    next.url = a.url ?? "";
    next.host = a.host ?? "";
    next.username = a.username ?? "";
    next.password = a.password ?? "";
  } else if (kind === "totp") {
    const a = access as Partial<TotpAccess>;
    next.totpSecret = a.secret ?? "";
    next.totpIssuer = a.issuer ?? "";
    next.totpAccount = a.account ?? "";
    next.totpAlgorithm = a.algorithm ?? "SHA1";
    next.totpDigits = String(a.digits ?? TOTP_DEFAULT_DIGITS);
    next.totpPeriod = String(a.period ?? TOTP_DEFAULT_PERIOD);
  }
  return next;
}

function accessFromForm(form: SecretFormData): Record<string, unknown> | null {
  if (form.kind === "secret") return null;
  if (form.kind === "totp") {
    return {
      secret: form.totpSecret.trim(),
      issuer: form.totpIssuer.trim() || undefined,
      account: form.totpAccount.trim() || undefined,
      algorithm: form.totpAlgorithm,
      digits: Number(form.totpDigits) || TOTP_DEFAULT_DIGITS,
      period: Number(form.totpPeriod) || TOTP_DEFAULT_PERIOD,
    };
  }
  if (form.kind === "ftp") {
    return {
      protocol: form.protocol,
      host: form.host.trim(),
      port: Number(form.port) || defaultPort("ftp", form.protocol),
      username: form.username.trim(),
      password: form.password,
      root: form.root.trim() || undefined,
      fingerprint: form.fingerprint.trim() || undefined,
    };
  }
  if (form.kind === "ssh") {
    return {
      host: form.host.trim(),
      port: Number(form.port) || 22,
      username: form.username.trim(),
      privateKey: form.privateKey,
      passphrase: form.passphrase || undefined,
      fingerprint: form.fingerprint.trim() || undefined,
    };
  }
  return {
    url: form.url.trim() || undefined,
    host: form.host.trim() || undefined,
    username: form.username.trim(),
    password: form.password,
  };
}

function fieldClass(extra = "") {
  return cn(
    "w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring",
    extra,
  );
}

// Preserve pasted multi-line keys without putting their text in a visible textarea.
function SecretField({ id, value, change, placeholder }: {
  id: string; value: string; change: (value: string) => void; placeholder: string;
}) {
  const [visible, setVisible] = useState(false);
  const multiline = /[\r\n]/.test(value);
  return <div className="ec-value">
    {visible ? (
      <textarea id={id} required autoComplete="off" spellCheck={false} rows={4} placeholder={placeholder}
        value={value} onChange={event => change(event.target.value)} className={fieldClass()} />
    ) : (
      <Input id={id} required type="password" autoComplete="new-password" placeholder={placeholder}
        value={multiline ? "••••••••" : value}
        onFocus={event => { if (multiline) event.target.select(); }}
        onPaste={event => {
          const pasted = event.clipboardData.getData("text");
          if (multiline || /[\r\n]/.test(pasted)) {
            event.preventDefault();
            change(pasted);
          }
        }}
        onChange={event => change(multiline ? "" : event.target.value)} />
    )}
    <button type="button" aria-label={t(visible ? "hide" : "reveal")} onClick={() => setVisible(!visible)}>
      <Icon name={visible ? "EyeOff" : "Eye"} className="size-4" />
    </button>
  </div>;
}

function KindFields({
  form,
  setForm,
  nameLocked,
  existingNames,
  onTotpBatch,
}: {
  form: SecretFormData;
  setForm: (next: SecretFormData) => void;
  nameLocked: boolean;
  existingNames?: string[];
  onTotpBatch?: (batch: TotpBatchState) => void;
}) {
  const id = useId();
  const set = (patch: Partial<SecretFormData>) => setForm({ ...form, ...patch });
  return (
    <div className="ec-fields grid max-h-[60vh] gap-4 overflow-y-auto py-4">
      <div className="grid gap-1.5">
        <label htmlFor={id + "-kind"} className="text-xs font-medium">{t("kind")}</label>
        <select id={id + "-kind"}
          className={fieldClass()}
          value={form.kind}
          onChange={(e) => {
            const kind = e.target.value as CredentialKind;
            setForm({
              ...form,
              kind,
              port: String(defaultPort(kind, form.protocol)),
            });
          }}
        >
          {CREDENTIAL_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(KIND_LABEL[kind])}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={id + "-name"} className="text-xs font-medium">{t("name")}</label>
        <Input id={id + "-name"}
          required
          placeholder={t("namePlaceholder")}
          value={form.name}
          disabled={nameLocked}
          onChange={(e) => set({ name: e.target.value })}
          className="font-mono text-sm uppercase"
        />
      </div>
      {form.kind === "secret" ? (
        <div className="grid gap-1.5">
          <label htmlFor={id + "-value"} className="text-xs font-medium">{t("value")}</label>
          <SecretField id={id + "-value"} value={form.value} change={value => set({ value })} placeholder={t("valuePlaceholder")} />
        </div>
      ) : null}
      {form.kind === "ftp" ? (
        <>
          <div className="grid gap-1.5">
            <label htmlFor={id + "-protocol"} className="text-xs font-medium">{t("protocol")}</label>
            <select id={id + "-protocol"}
              className={fieldClass()}
              value={form.protocol}
              onChange={(e) => {
                const protocol = e.target.value as SecretFormData["protocol"];
                set({ protocol, port: String(defaultPort("ftp", protocol)) });
              }}
            >
              <option value="ftps">FTPS</option>
              <option value="sftp">SFTP</option>
              <option value="ftp">FTP</option>
            </select>
          </div>
          <div className="flex gap-2">
            <label className="min-w-0 flex-1 text-xs font-medium">
              {t("host")}
              <Input required value={form.host} onChange={(e) => set({ host: e.target.value })} className="mt-1" />
            </label>
            <label className="w-24 text-xs font-medium">
              {t("port")}
              <Input required value={form.port} onChange={(e) => set({ port: e.target.value })} className="mt-1" />
            </label>
          </div>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("username")}
            <Input required value={form.username} onChange={(e) => set({ username: e.target.value })} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("password")}
            <Input
              type="password"
              autoComplete="new-password"
              required
              value={form.password}
              onChange={(e) => set({ password: e.target.value })}
            />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("root")}
            <Input value={form.root} onChange={(e) => set({ root: e.target.value })} />
          </label>
          {form.protocol === "sftp" ? (
            <label className="grid gap-1.5 text-xs font-medium">
              {t("fingerprint")}
              <Input value={form.fingerprint} onChange={(e) => set({ fingerprint: e.target.value })} />
            </label>
          ) : null}
        </>
      ) : null}
      {form.kind === "ssh" ? (
        <>
          <div className="flex gap-2">
            <label className="min-w-0 flex-1 text-xs font-medium">
              {t("host")}
              <Input required value={form.host} onChange={(e) => set({ host: e.target.value })} className="mt-1" />
            </label>
            <label className="w-24 text-xs font-medium">
              {t("port")}
              <Input required value={form.port} onChange={(e) => set({ port: e.target.value })} className="mt-1" />
            </label>
          </div>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("username")}
            <Input required value={form.username} onChange={(e) => set({ username: e.target.value })} />
          </label>
          <div className="grid gap-1.5 text-xs font-medium">
            <label htmlFor={id + "-key"}>{t("privateKey")}</label>
            <SecretField id={id + "-key"} value={form.privateKey} change={privateKey => set({ privateKey })}
              placeholder={t("privateKeyPlaceholder")} />
          </div>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("passphrase")}
            <Input
              type="password"
              autoComplete="new-password"
              value={form.passphrase}
              onChange={(e) => set({ passphrase: e.target.value })}
            />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("fingerprint")}
            <Input value={form.fingerprint} onChange={(e) => set({ fingerprint: e.target.value })} />
          </label>
        </>
      ) : null}
      {form.kind === "login" ? (
        <>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("url")}
            <Input
              required={!form.host.trim()}
              placeholder={t("urlPlaceholder")}
              value={form.url}
              onChange={(e) => set({ url: e.target.value })}
            />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("host")}
            <Input value={form.host} onChange={(e) => set({ host: e.target.value })} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("username")}
            <Input required value={form.username} onChange={(e) => set({ username: e.target.value })} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("password")}
            <Input
              type="password"
              autoComplete="new-password"
              required
              value={form.password}
              onChange={(e) => set({ password: e.target.value })}
            />
          </label>
        </>
      ) : null}
      {form.kind === "totp" ? (
        <TotpFields
          values={form}
          nameLocked={nameLocked}
          existingNames={existingNames}
          onChange={(patch) => set(patch)}
          onBatchDetected={onTotpBatch}
        />
      ) : null}
      <label className="grid gap-1.5 text-xs font-medium">
        {t("service")}
        <Input placeholder={t("servicePlaceholder")} value={form.service} onChange={(e) => set({ service: e.target.value })} />
      </label>
      <label className="grid gap-1.5 text-xs font-medium">
        {t("description")}
        <Input
          placeholder={t("descriptionPlaceholder")}
          value={form.description}
          onChange={(e) => set({ description: e.target.value })}
        />
      </label>
    </div>
  );
}

function errorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message.includes(lockRequired)) return t("retainLock");
  if (message.includes(restricted)) return t("accessDenied");
  return message;
}

/** A failed PIN check, in the page's language; other errors as the server sent them. */
function lockErrorText(cause: unknown): string {
  const message = errorText(cause);
  const failure = parseLockFailure(message);
  if (!failure) return message;
  switch (failure.code) {
    case "notSet":
      return t("lockNotSet");
    case "wait":
      return t("lockRetry", { s: failure.s });
    case "wrong":
      return t(failure.kind === "pin" ? "lockWrongPin" : "lockWrongPassword", { n: failure.left });
    case "wrongWait":
      return t(failure.kind === "pin" ? "lockWrongPinWait" : "lockWrongPasswordWait", { s: failure.s });
  }
}

interface LockSession {
  /** Sent with every page RPC; null while no PIN is set. */
  token: string | null;
  enabled: boolean;
  /** Kind of the stored passcode, and of the next one the settings ask for. */
  kind: LockKind;
  newKind: LockKind;
  autoLockMs: number;
  /** Ends this page's session and shows the lock screen. */
  relock: () => void;
  /** A new session after the PIN was set or changed. */
  opened: (token: string) => void;
  /** Reads the lock state again, after the PIN was removed. */
  refresh: () => void;
}

const noop = () => undefined;
const LockContext = createContext<LockSession>({
  token: null,
  enabled: false,
  kind: "pin",
  newKind: "pin",
  autoLockMs: LOCK_LIMITS.autoLockMinutes.default * 60_000,
  relock: noop,
  opened: noop,
  refresh: noop,
});

/** Page RPCs with this page's unlock token; a "locked" answer shows the lock screen. */
function useCatalogRpc() {
  const rpc = useRpc<typeof rpcContract>();
  const { token, relock } = useContext(LockContext);
  return useMemo(() => {
    const raw = rpc.call as (method: string, input: Record<string, unknown>) => Promise<unknown>;
    const call = async (method: string, input: Record<string, unknown>) => {
      try {
        return await raw(method, { ...input, unlockToken: token });
      } catch (cause) {
        if (errorText(cause).includes(LOCKED_MESSAGE)) relock();
        throw cause;
      }
    };
    return { call: call as typeof rpc.call };
  }, [rpc, token, relock]);
}

function LockScreen({
  kind,
  retryAfterMs,
  onUnlocked,
}: {
  kind: LockKind;
  retryAfterMs: number;
  onUnlocked: (token: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    retryAfterMs > 0 ? t("lockRetry", { s: Math.ceil(retryAfterMs / 1000) }) : null,
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!passcode) return;
    setBusy(true);
    setError(null);
    try {
      const { unlockToken } = await rpc.call("lock_unlock", { passcode });
      onUnlocked(unlockToken);
    } catch (cause) {
      setError(lockErrorText(cause));
      setPasscode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center overflow-y-auto bg-background px-4 py-12 text-foreground">
      <form onSubmit={submit} className="w-full max-w-xs space-y-4 rounded-lg border border-border bg-card p-6 shadow-xs">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted">
            <Icon name="Lock" className="size-5 text-muted-foreground" />
          </div>
          <h1 className="text-base font-semibold tracking-tight">{t("lockedTitle")}</h1>
          <p className="text-xs text-muted-foreground">
            {kind === "pin" ? t("lockedHintPin") : t("lockedHintPassword")}
          </p>
        </div>
        <Input
          type="password"
          autoFocus
          autoComplete="off"
          inputMode={kind === "pin" ? "numeric" : undefined}
          aria-label={kind === "pin" ? t("wordPin") : t("wordPassword")}
          placeholder={kind === "pin" ? t("wordPin") : t("wordPassword")}
          value={passcode}
          onChange={(e) => setPasscode(e.target.value)}
          className="h-10 text-center"
        />
        {error ? (
          <p role="alert" className="text-center text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="submit" className="h-9 w-full" disabled={busy || !passcode}>
          {t("lockUnlock")}
        </Button>
      </form>
    </div>
  );
}

function LockSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const { enabled, kind, newKind, autoLockMs, opened, refresh } = useContext(LockContext);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCurrent("");
    setNext("");
    setConfirm("");
    setError(null);
  }, [open]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onOpenChange(false);
    } catch (cause) {
      setError(lockErrorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const problem = passcodeProblem(newKind, next);
    if (problem === "pinDigits") return setError(t("lockPinRule", LOCK_LIMITS.pinDigits));
    if (problem === "passwordLength") return setError(t("lockPasswordRule", LOCK_LIMITS.passwordLength));
    if (next !== confirm) return setError(t("lockMismatch"));
    void run(async () => {
      const { unlockToken } = await rpc.call("lock_set", { currentPasscode: enabled ? current : null, passcode: next });
      opened(unlockToken);
      refresh();
    });
  };

  const remove = () =>
    void run(async () => {
      await rpc.call("lock_disable", { passcode: current });
      refresh();
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>
              {enabled ? t("lockChangeTitle") : newKind === "pin" ? t("lockSetTitlePin") : t("lockSetTitlePassword")}
            </DialogTitle>
            <DialogDescription>{t("lockSetHint", { m: Math.round(autoLockMs / 60_000) })}</DialogDescription>
          </DialogHeader>
          {enabled ? (
            <label className="grid gap-1.5 text-xs font-medium">
              {t("lockCurrent")}
              <Input
                type="password"
                autoComplete="off"
                inputMode={kind === "pin" ? "numeric" : undefined}
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </label>
          ) : null}
          <label className="grid gap-1.5 text-xs font-medium">
            {newKind === "pin" ? t("lockNewPin") : t("lockNewPassword")}
            <Input
              type="password"
              autoComplete="new-password"
              inputMode={newKind === "pin" ? "numeric" : undefined}
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("lockConfirm")}
            <Input
              type="password"
              autoComplete="new-password"
              inputMode={newKind === "pin" ? "numeric" : undefined}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter className="mt-2 gap-2">
            {enabled ? (
              <Button
                type="button"
                variant="destructive"
                className="w-full sm:mr-auto sm:w-auto"
                disabled={busy || !current}
                onClick={remove}
              >
                {t("lockRemove")}
              </Button>
            ) : null}
            <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => onOpenChange(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              className="w-full sm:w-auto"
              disabled={busy || !next || !confirm || (enabled && !current)}
            >
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface LockShape {
  kind: LockKind;
  newKind: LockKind;
  autoLockMs: number;
}

type LockPhase =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "locked"; retryAfterMs: number }
  | { phase: "open"; enabled: boolean; token: string | null };

/** The navigation page: asks for the PIN when one is set, then shows the catalog. */
function EnvCatalogNavPage() {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<LockPhase>({ phase: "loading" });
  const [shape, setShape] = useState<LockShape>({
    kind: "pin",
    newKind: "pin",
    autoLockMs: LOCK_LIMITS.autoLockMinutes.default * 60_000,
  });
  const autoLockMs = useRef(shape.autoLockMs);
  autoLockMs.current = shape.autoLockMs;
  const tokenRef = useRef<string | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const endSession = useCallback(() => {
    clearTimeout(idleTimer.current);
    const token = tokenRef.current;
    tokenRef.current = null;
    if (token) void rpc.call("lock_lock", { unlockToken: token }).catch(noop);
  }, [rpc]);

  const relock = useCallback(() => {
    endSession();
    setState({ phase: "locked", retryAfterMs: 0 });
  }, [endSession]);

  const lastPing = useRef(0);

  /** User input on the page: restarts the idle timer and keeps the server session alive. */
  const touch = useCallback(() => {
    const token = tokenRef.current;
    if (!token) return;
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(relock, autoLockMs.current);
    // The server session lives autoLockMs from the last call, so ping well within it.
    if (Date.now() - lastPing.current < Math.min(60_000, autoLockMs.current / 2)) return;
    lastPing.current = Date.now();
    void rpc.call("lock_status", { unlockToken: token }).catch(noop);
  }, [rpc, relock]);

  const opened = useCallback(
    (token: string) => {
      tokenRef.current = token;
      lastPing.current = Date.now();
      setState({ phase: "open", enabled: true, token });
      touch();
    },
    [touch],
  );

  const refresh = useCallback(() => {
    const asked = tokenRef.current;
    rpc
      .call("lock_status", { unlockToken: asked })
      .then((status) => {
        if (tokenRef.current !== asked) return;
        autoLockMs.current = status.autoLockMs;
        setShape({ kind: status.kind, newKind: status.newKind, autoLockMs: status.autoLockMs });
        if (!status.unlocked) {
          tokenRef.current = null;
          setState({ phase: "locked", retryAfterMs: status.retryAfterMs });
        } else if (!status.enabled) {
          endSession();
          setState({ phase: "open", enabled: false, token: null });
        } else {
          setState({ phase: "open", enabled: true, token: asked });
          if (asked) touch();
        }
      })
      .catch((cause) => setState({ phase: "error", message: errorText(cause) }));
  }, [rpc, endSession, touch]);

  useEffect(() => {
    refresh();
    return endSession;
  }, [refresh, endSession]);
  useRealtime(ENV_CATALOG_LOCK_CHANGED, refresh);

  const session = useMemo<LockSession>(
    () => ({
      token: state.phase === "open" ? state.token : null,
      enabled: state.phase === "open" && state.enabled,
      ...shape,
      relock,
      opened,
      refresh,
    }),
    [state, shape, relock, opened, refresh],
  );

  if (state.phase === "loading") return <EmptyState>{t("loading")}</EmptyState>;
  if (state.phase === "error") {
    return (
      <div role="alert" className="m-6 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
        {state.message}
      </div>
    );
  }
  if (state.phase === "locked") return <LockScreen kind={shape.kind} retryAfterMs={state.retryAfterMs} onUnlocked={opened} />;
  return (
    <LockContext.Provider value={session}>
      <div className="contents" onPointerDownCapture={touch} onKeyDownCapture={touch} onWheelCapture={touch}>
        <EnvCatalogPage key={session.token ?? "unlocked"} />
      </div>
    </LockContext.Provider>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

function EnvCatalogPage() {
  const rpc = useCatalogRpc();
  const lock = useContext(LockContext);
  const [section, setSection] = useState<Section>("catalog");
  const [items, setItems] = useState<EnvSummary[] | null>(null);
  const [events, setEvents] = useState<JournalEntry[]>([]);
  const [selected, select] = useState("");
  const [catalogVisit, setCatalogVisit] = useState(0);
  const [filters, filter] = useState(emptyFilters);
  const [journalName, setJournalName] = useState("");
  const [error, setError] = useState("");
  const [lockSettingsOpen, setLockSettingsOpen] = useState(false);
  const [deleteConfirmItem, setDeleteConfirmItem] = useState<string | null>(null);
  const [draft, setDraft] = useState<{
    editing: boolean; data: SecretFormData; policy: Policy; tags: string[] | null; totpBatch?: TotpBatchState | null;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const editId = useRef(0);
  const scroll = useRef<HTMLDivElement>(null);
  const report = useCallback((cause: unknown) => setError(errorText(cause)), []);
  const refetch = useCallback(() => {
    void rpc.call("env_list", {}).then(res => setItems(res.variables)).catch(report);
  }, [rpc, report]);
  const refreshJournal = useCallback(() => {
    void rpc.call("journal_list", { limit: 1000, name: null }).then(res => setEvents(res.entries)).catch(report);
  }, [rpc, report]);
  useEffect(refetch, [refetch]);
  useEffect(refreshJournal, [refreshJournal]);
  useRealtime(ENV_CATALOG_CHANGED, refetch);
  useRealtime("env-catalog:journal-changed", refreshJournal);

  function navigate(next: Section, name = "") {
    editId.current++;
    setError("");
    setDraft(null);
    if (section === "catalog" && next === "catalog") setCatalogVisit(visit => visit + 1);
    setSection(next);
    setJournalName(name);
    if (next === "journal") refreshJournal();
    scroll.current?.scrollTo(0, 0);
  }
  function add() {
    navigate("catalog");
    setDraft({ editing: false, data: blankForm(), policy: lock.enabled ? vault : ordinary, tags: null });
  }
  async function edit(name: string) {
    const id = ++editId.current;
    try {
      const item = await rpc.call("env_get_value", { name });
      if (editId.current !== id) return;
      setError("");
      setDraft({ editing: true, data: formFromRecord(item), policy: item.policy, tags: item.tags ?? null });
      scroll.current?.scrollTo(0, 0);
    } catch (cause) { report(cause); }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || pending) return;
    const { data, policy, tags, editing, totpBatch } = draft;
    if (totpBatch) {
      const selectedEntries = totpBatch.items.filter(it => it.selected && it.name.trim());
      if (selectedEntries.length === 0) return;
      setPending(true);
      try {
        const effectivePolicy: Policy =
          policy.operation && policy.operation !== "totp.code" ? { ...policy, operation: null } : policy;
        const res = await rpc.call("env_save_totp_batch", {
          entries: selectedEntries.map(it => ({
            name: it.name.trim(),
            access: {
              secret: it.account.secret,
              issuer: it.account.issuer || undefined,
              account: it.account.account || undefined,
              algorithm: it.account.algorithm,
              digits: it.account.digits,
              period: it.account.period,
            },
            service: it.service.trim() || it.account.issuer || null,
            description: it.description.trim() || null,
          })),
          policy: effectivePolicy,
          overwrite: totpBatch.overwrite,
        });
        if (res.saved[0]) select(res.saved[0]);
        filter(emptyFilters);
        navigate(section);
        refetch();
      } catch (cause) { report(cause); } finally { setPending(false); }
      return;
    }
    const name = data.name.trim();
    if (!name) return;
    if (!editing && items?.some(item => item.name === name)) return report(t("duplicate"));
    setPending(true);
    try {
      const secret = data.kind === "secret";
      const keepOp = (secret && policy.operation !== "totp.code") || (data.kind === "totp" && policy.operation === "totp.code");
      await rpc.call("env_save", {
        name, kind: data.kind, value: secret ? data.value : null, access: accessFromForm(data),
        policy: keepOp ? policy : { ...policy, operation: null },
        service: data.service.trim() || null, description: data.description.trim() || null, tags,
      });
      select(name);
      filter(emptyFilters);
      navigate(section);
      refetch();
    } catch (cause) { report(cause); } finally { setPending(false); }
  }
  async function handleDelete(name: string) {
    try {
      await rpc.call("env_delete", { name });
      refetch();
    } catch (cause) { report(cause); } finally { setDeleteConfirmItem(null); }
  }
  const lockButton = lock.enabled ? t("lockNow") : t(lock.newKind === "pin" ? "lockSetPin" : "lockSetPassword");
  return <div className="ec-root">
    <header className="ec-header">
      <div className="ec-brand"><span><HugeiconsIcon icon={Key01Icon} size={21} /></span>Env Catalog</div>
      <button className="ec-btn ec-lock" title={lockButton} aria-label={lockButton}
        onClick={() => lock.enabled ? lock.relock() : setLockSettingsOpen(true)}>
        <Icon name="Lock" /><span>{lockButton}</span>
      </button>
      {section === "catalog" && !draft && <button className="ec-btn ec-add ec-primary" aria-label={t("add")} onClick={add}><Icon name="Plus" /></button>}
    </header>
    <nav aria-label={t("title")} className="ec-nav">
      {(Object.keys(sections) as Section[]).map(key => (
        <button key={key} aria-current={section === key ? "page" : undefined} disabled={pending} onClick={() => navigate(key)}>
          <Icon name={sections[key]} />{t(key)}
        </button>
      ))}
    </nav>
    <div className="ec-scroll" ref={scroll}>
      <div className="ec-main">
        {error && <div role="alert" className="ec-alert">
          {error}<button aria-label={t("dismiss")} onClick={() => setError("")}><Icon name="X" /></button>
        </div>}
        {!items ? <EmptyState>{t("loading")}</EmptyState> : draft ? (
          <form onSubmit={save} autoComplete="off">
            <Heading title={t(draft.editing ? "configureTitle" : "addTitle")}
              hint={t(section) + " / " + (draft.totpBatch ? t("kindTotp") : (draft.data.name || t("newEntry")))}>
              <button type="button" className="ec-btn" disabled={pending} onClick={() => navigate(section)}>{t("cancel")}</button>
              <button type="submit" className="ec-btn ec-primary" disabled={pending || (draft.totpBatch ? draft.totpBatch.items.filter(it => it.selected && it.name.trim()).length === 0 : !draft.data.name.trim())}>
                <Icon name={pending ? "Spinner" : "Check"} />
                {draft.totpBatch ? t("totpBatchSave", { n: draft.totpBatch.items.filter(it => it.selected && it.name.trim()).length }) : t("save")}
              </button>
            </Heading>
            <div className="ec-columns ec-editor">
              <section className="ec-card">
                <h2>{t("details")}</h2>
                {draft.totpBatch ? (
                  <TotpBatchPreview
                    batch={draft.totpBatch}
                    existingNames={new Set((items ?? []).map(it => it.name.toUpperCase()))}
                    onChange={totpBatch => setDraft({ ...draft, totpBatch })}
                    onCancelBatch={() => setDraft({ ...draft, totpBatch: null })}
                  />
                ) : (
                  <KindFields
                    form={draft.data}
                    nameLocked={draft.editing}
                    existingNames={(items ?? []).map(it => it.name)}
                    onTotpBatch={totpBatch => setDraft({ ...draft, totpBatch })}
                    setForm={data => setDraft({
                      ...draft, data, policy: data.kind === draft.data.kind ? draft.policy : { ...draft.policy, operation: null },
                    })}
                  />
                )}
                <p>{t("addHint")}</p>
              </section>
              <PolicyFields policy={draft.policy} hasLock={lock.enabled} kind={draft.totpBatch ? "totp" : draft.data.kind}
                change={policy => setDraft({ ...draft, policy })} />
            </div>
          </form>
        ) : section === "catalog" ? (
          <Catalog key={catalogVisit} items={items} events={events} filters={filters} filter={filter} selected={selected} select={select}
            add={add} edit={edit} remove={setDeleteConfirmItem} report={report}
            reveal={async name => (await rpc.call("env_get_value", { name })).reveal}
            totpCode={name => rpc.call("env_totp_code", { name })}
            journal={name => navigate("journal", name)} />
        ) : section === "security" ? (
          <Security items={items} edit={edit} lock={lock} openLock={() => setLockSettingsOpen(true)} />
        ) : section === "journal" ? (
          <Journal entries={events} name={journalName} setName={setJournalName} refresh={refreshJournal} />
        ) : (
          <Transfer items={items} hasLock={lock.enabled} report={report}
            preview={async input => (await rpc.call("env_preview_import", input)).names}
            save={async input => {
              const res = await rpc.call("env_import", { ...input, skipProtected: true });
              setError("");
              refetch();
              return res.importedCount;
            }}
            download={async input => (await rpc.call("env_export", input)).content} />
        )}
      </div>
    </div>
    <LockSettingsDialog open={lockSettingsOpen} onOpenChange={setLockSettingsOpen} />
    <Dialog open={deleteConfirmItem !== null} onOpenChange={(open) => !open && setDeleteConfirmItem(null)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("deleteTitle")}</DialogTitle>
          <DialogDescription>
            {t("deleteBody", { name: deleteConfirmItem ?? "" })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={() => setDeleteConfirmItem(null)}>
            {t("cancel")}
          </Button>
          <Button variant="destructive" onClick={() => deleteConfirmItem && handleDelete(deleteConfirmItem)}>
            {t("delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

function EnvCatalogRequestInteraction({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => envRequestPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const [forms, setForms] = useState<Record<string, SecretFormData>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!parsed.success) return;
    const next: Record<string, SecretFormData> = {};
    for (const field of parsed.data.fields) {
      const kind = field.kind ?? "secret";
      next[field.name] = { ...blankForm(kind), name: field.name, service: field.service ?? "", description: field.description ?? "" };
    }
    setForms(next);
  }, [parsed]);

  if (!parsed.success) {
    return (
      <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4">
        <p className="text-sm font-medium text-destructive">{t("requestInvalid")}</p>
        <Button variant="outline" size="sm" onClick={() => void cancel().catch(() => undefined)}>
          {t("dismiss")}
        </Button>
      </div>
    );
  }

  const payload = parsed.data;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const entries = [];
    for (const field of payload.fields) {
      const form = forms[field.name];
      if (!form) {
        setFormError(t("requestNeedValue", { name: field.name }));
        return;
      }
      const kind = form.kind;
      if (kind === "secret") {
        const val = form.value.trim();
        if (!val) {
          setFormError(t("requestNeedValue", { name: field.name }));
          return;
        }
        if (new TextEncoder().encode(val).length > MAX_SECRET_BYTES) {
          setFormError(t("requestTooBig", { name: field.name }));
          return;
        }
        entries.push({ name: field.name, kind, value: val, service: form.service || null, description: form.description || null });
      } else {
        entries.push({
          name: field.name,
          kind,
          access: (accessFromForm(form) ?? undefined) as {
            protocol?: "ftp" | "ftps" | "sftp";
            host?: string;
            port?: number;
            username?: string;
            password?: string;
            privateKey?: string;
            passphrase?: string;
            fingerprint?: string;
            root?: string;
            url?: string;
            secret?: string;
            issuer?: string;
            account?: string;
            algorithm?: "SHA1" | "SHA256" | "SHA512";
            digits?: number;
            period?: number;
          },
          service: form.service || null,
          description: form.description || null,
        });
      }
    }
    const validated = envRequestResponseSchema.safeParse({ entries });
    if (!validated.success) {
      setFormError(t("requestInvalidValues"));
      return;
    }
    setBusy(true);
    try {
      await submit(validated.data);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-4 rounded-lg border border-border bg-card p-4 shadow-xs" onSubmit={handleSubmit}>
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <div className="flex size-6 items-center justify-center rounded bg-primary/10 text-primary">
            <Icon name="Zap" className="size-3.5" />
          </div>
          <h3 className="text-sm font-semibold">{interaction.title || t("requestTitle")}</h3>
        </div>
        {payload.purpose ? <p className="text-pretty text-xs leading-relaxed">{payload.purpose}</p> : null}
        <p className="text-[11px] text-muted-foreground">{t("requestAes")}</p>
        <p className="text-xs">{t(payload.protectedByDefault ? "requestProtected" : "ordinaryHint")}</p>
      </div>
      {payload.fields.map((field) => {
        const form = forms[field.name] ?? blankForm(field.kind ?? "secret");
        return (
          <div key={field.name} className="rounded-md border border-border/70 px-3">
            <KindFields
              form={form}
              nameLocked
              setForm={(next) => setForms((prev) => ({ ...prev, [field.name]: { ...next, name: field.name } }))}
            />
          </div>
        );
      })}
      {formError ? (
        <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {formError}
        </div>
      ) : null}
      <div className="flex flex-col-reverse gap-2 border-t border-border/70 pt-3 sm:flex-row sm:items-center sm:justify-end">
        <Button type="button" variant="outline" size="sm" className="w-full sm:w-auto" disabled={busy} onClick={() => void cancel()}>
          {t("cancel")}
        </Button>
        <Button type="submit" size="sm" className="w-full sm:w-auto" disabled={busy}>
          {busy ? <Icon name="Spinner" className="mr-1.5 size-3.5 animate-spin" /> : <Icon name="Check" className="mr-1.5 size-3.5" />}
          {t("saveCatalog")}
        </Button>
      </div>
    </form>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "env-catalog",
    title: t("title"),
    icon: "Lock",
    path: "env-catalog",
    component: EnvCatalogNavPage,
  });

  app.slots.pendingInteraction({
    id: ENV_REQUEST_RENDERER_ID,
    component: EnvCatalogRequestInteraction,
  });
});
