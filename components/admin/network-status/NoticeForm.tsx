"use client";

import { useId, useState, type FormEvent } from "react";
import {
  GENERAL_SERVICE,
  KINDS_BY_CATEGORY,
  MAX_NOTICE_AREA,
  MAX_NOTICE_SERVICES,
  MAX_NOTICE_TEXT,
  NOTICE_CATEGORIES,
  NOTICE_CATEGORY_LABELS,
  NOTICE_KIND_LABELS,
  scheduleProblem,
  type NoticeCategory,
  type NoticeKind,
} from "@/lib/status-notices";
import { localInputToIso } from "./noticeClient";

interface NoticeFormProps {
  /** Service names staff can pick (feed services, then the extra services). */
  services: string[];
  busy: boolean;
  /** Resolves true when the notice was posted, so the form can clear. */
  onPost: (body: Record<string, unknown>) => Promise<boolean>;
}

interface Draft {
  category: NoticeCategory | "";
  kind: NoticeKind | "";
  services: string[];
  area: string;
  start: string;
  end: string;
  text: string;
}

const EMPTY: Draft = { category: "", kind: "", services: [], area: "", start: "", end: "", text: "" };

/** Why the form cannot be posted yet, or null when it can. Mirrors the server's rules. */
function missing(draft: Draft): string | null {
  if (draft.category === "") return "Choose a category.";
  if (KINDS_BY_CATEGORY[draft.category].length > 0 && draft.kind === "") return "Choose a type.";
  if (draft.services.length === 0) return "Choose at least one service.";
  if (draft.category === "maintenance") {
    const problem = scheduleProblem(draft.kind === "" ? null : draft.kind, localInputToIso(draft.start), localInputToIso(draft.end));
    if (problem !== null) return problem.message;
  }
  if (draft.text.trim() === "") return "Write a message.";
  return null;
}

