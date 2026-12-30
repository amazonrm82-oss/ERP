"use client";

import { useState, type DragEvent } from "react";

import { Button, IconButton } from "@/components/ui/button";
import { TextareaField, TextField } from "@/components/ui/field";
import { GripIcon, PlusIcon, TrashIcon } from "@/components/ui/icons";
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
  moveToGap,
  type EmailBlock,
  type EmailBlockType,
} from "../email-blocks";

const TYPES: EmailBlockType[] = ["heading", "text", "button", "divider"];

const DRAG_HANDLE_LABEL = "גרירה לשינוי הסדר";

/**
 * CMP-05: the block editor of a marketing email template. The blocks travel in the hidden field `email_blocks` and their text
 * is the template's `body` (the database checks both; the server builds the body from the blocks again).
 * Order: the up / down buttons (keyboard, touch, screen reader) and, on a computer, dragging a block by its handle. Dragging is
 * an addition only: it ends in the same `onChange` as the buttons, and where the browser cannot drag the buttons still work.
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
  // drag and drop: the block being dragged and the gap it would land in (0 = before the first block)
  const [dragged, setDragged] = useState<number | null>(null);
  const [gap, setGap] = useState<number | null>(null);
  const endDrag = () => {
    setDragged(null);
    setGap(null);
  };
  const overBlock = (event: DragEvent<HTMLLIElement>, index: number) => {
    if (dragged === null) return;
    event.preventDefault();
    try {
      event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      setGap(event.clientY < rect.top + rect.height / 2 ? index : index + 1);
    } catch {
      setGap(index);
    }
  };
  const drop = (event: DragEvent<HTMLLIElement>) => {
    if (dragged === null) return;
    event.preventDefault();
    const from = dragged;
    const to = gap;
    endDrag();
    if (to === null || to === from || to === from + 1) return;
    onChange(moveToGap(blocks, from, to));
  };
  return (
    <fieldset className="space-y-3">
      <legend className="text-md font-medium text-ink">בלוקים</legend>
      <input type="hidden" name="email_blocks" value={JSON.stringify(blocks)} />
      <input type="hidden" name="body" value={emailBlocksText(blocks)} />
      {blocks.length === 0 ? <p className="text-sm text-ink-soft">עוד אין בלוקים. הוסיפו כותרת, טקסט או כפתור.</p> : null}
      <ol
        className="space-y-3"
        onDragLeave={(event) => {
          // the pointer left the list: no drop line until it comes back
          const next = event.relatedTarget;
          if (!(next instanceof Node) || !event.currentTarget.contains(next)) setGap(null);
        }}
      >
        {blocks.map((block, index) => (
          <li
            key={index}
            className={`relative rounded-md border border-line p-3 ${dragged === index ? "opacity-60" : ""}`}
            onDragOver={(event) => overBlock(event, index)}
            onDrop={drop}
          >
            {dragged !== null && gap === index ? <span aria-hidden="true" className="absolute inset-x-0 -top-2 h-1 rounded-full bg-accent" /> : null}
            {dragged !== null && gap === blocks.length && index === blocks.length - 1 ? (
              <span aria-hidden="true" className="absolute inset-x-0 -bottom-2 h-1 rounded-full bg-accent" />
            ) : null}
            <div className="mb-2 flex items-center gap-2">
              {blocks.length > 1 ? (
                <span
                  aria-hidden="true"
                  title={DRAG_HANDLE_LABEL}
                  draggable
                  className="flex size-8 cursor-grab items-center justify-center rounded-md text-ink-soft hover:bg-canvas active:cursor-grabbing pointer-coarse:hidden"
                  onDragStart={(event) => {
                    try {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", "");
                      const item = event.currentTarget.closest("li");
                      if (item) event.dataTransfer.setDragImage(item, 16, 16);
                    } catch {
                      // the browser keeps its own drag picture
                    }
                    setDragged(index);
                  }}
                  onDragEnd={endDrag}
                >
                  <GripIcon className="size-4.5" />
                </span>
              ) : null}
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

