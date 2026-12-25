import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/format";

import { PARTIAL_MONEY_TEXT, PARTIAL_MONEY_TITLE } from "../money-columns";

/** PAY-03 / BAL-02: a list cell of money; "חלקי" (no figure) when the person does not read every row of the customer. */
export function MoneyCellView({ value, danger = false }: { value: number | "partial" | undefined; danger?: boolean }) {
  if (value === undefined) return null;
  if (value === "partial") {
    return (
      <span title={PARTIAL_MONEY_TITLE} className="text-ink-soft">
        {PARTIAL_MONEY_TEXT}
        <span className="sr-only">: {PARTIAL_MONEY_TITLE}</span>
      </span>
    );
  }
  return <span className={cn("tabular-nums", danger && value > 0 && "text-danger")}>{formatMoney(value)}</span>;
}
