/**
 * Pure check of a masked-form response against the names the request asked for.
 *
 * The same result drives both the timeline row (`describeSubmission`) and the
 * catalog write, so the history can never show less than what is stored.
 * A response that names anything the request did not ask for is rejected as a
 * whole: nothing from it may be written.
 */

/** Structural shape of a parsed form response (`envRequestResponseSchema`). */
export interface SubmittedRequest {
  values?: Readonly<Record<string, unknown>>;
  entries?: ReadonlyArray<{ readonly name: string; readonly kind?: string }>;
}

export type SubmissionCheck =
  /** Every submitted name was requested; `names` are the ones that will be written, in order. */
  | { ok: true; names: Array<{ name: string; kind: string }> }
  /** At least one submitted name was not requested; `unrequested` lists them once each. */
  | { ok: false; unrequested: string[] };

export function checkRequestSubmission(
  submitted: SubmittedRequest,
  requestedNames: Iterable<string>,
): SubmissionCheck {
  const requested = new Set(Array.from(requestedNames, (n) => n.trim()));
  const entries = submitted.entries ?? [];
  const valueNames = Object.keys(submitted.values ?? {});

  // Check every name in both shapes, even the one the write would ignore.
  const unrequested = new Set<string>();
  for (const name of [...entries.map((e) => e.name), ...valueNames]) {
    if (!requested.has(name.trim())) unrequested.add(name);
  }
  if (unrequested.size > 0) return { ok: false, unrequested: [...unrequested] };

  // Same selection as the write: `entries` when present, otherwise legacy `values`.
  const names =
    entries.length > 0
      ? entries.map((e) => ({ name: e.name, kind: e.kind ?? "secret" }))
      : valueNames.map((name) => ({ name, kind: "secret" }));
  return { ok: true, names };
}
