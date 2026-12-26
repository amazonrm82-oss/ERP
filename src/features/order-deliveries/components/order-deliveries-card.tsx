"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { formatDate, formatNumber, zoneDate } from "@/lib/format";

import { addDeliveryAction, deleteDeliveryAction, updateDeliveryAction } from "../actions";
import { allDelivered, CARRIER_MAX, DELIVERY_STATUS_LABELS, nextStatuses, quantitiesLeft, shownTrackingUrl, TRACKING_URL_MAX, type DeliveryStatus, type OrderDelivery } from "../model";
import { deliveryNotePath } from "../paths";

type Item = { id: string; kind: string; name: string; quantity: number; unitName: string | null };

type Props = {
  orgId: string;
  orderId: string;
  items: Item[];
  deliveries: OrderDelivery[];
  // a numbered order that is not cancelled, the person may edit it, and the plan holds `order_delivery`
  canEdit: boolean;
  // the person may edit the order, which is numbered (also cancelled, or the plan lost the key): a delivery may still be
  // cancelled, and a pending one deleted
  canCancel: boolean;
  timeZone: string;
};

const TONES: Record<DeliveryStatus, "neutral" | "success" | "warning" | "danger"> = {
  pending: "neutral",
  shipped: "warning",
  delivered: "success",
  returned: "danger",
  cancelled: "neutral",
};

/** ORD-07: the order's deliveries, each with its delivery note, status and tracking; a new delivery picks what it holds. */
export function OrderDeliveriesCard({ orgId, orderId, items, deliveries, canEdit, canCancel, timeZone }: Props) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const left = useMemo(() => quantitiesLeft(items, deliveries), [items, deliveries]);
  const lineOf = new Map(items.map((item) => [item.id, item]));
  const done = allDelivered(items, deliveries);

  function run(task: () => Promise<{ ok: boolean; message?: string }>) {
    setError(null);
    start(async () => {
      const result = await task();
      if (!result.ok) setError(result.message ?? null);
    });
  }

  return (
    <Card aria-labelledby="order-deliveries-title">
      <CardHeader
        id="order-deliveries-title"
        title="משלוחים"
        action={
          canEdit && !adding && [...left.values()].some((value) => value > 0) ? (
            <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
              משלוח חדש
            </Button>
          ) : null
        }
      />
      <CardBody className="space-y-4">
        {deliveries.length === 0 && !adding ? <p className="text-sm text-ink-soft">אין עדיין משלוחים בהזמנה.</p> : null}
        {done ? <p className="text-sm text-ink-soft">כל הפריטים נמסרו. אפשר לסמן את ההזמנה כ&quot;סופקה&quot;.</p> : null}
        <ul className="space-y-3">
          {deliveries.map((delivery) => (
            <DeliveryRow
              key={delivery.id}
              orgId={orgId}
              orderId={orderId}
              delivery={delivery}
              lineOf={lineOf}
              canEdit={canEdit}
              canCancel={canCancel}
              timeZone={timeZone}
              busy={pending}
              onUpdate={(patch) => run(() => updateDeliveryAction(orgId, orderId, delivery.id, patch))}
            />
          ))}
        </ul>
        {adding ? (
          <NewDeliveryForm
            items={items.filter((item) => item.kind === "item" && (left.get(item.id) ?? 0) > 0)}
            left={left}
            busy={pending}
            onCancel={() => setAdding(false)}
            onSave={(input) =>
              run(async () => {
                const result = await addDeliveryAction(orgId, orderId, input);
                if (result.ok) setAdding(false);
                return result;
              })
            }
          />
        ) : null}
        <FormError message={error} />
      </CardBody>
    </Card>
  );
}

