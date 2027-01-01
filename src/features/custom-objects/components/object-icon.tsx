import { BoardIcon, BoltIcon, BuildingIcon, CalendarIcon, CheckIcon, FormIcon, HomeIcon, OrderIcon, QuoteIcon, TagIcon, UsersIcon } from "@/components/ui/icons";

import type { CustomObjectIcon } from "../model";

const ICONS = {
  home: HomeIcon,
  building: BuildingIcon,
  calendar: CalendarIcon,
  tag: TagIcon,
  form: FormIcon,
  order: OrderIcon,
  quote: QuoteIcon,
  users: UsersIcon,
  bolt: BoltIcon,
  board: BoardIcon,
  check: CheckIcon,
} satisfies Record<CustomObjectIcon, unknown>;

/** FLD-13: a type's icon from the app's own set (a type without one shows the tag). */
export function ObjectIcon({ icon, className }: { icon: CustomObjectIcon | null; className?: string }) {
  const Icon = ICONS[icon ?? "tag"];
  return <Icon className={className} aria-hidden="true" />;
}
