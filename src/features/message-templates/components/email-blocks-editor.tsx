"use client";

import { Button, IconButton } from "@/components/ui/button";
import { TextareaField, TextField } from "@/components/ui/field";
import { PlusIcon, TrashIcon } from "@/components/ui/icons";
import { ReorderButtons } from "@/components/ui/reorder-buttons";

import {
  blankBlock,
  EMAIL_BLOCK_HEADING_MAX,
  EMAIL_BLOCK_LABEL_MAX,
  EMAIL_BLOCK_LABELS,
  EMAIL_BLOCK_TEXT_MAX,
  EMAIL_BLOCK_URL_MAX,
  EMAIL_BLOCKS_MAX,
  emailBlocksText,
  type EmailBlock,
  type EmailBlockType,
} from "../email-blocks";

const TYPES: EmailBlockType[] = ["heading", "text", "button", "divider"];

/**
 * CMP-05: the block editor of a marketing email template. The blocks travel in the hidden field `email_blocks` and their text
 * is the template's `body` (the database checks both; the server builds the body from the blocks again).
 */
export function EmailBlocksEditor({ blocks, onChange }: { blocks: EmailBlock[]; onChange: (blocks: EmailBlock[]) => void }) {
  const update = (index: number, block: EmailBlock) => onChange(blocks.map((b, i) => (i === index ? block : b)));
  const remove = (index: number) => onChange(blocks.filter((_, i) => i !== index));
  const move = (index: number, by: number) => {
    const to = index + by;
    if (to < 0 || to >= blocks.length) return;
    const next = [...blocks];
    [next[index], next[to]] = [next[to], next[index]];
    onChange(next);
  };
  return (
    <fieldset className="space-y-3">
      <legend className="text-md font-medium text-ink">בלוקים</legend>
      <input type="hidden" name="email_blocks" value={JSON.stringify(blocks)} />
      <input type="hidden" name="body" value={emailBlocksText(blocks)} />
      {blocks.length === 0 ? <p className="text-sm text-ink-soft">עוד אין בלוקים. הוסיפו כותרת, טקסט או כפתור.</p> : null}
      <ol className="space-y-3">
        {blocks.map((block, index) => (
          <li key={index} className="rounded-md border border-line p-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="flex-1 text-md font-medium text-ink">
                {index + 1}. {EMAIL_BLOCK_LABELS[block.type]}
              </span>
              <ReorderButtons name={`בלוק ${index + 1}`} onMove={(by) => move(index, by)} first={index === 0} last={index === blocks.length - 1} />
              <IconButton label={`הסרת בלוק ${index + 1}`} icon={<TrashIcon className="size-4.5" />} onClick={() => remove(index)} />
            </div>
            <BlockFields block={block} index={index} onChange={(b) => update(index, b)} />
          </li>
        ))}
      </ol>
      {blocks.length < EMAIL_BLOCKS_MAX ? (
        <div className="flex flex-wrap gap-2">
          {TYPES.map((type) => (
            <Button key={type} variant="secondary" size="sm" onClick={() => onChange([...blocks, blankBlock(type)])}>
              <PlusIcon className="size-4" aria-hidden="true" />
              {EMAIL_BLOCK_LABELS[type]}
            </Button>
          ))}
        </div>
      ) : null}
      <p className="text-sm text-ink-soft">
        אפשר להשתמש בשדות כמו {"{שם פרטי}"} בכותרת ובטקסט. כפתור מוביל לכתובת https בלבד, בלי שדות. המערכת מוסיפה לבד &quot;פרסומת&quot;, את פרטי העסק ושורת הסרה.
      </p>
    </fieldset>
  );
}

function BlockFields({ block, index, onChange }: { block: EmailBlock; index: number; onChange: (block: EmailBlock) => void }) {
  switch (block.type) {
    case "heading":
      return (
        <TextField
          label={`כותרת ${index + 1}`}
          value={block.text}
          maxLength={EMAIL_BLOCK_HEADING_MAX}
          autoComplete="off"
          onChange={(event) => onChange({ type: "heading", text: event.target.value.replace(/[\r\n]+/g, " ") })}
        />
      );
    case "text":
      return (
        <TextareaField
          label={`טקסט ${index + 1}`}
          rows={4}
          value={block.text}
          maxLength={EMAIL_BLOCK_TEXT_MAX}
          onChange={(event) => onChange({ type: "text", text: event.target.value.replace(/\r\n?/g, "\n") })}
        />
      );
    case "button":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={`תווית כפתור ${index + 1}`}
            value={block.label}
            maxLength={EMAIL_BLOCK_LABEL_MAX}
            autoComplete="off"
            onChange={(event) => onChange({ ...block, label: event.target.value.replace(/[\r\n]+/g, " ") })}
          />
          <TextField
            label={`קישור כפתור ${index + 1}`}
            dir="ltr"
            inputMode="url"
            value={block.url}
            maxLength={EMAIL_BLOCK_URL_MAX}
            autoComplete="off"
            onChange={(event) => onChange({ ...block, url: event.target.value.trim() })}
          />
        </div>
      );
    case "divider":
      return <hr className="border-line" />;
  }
}