function DeliveryRow({
  orgId,
  orderId,
  delivery,
  lineOf,
  canEdit,
  canCancel,
  timeZone,
  busy,
  onUpdate,
}: {
  orgId: string;
  orderId: string;
  delivery: OrderDelivery;
  lineOf: Map<string, Item>;
  canEdit: boolean;
  canCancel: boolean;
  timeZone: string;
  busy: boolean;
  onUpdate: (patch: Record<string, unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [carrier, setCarrier] = useState(delivery.carrier ?? "");
  const [number, setNumber] = useState(delivery.trackingNumber ?? "");
  const [url, setUrl] = useState(delivery.trackingUrl ?? "");
  const link = shownTrackingUrl(delivery.trackingUrl);
  const open = delivery.status !== "cancelled";
  return (
    <li className="space-y-2 rounded-md border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          תעודת משלוח <bdi dir="ltr">{delivery.numberDisplay ?? delivery.seq}</bdi>
          <Badge className="ms-2" tone={TONES[delivery.status]}>
            {DELIVERY_STATUS_LABELS[delivery.status]}
          </Badge>
        </p>
        <Link href={deliveryNotePath(orgId, orderId, delivery.id)} className="text-accent-strong underline">
          תעודת המשלוח
        </Link>
      </div>
      {delivery.lines.length > 0 ? (
        <ul className="text-ink-soft">
          {delivery.lines.map((line) => (
            <li key={line.id}>
              <bdi>{lineOf.get(line.orderLineId)?.name ?? "פריט"}</bdi>: {formatNumber(line.quantity)}
              {lineOf.get(line.orderLineId)?.unitName ? ` ${lineOf.get(line.orderLineId)?.unitName}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-ink-soft">
        {delivery.carrier ? <bdi>{delivery.carrier}</bdi> : null}
        {delivery.trackingNumber ? (
          <>
            {delivery.carrier ? " · " : ""}מספר מעקב <bdi dir="ltr">{delivery.trackingNumber}</bdi>
          </>
        ) : null}
        {link ? (
          <>
            {" · "}
            <a href={link} target="_blank" rel="noopener noreferrer" className="text-accent-strong underline">
              מעקב משלוח<span className="sr-only"> (נפתח בחלון חדש)</span>
            </a>
          </>
        ) : null}
        {delivery.shippedAt ? ` · נשלח ${formatDate(zoneDate(new Date(delivery.shippedAt), timeZone))}` : ""}
        {delivery.deliveredAt ? ` · נמסר ${formatDate(zoneDate(new Date(delivery.deliveredAt), timeZone))}` : ""}
      </p>
      {canEdit && open ? (
        <div className="flex flex-wrap items-end gap-2">
          <SelectField
            label="מצב המשלוח"
            value={delivery.status}
            disabled={busy}
            onChange={(event) => onUpdate({ status: event.target.value })}
            className="max-w-48"
          >
            {nextStatuses(delivery.status).map((status) => (
              <option key={status} value={status}>
                {DELIVERY_STATUS_LABELS[status]}
              </option>
            ))}
          </SelectField>
          {editing ? null : (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              פרטי מעקב
            </Button>
          )}
          {delivery.status === "pending" ? (
            <ConfirmButton title="למחוק את המשלוח?" description="המשלוח עוד בהכנה, ולכן אפשר למחוק אותו." confirmLabel="מחיקה" action={() => deleteDeliveryAction(orgId, orderId, delivery.id)}>
              מחיקה
            </ConfirmButton>
          ) : null}
        </div>
      ) : null}
      {!canEdit && canCancel && open ? (
        <div className="flex flex-wrap items-end gap-2">
          <ConfirmButton title="לבטל את המשלוח?" description="משלוח שבוטל לא משתנה יותר." confirmLabel="ביטול המשלוח" action={() => updateDeliveryAction(orgId, orderId, delivery.id, { status: "cancelled" })}>
            ביטול המשלוח
          </ConfirmButton>
          {delivery.status === "pending" ? (
            <ConfirmButton title="למחוק את המשלוח?" description="המשלוח עוד בהכנה, ולכן אפשר למחוק אותו." confirmLabel="מחיקה" action={() => deleteDeliveryAction(orgId, orderId, delivery.id)}>
              מחיקה
            </ConfirmButton>
          ) : null}
        </div>
      ) : null}
      {editing ? (
        <form
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            onUpdate({ carrier, trackingNumber: number, trackingUrl: url });
            setEditing(false);
          }}
        >
          <TextField label="חברת משלוחים" maxLength={CARRIER_MAX} value={carrier} onChange={(event) => setCarrier(event.target.value)} />
          <TextField label="מספר מעקב" dir="ltr" maxLength={60} value={number} onChange={(event) => setNumber(event.target.value)} />
          <TextField label="קישור למעקב" dir="ltr" type="url" inputMode="url" maxLength={TRACKING_URL_MAX} hint="מתחיל ב-https://" value={url} onChange={(event) => setUrl(event.target.value)} />
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <Button type="submit" size="sm" disabled={busy}>
              שמירה
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              ביטול
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}

function NewDeliveryForm({
  items,
  left,
  busy,
  onCancel,
  onSave,
}: {
  items: Item[];
  left: Map<string, number>;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: { carrier: string; trackingNumber: string; trackingUrl: string; lines: { orderLineId: string; quantity: number }[] }) => void;
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(items.map((item) => [item.id, String(left.get(item.id) ?? 0)])));
  const [carrier, setCarrier] = useState("");
  const [number, setNumber] = useState("");
  const [url, setUrl] = useState("");
  const lines = items
    .map((item) => ({ orderLineId: item.id, quantity: Number((amounts[item.id] ?? "").replace(/,/g, "")) }))
    .filter((line) => Number.isFinite(line.quantity) && line.quantity > 0);
  return (
    <form
      className="space-y-3 rounded-md border border-line p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ carrier, trackingNumber: number, trackingUrl: url, lines });
      }}
    >
      <p className="font-medium">משלוח חדש</p>
      <p className="text-sm text-ink-soft">מה נכלל במשלוח? (0 = הפריט לא נכלל)</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((item) => (
          <TextField
            key={item.id}
            label={item.name}
            hint={`נשאר לספק: ${formatNumber(left.get(item.id) ?? 0)}${item.unitName ? ` ${item.unitName}` : ""}`}
            dir="ltr"
            inputMode="decimal"
            value={amounts[item.id] ?? ""}
            onChange={(event) => setAmounts((current) => ({ ...current, [item.id]: event.target.value }))}
          />
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label="חברת משלוחים" maxLength={CARRIER_MAX} value={carrier} onChange={(event) => setCarrier(event.target.value)} />
        <TextField label="מספר מעקב" dir="ltr" maxLength={60} value={number} onChange={(event) => setNumber(event.target.value)} />
        <TextField label="קישור למעקב" dir="ltr" type="url" inputMode="url" maxLength={TRACKING_URL_MAX} hint="מתחיל ב-https://" value={url} onChange={(event) => setUrl(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || lines.length === 0}>
          {busy ? "שומרים…" : "הוספת המשלוח"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          ביטול
        </Button>
      </div>
    </form>
  );
}
