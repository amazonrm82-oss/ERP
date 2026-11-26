"use client";

import { useEffect, useRef, useState } from "react";

import type { CustomValues, FieldObject } from "@/features/custom-fields/types";

import { formValidationRulesAction, type FormRules } from "../actions";
import { blockingRule, ruleValuesFromForm, type FormSource, type RuleValues } from "../rules";

// one read per business and record type while the page is open
const cache = new Map<string, Promise<FormRules>>();

function loadRules(orgId: string, objectType: FieldObject): Promise<FormRules> {
  const key = `${orgId}:${objectType}`;
  let found = cache.get(key);
  if (!found) {
    found = formValidationRulesAction(orgId, objectType).catch(() => ({ rules: [], types: {} }));
    cache.set(key, found);
    // read again next time: a rule may change while the person works
    void found.finally(() => setTimeout(() => cache.delete(key), 60_000));
  }
  return found;
}

function reader(form: HTMLFormElement): FormSource["get"] {
  const data = new FormData(form);
  return (name) => (form.elements.namedItem(name) === null ? null : data.getAll(name).filter((value): value is string => typeof value === "string"));
}

/**
 * FLD-11: inside a record form, checks the business's validation rules before the form submits and, when one holds, stops
 * the submit and shows its message. Only what the browser can know is checked (a field without an input and without a
 * stored value is left to the database, which judges every save anyway). An edit form checks, like the database, only a
 * change that makes a rule hold: the values when the form opened are the "before".
 * `stored`: an edit form's record values (custom values and the FLD-09 built-in ids); absent on a create form.
 */
export function ValidationRulesCheck({
  orgId,
  objectType,
  stored,
  builtins,
}: {
  orgId: string;
  objectType: FieldObject;
  stored?: CustomValues;
  builtins?: Record<string, string | null>;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const editing = stored !== undefined;
  const latest = useRef({ stored, builtins });
  useEffect(() => {
    latest.current = { stored, builtins };
  });

  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (!form) return;
    let rules: FormRules = { rules: [], types: {} };
    let cancelled = false;
    let opening: ReturnType<typeof reader> | null = null;
    void loadRules(orgId, objectType).then((loaded) => {
      if (cancelled) return;
      rules = loaded;
      // the form as it opened: an edit's "before"
      opening = reader(form);
    });
    const onSubmit = (event: SubmitEvent) => {
      if (rules.rules.length === 0) return;
      const known: RuleValues | null = editing ? { ...(latest.current.stored ?? {}), ...(latest.current.builtins ?? {}) } : null;
      const now = reader(form);
      const blocked = rules.rules.find((rule) => {
        const after = ruleValuesFromForm(rule, { get: now, objectType, types: rules.types, stored: known });
        if (!after) return false;
        if (!editing) return blockingRule([rule], after, null) !== null;
        if (!opening) return false;
        const before = ruleValuesFromForm(rule, { get: opening, objectType, types: rules.types, stored: known });
        return before !== null && blockingRule([rule], after, before) !== null;
      });
      if (blocked) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setMessage(blocked.message);
      } else {
        setMessage(null);
      }
    };
    form.addEventListener("submit", onSubmit);
    return () => {
      cancelled = true;
      form.removeEventListener("submit", onSubmit);
    };
  }, [orgId, objectType, editing]);

  return (
    <span ref={anchor} className="block">
      {message ? (
        <span role="alert" className="block rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
          {message}
        </span>
      ) : null}
    </span>
  );
}
