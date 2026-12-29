import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";

/**
 * 1047 (owner): a whole screen that is not open to this person or not in the business's plan. One look everywhere: the
 * locked empty state inside a card, under the page's own header. The title says what (no access, not in the plan),
 * the description who may open it or what to do.
 */
export function LockedState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <Card>
      <EmptyState kind="locked" title={title} description={description} action={action} />
    </Card>
  );
}
