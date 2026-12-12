"use client";

import { useState, useTransition, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";
import { DictationHint } from "@/features/activities/components/dictation-hint";

import { applySetupAction, suggestSetupAction } from "../setup-actions";
import {
  AI_SETUP_TEXTS,
  SETUP_CHANNEL_LABELS,
  SETUP_FIELD_TYPE_LABELS,
  SETUP_MAX,
  SETUP_OBJECT_LABELS,
  SETUP_STAGE_KIND_LABELS,
  type SetupDropped,
  type SetupProposal,
  type SetupTemplateChoice,
} from "../setup-ai";
import { AI_TEXTS } from "../texts";

type Props = { orgId: string; templates: SetupTemplateChoice[] };

// which items of each list stay ticked (by index); the pipeline is one switch
type Kept = { pipeline: boolean; statuses: boolean[]; sources: boolean[]; fields: boolean[]; automations: boolean[]; messages: boolean[] };

const keepAll = (p: SetupProposal): Kept => ({
  pipeline: p.pipeline !== null,
  statuses: p.statuses.map(() => true),
  sources: p.sources.map(() => true),
  fields: p.fields.map(() => true),
  automations: p.automations.map(() => true),
  messages: p.messages.map(() => true),
});

/**
 * AIX-01 "הקמה בשיחה": the owner or admin describes the business (typing, or the phone keyboard's microphone, AI-06),
 * and the AI proposes a template to start from, a sales process, lead statuses, sources, fields, up to three
 * automations and message templates. Everything is shown as an editable proposal; only the ticked items are created,
 * on "create", through the ordinary paths with the person's own session (the server judges the proposal again).
 */
export function AiSetupPanel({ orgId, templates }: Props) {
  const [description, setDescription] = useState("");
  const [proposal, setProposal] = useState<SetupProposal | null>(null);
  const [kept, setKept] = useState<Kept | null>(null);
  // review L3, L7: what the rules left out of the AI's answer, with the reason
  const [dropped, setDropped] = useState<SetupDropped[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [saving, startSaving] = useTransition();

  function suggest() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await suggestSetupAction(orgId, description);
      if (result.ok && result.data) {
        setProposal(result.data.proposal);
        setKept(keepAll(result.data.proposal));
        setDropped(result.data.dropped);
        if (result.data.empty) setNotice(AI_SETUP_TEXTS.empty);
      } else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  function approve() {
    if (!proposal || !kept) return;
    const only = <T,>(items: T[], flags: boolean[]) => items.filter((_, i) => flags[i]);
    const picked: SetupProposal = {
      template: proposal.template,
      pipeline: kept.pipeline ? proposal.pipeline : null,
      statuses: only(proposal.statuses, kept.statuses),
      sources: only(proposal.sources, kept.sources),
      fields: only(proposal.fields, kept.fields),
      automations: only(proposal.automations, kept.automations),
      messages: only(proposal.messages, kept.messages),
    };
    setError(null);
    setNotice(null);
    startSaving(async () => {
      const result = await applySetupAction(orgId, picked);
      if (result.ok) {
        setProposal(null);
        setKept(null);
        setDropped([]);
        setNotice(result.message ?? null);
      } else setError(result.message);
    });
  }

  const edit = (change: (p: SetupProposal) => SetupProposal) => setProposal((p) => (p ? change(p) : p));
  const flag = (list: Exclude<keyof Kept, "pipeline">, index: number, value: boolean) =>
    setKept((k) => (k ? { ...k, [list]: k[list].map((v, i) => (i === index ? value : v)) } : k));
  const setAt = <T,>(items: T[], index: number, value: T) => items.map((item, i) => (i === index ? value : item));
  const anyKept = kept !== null && proposal !== null && (proposal.template !== null || kept.pipeline || Object.entries(kept).some(([k, v]) => k !== "pipeline" && (v as boolean[]).some(Boolean)));

  return (
    <section aria-labelledby="ai-setup-title" className="space-y-3 rounded-md border border-line p-3">
      <h3 id="ai-setup-title" className="flex items-center gap-2 font-semibold">
        <BoltIcon aria-hidden="true" className="size-4" />
        {AI_SETUP_TEXTS.title}
      </h3>
      <p className="text-sm text-ink-soft">{AI_SETUP_TEXTS.intro}</p>
      <div>
        <TextareaField
          label={AI_SETUP_TEXTS.label}
          rows={4}
          maxLength={SETUP_MAX.description}
          placeholder={AI_SETUP_TEXTS.placeholder}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        <DictationHint className="mt-1" />
      </div>
      <Button variant="secondary" size="sm" onClick={suggest} loading={pending} disabled={pending || saving || description.trim().length < 10}>
        {pending ? AI_SETUP_TEXTS.pending : AI_SETUP_TEXTS.button}
      </Button>
      <FormError message={error} />
      <FormNotice message={notice} />

      {proposal && kept ? (
        <div aria-live="polite" className="space-y-4 border-t border-line pt-3">
          <p>
            <Badge tone="accent">{AI_SETUP_TEXTS.note}</Badge>
          </p>
          {dropped.length > 0 ? (
            <div className="text-sm text-ink-soft">
              <p className="font-medium">{AI_SETUP_TEXTS.droppedTitle}</p>
              <ul className="mt-1 list-disc space-y-0.5 ps-5">
                {dropped.slice(0, 20).map((d, i) => (
                  <li key={i} className="break-words">{`${d.item} (${d.reason})`}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <SelectField label={AI_SETUP_TEXTS.template} value={proposal.template ?? ""} onChange={(event) => edit((p) => ({ ...p, template: event.target.value || null }))}>
            <option value="">{AI_SETUP_TEXTS.templateNone}</option>
            {templates.map((t) => (
              <option key={t.key} value={t.key}>
                {t.title}
              </option>
            ))}
          </SelectField>

          {proposal.pipeline ? (
            <Group title={AI_SETUP_TEXTS.pipeline}>
              <Checkbox label={proposal.pipeline.name} checked={kept.pipeline} onChange={(event) => setKept({ ...kept, pipeline: event.target.checked })} />
              {kept.pipeline ? (
                <div className="space-y-2 ps-8">
                  <TextField label="שם התהליך" maxLength={80} value={proposal.pipeline.name} onChange={(event) => edit((p) => ({ ...p, pipeline: p.pipeline && { ...p.pipeline, name: event.target.value } }))} />
                  {proposal.pipeline.stages.map((stage, i) => (
                    <TextField
                      key={i}
                      label={`${AI_SETUP_TEXTS.stage(i + 1)} (${SETUP_STAGE_KIND_LABELS[stage.kind]})`}
                      maxLength={80}
                      value={stage.name}
                      onChange={(event) =>
                        edit((p) => ({ ...p, pipeline: p.pipeline && { ...p.pipeline, stages: setAt(p.pipeline.stages, i, { ...stage, name: event.target.value }) } }))
                      }
                    />
                  ))}
                </div>
              ) : null}
            </Group>
          ) : null}

          {(["statuses", "sources"] as const).map((list) =>
            proposal[list].length > 0 ? (
              <Group key={list} title={AI_SETUP_TEXTS[list]}>
                {proposal[list].map((name, i) => (
                  <Item key={i} label={name} checked={kept[list][i]} onToggle={(v) => flag(list, i, v)}>
                    <TextField label="שם" maxLength={60} value={name} onChange={(event) => edit((p) => ({ ...p, [list]: setAt(p[list], i, event.target.value) }))} />
                  </Item>
                ))}
              </Group>
            ) : null,
          )}

          {proposal.fields.length > 0 ? (
            <Group title={AI_SETUP_TEXTS.fields}>
              {proposal.fields.map((field, i) => (
                <Item
                  key={i}
                  label={`${field.label} (${SETUP_OBJECT_LABELS[field.object_type]}, ${SETUP_FIELD_TYPE_LABELS[field.field_type]})`}
                  checked={kept.fields[i]}
                  onToggle={(v) => flag("fields", i, v)}
                >
                  <TextField label="שם השדה" maxLength={80} value={field.label} onChange={(event) => edit((p) => ({ ...p, fields: setAt(p.fields, i, { ...field, label: event.target.value }) }))} />
                  {field.options.length > 0 ? (
                    <TextareaField
                      label={AI_SETUP_TEXTS.option}
                      rows={3}
                      value={field.options.join("\n")}
                      onChange={(event) => edit((p) => ({ ...p, fields: setAt(p.fields, i, { ...field, options: event.target.value.split("\n") }) }))}
                    />
                  ) : null}
                </Item>
              ))}
            </Group>
          ) : null}

          {proposal.automations.length > 0 ? (
            <Group title={AI_SETUP_TEXTS.automations}>
              {proposal.automations.map((automation, i) => (
                <Item key={i} label={automation.name} checked={kept.automations[i]} onToggle={(v) => flag("automations", i, v)}>
                  <TextField label="שם" maxLength={80} value={automation.name} onChange={(event) => edit((p) => ({ ...p, automations: setAt(p.automations, i, { ...automation, name: event.target.value }) }))} />
                  <TextField
                    label={automation.action.type === "notify" ? "נוסח ההתראה" : "כותרת המשימה"}
                    maxLength={200}
                    value={automation.action.title}
                    onChange={(event) => edit((p) => ({ ...p, automations: setAt(p.automations, i, { ...automation, action: { ...automation.action, title: event.target.value } }) }))}
                  />
                </Item>
              ))}
            </Group>
          ) : null}

          {proposal.messages.length > 0 ? (
            <Group title={AI_SETUP_TEXTS.messages}>
              {proposal.messages.map((message, i) => (
                <Item key={i} label={`${message.name} (${SETUP_CHANNEL_LABELS[message.channel]})`} checked={kept.messages[i]} onToggle={(v) => flag("messages", i, v)}>
                  <TextField label="שם התבנית" maxLength={80} value={message.name} onChange={(event) => edit((p) => ({ ...p, messages: setAt(p.messages, i, { ...message, name: event.target.value }) }))} />
                  {message.subject !== null ? (
                    <TextField label={AI_SETUP_TEXTS.subject} maxLength={150} value={message.subject} onChange={(event) => edit((p) => ({ ...p, messages: setAt(p.messages, i, { ...message, subject: event.target.value }) }))} />
                  ) : null}
                  <TextareaField label={AI_SETUP_TEXTS.body} rows={3} maxLength={1000} value={message.body} onChange={(event) => edit((p) => ({ ...p, messages: setAt(p.messages, i, { ...message, body: event.target.value }) }))} />
                </Item>
              ))}
            </Group>
          ) : null}

          <Button size="sm" onClick={approve} loading={saving} disabled={saving || pending || !anyKept}>
            {saving ? AI_SETUP_TEXTS.approving : AI_SETUP_TEXTS.approve}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-1 text-md font-medium">{title}</legend>
      {children}
    </fieldset>
  );
}

function Item({ label, checked, onToggle, children }: { label: string; checked: boolean; onToggle: (value: boolean) => void; children: ReactNode }) {
  return (
    <div className="min-w-0 break-words">
      <Checkbox label={label} checked={checked} onChange={(event) => onToggle(event.target.checked)} />
      {checked ? <div className="mt-2 space-y-2 ps-8">{children}</div> : null}
    </div>
  );
}