/** "Post an update" form for Admin → Network Status Updates. */
export default function NoticeForm({ services, busy, onPost }: NoticeFormProps) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  // Service names are free text, so ids are built from a generated id and the position, never the name.
  const serviceIdBase = useId();
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const kinds = draft.category === "" ? [] : KINDS_BY_CATEGORY[draft.category];
  const isMaintenance = draft.category === "maintenance";
  const reason = missing(draft);
  const atLimit = draft.services.length >= MAX_NOTICE_SERVICES;

  const toggleService = (name: string, on: boolean) => {
    setDraft((d) => {
      if (!on) return { ...d, services: d.services.filter((s) => s !== name) };
      // "General" stands alone: picking it clears the others, and the other way round.
      if (name === GENERAL_SERVICE) return { ...d, services: [GENERAL_SERVICE] };
      return { ...d, services: [...d.services.filter((s) => s !== GENERAL_SERVICE), name] };
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (reason !== null || busy) return;
    const posted = await onPost({
      category: draft.category,
      kind: draft.kind === "" ? null : draft.kind,
      services: draft.services,
      area: draft.area,
      text: draft.text,
      ...(isMaintenance ? { scheduledStart: localInputToIso(draft.start), scheduledEnd: localInputToIso(draft.end) } : {}),
    });
    if (posted) setDraft(EMPTY);
  };

  return (
    <form className="card shadow-sm" onSubmit={submit} noValidate>
      <div className="card-header py-2"><h2 className="h6 mb-0">Post an update</h2></div>
      <div className="card-body">
        <fieldset className="mb-3">
          <legend className="form-label fw-semibold fs-6 mb-1">Category</legend>
          {NOTICE_CATEGORIES.map((category) => (
            <div className="form-check form-check-inline" key={category}>
              <input
                className="form-check-input"
                type="radio"
                name="noticeCategory"
                id={`noticeCategory-${category}`}
                checked={draft.category === category}
                onChange={() => setDraft((d) => ({ ...d, category, kind: "", start: "", end: "" }))}
              />
              <label className="form-check-label" htmlFor={`noticeCategory-${category}`}>{NOTICE_CATEGORY_LABELS[category]}</label>
            </div>
          ))}
        </fieldset>

        {kinds.length > 0 && (
          <fieldset className="mb-3">
            <legend className="form-label fw-semibold fs-6 mb-1">Type</legend>
            {kinds.map((kind) => (
              <div className="form-check form-check-inline" key={kind}>
                <input
                  className="form-check-input"
                  type="radio"
                  name="noticeKind"
                  id={`noticeKind-${kind}`}
                  checked={draft.kind === kind}
                  onChange={() => set("kind", kind)}
                />
                <label className="form-check-label" htmlFor={`noticeKind-${kind}`}>{NOTICE_KIND_LABELS[kind]}</label>
              </div>
            ))}
          </fieldset>
        )}

        <fieldset className="mb-3" aria-describedby="noticeServicesHelp">
          <legend className="form-label fw-semibold fs-6 mb-1">Services affected</legend>
          <div className="d-flex flex-wrap column-gap-3">
            {[...services, GENERAL_SERVICE].map((name, index) => {
              const checked = draft.services.includes(name);
              const id = `${serviceIdBase}-service-${index}`;
              return (
                <div className="form-check py-1" key={name}>
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id={id}
                    checked={checked}
                    disabled={!checked && atLimit && name !== GENERAL_SERVICE}
                    onChange={(event) => toggleService(name, event.target.checked)}
                  />
                  <label className="form-check-label" htmlFor={id}>{name}</label>
                </div>
              );
            })}
          </div>
          <div className="form-text" id="noticeServicesHelp">
            Choose up to {MAX_NOTICE_SERVICES}. General is for an update that is not about one service, and is used on its own.
          </div>
        </fieldset>

        <div className="mb-3">
          <label className="form-label fw-semibold" htmlFor="noticeArea">Area affected (optional)</label>
          <input
            type="text"
            className="form-control"
            id="noticeArea"
            maxLength={MAX_NOTICE_AREA}
            value={draft.area}
            aria-describedby="noticeAreaHelp"
            onChange={(event) => set("area", event.target.value)}
          />
          <div className="form-text" id="noticeAreaHelp">For example: Atholl, Sandton</div>
        </div>

        {isMaintenance && (
          <div className="row g-3 mb-3">
            <div className="col-sm-6">
              <label className="form-label fw-semibold" htmlFor="noticeStart">
                Starts{draft.kind === "emergency" ? " (optional)" : ""}
              </label>
              <input
                type="datetime-local"
                className="form-control"
                id="noticeStart"
                value={draft.start}
                required={draft.kind === "planned"}
                onChange={(event) => set("start", event.target.value)}
              />
            </div>
            <div className="col-sm-6">
              <label className="form-label fw-semibold" htmlFor="noticeEnd">Ends (optional)</label>
              <input
                type="datetime-local"
                className="form-control"
                id="noticeEnd"
                value={draft.end}
                min={draft.start || undefined}
                onChange={(event) => set("end", event.target.value)}
              />
            </div>
            <div className="col-12 form-text mt-1">Times are in your own time zone. Visitors see them in theirs.</div>
          </div>
        )}

        <div className="mb-3">
          <label className="form-label fw-semibold" htmlFor="noticeText">Message</label>
          <textarea
            className="form-control"
            id="noticeText"
            rows={4}
            maxLength={MAX_NOTICE_TEXT}
            value={draft.text}
            aria-describedby="noticeTextCount"
            onChange={(event) => set("text", event.target.value)}
          />
          <div className="form-text" id="noticeTextCount" style={{ fontVariantNumeric: "tabular-nums" }}>
            {draft.text.length} of {MAX_NOTICE_TEXT} characters
          </div>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={reason !== null || busy} aria-describedby="noticeFormReason">
            {busy ? "Posting…" : "Post update"}
          </button>
          <span className="small text-muted" id="noticeFormReason" role="status">{reason ?? "Visitors see this within about 30 seconds."}</span>
        </div>
      </div>
    </form>
  );
}
