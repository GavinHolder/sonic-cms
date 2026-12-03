"use client";

import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import styles from "./PlacePicker.module.css";

export interface PlaceOption { id: string; name: string }
export interface PlaceGroup { heading: string; options: PlaceOption[] }

interface PlacePickerProps {
  /** Visible label, e.g. "Fibre areas affected". */
  label: string;
  /** Shown on the button while nothing is chosen, e.g. "Choose fibre areas". */
  placeholder: string;
  /** Accessible label of the search box, e.g. "Search fibre areas". */
  searchLabel: string;
  /** Shown instead of the dropdown when the list is empty. */
  emptyText: string;
  loadingText: string;
  errorText: string;
  groups: PlaceGroup[];
  /** Ids of the chosen options. */
  selected: string[];
  /** At most this many can be chosen. */
  max: number;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onChange: (ids: string[]) => void;
}

/**
 * Multi-select dropdown: a button showing how many are chosen, a panel with a
 * search box and a checkbox per option (grouped), and a removable chip per choice.
 * Closes on Escape, on a click outside and when focus leaves it.
 */
export default function PlacePicker(props: PlacePickerProps) {
  const { label, placeholder, searchLabel, emptyText, loadingText, errorText, groups, selected, max, isLoading, isError, onRetry, onChange } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(groups.flatMap((g) => g.options).map((o) => [o.id, o])), [groups]);
  const chosen = selected.flatMap((id) => byId.get(id) ?? []);
  const atLimit = chosen.length >= max;
  const total = byId.size;

  const needle = query.trim().toLowerCase();
  const visible = groups
    .map((group) => ({ ...group, options: group.options.filter((o) => o.name.toLowerCase().includes(needle)) }))
    .filter((group) => group.options.length > 0);

  // A click or tap anywhere outside closes the panel.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    setQuery("");
    if (returnFocus) toggleRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  };
  // Tabbing out of the picker closes it; moving between its own controls does not.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close(false);
  };
  const toggle = (id: string, on: boolean) => {
    const kept = selected.filter((s) => s !== id && byId.has(s));
    onChange(on ? [...kept, id] : kept);
  };

  const labelId = `${uid}-label`;
  const toggleId = `${uid}-toggle`;
  const menuId = `${uid}-menu`;

  let body;
  if (isLoading) {
    body = <div className={styles.notice} role="status">{loadingText}</div>;
  } else if (isError) {
    body = (
      <div className={`${styles.notice} d-flex flex-wrap align-items-center gap-3`} role="alert">
        <span>{errorText}</span>
        <button type="button" className="btn btn-sm btn-outline-secondary" style={{ minHeight: 44 }} onClick={onRetry}>Retry</button>
      </div>
    );
  } else if (total === 0) {
    body = <div className={styles.notice}>{emptyText}</div>;
  } else {
    body = (
      <div className={styles.picker} ref={rootRef} onKeyDown={onKeyDown} onBlur={onBlur}>
        <button
          type="button"
          id={toggleId}
          ref={toggleRef}
          className={styles.toggle}
          aria-expanded={open}
          aria-controls={menuId}
          aria-labelledby={`${labelId} ${toggleId}`}
          onClick={() => (open ? close(false) : setOpen(true))}
        >
          {chosen.length > 0 ? `${chosen.length} selected` : <span className={styles.placeholder}>{placeholder}</span>}
        </button>

        {open && (
          <div className={styles.menu} id={menuId} role="group" aria-labelledby={labelId}>
            <label className="visually-hidden" htmlFor={`${uid}-search`}>{searchLabel}</label>
            <input
              type="search"
              id={`${uid}-search`}
              ref={searchRef}
              className={`form-control ${styles.search}`}
              value={query}
              autoComplete="off"
              onChange={(event) => setQuery(event.target.value)}
              // Enter in the search box must not post the whole form.
              onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
            />
            <div className={styles.options}>
              {visible.length === 0 && <div className={styles.none}>No match on the coverage map.</div>}
              {visible.map((group, groupIndex) => (
                <div key={groupIndex} role="group" aria-label={group.heading}>
                  {groups.length > 1 && <p className={styles.groupHeading} aria-hidden="true">{group.heading}</p>}
                  {group.options.map((option, optionIndex) => {
                    const checked = selected.includes(option.id);
                    const disabled = !checked && atLimit;
                    const inputId = `${uid}-option-${groupIndex}-${optionIndex}`;
                    return (
                      <label className={`${styles.option} ${disabled ? styles.optionDisabled : ""}`} htmlFor={inputId} key={option.id}>
                        <input
                          type="checkbox"
                          className="form-check-input"
                          id={inputId}
                          checked={checked}
                          disabled={disabled}
                          onChange={(event) => toggle(option.id, event.target.checked)}
                        />
                        {option.name}
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
            {atLimit && <div className="form-text px-2" role="status">You can choose up to {max}.</div>}
          </div>
        )}

        {chosen.length > 0 && (
          <ul className={styles.chips} aria-label={`${label}: chosen`}>
            {chosen.map((option) => (
              <li className={styles.chip} key={option.id}>
                {option.name}
                <button type="button" className={styles.remove} aria-label={`Remove ${option.name}`} onClick={() => { toggle(option.id, false); toggleRef.current?.focus(); }}>
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="mb-3">
      <span className="form-label fw-semibold d-block" id={labelId}>{label}</span>
      {body}
    </div>
  );
}
