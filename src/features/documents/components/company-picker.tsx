"use client";

import { useCallback } from "react";

import { SearchPicker, type SearchPickerChoice } from "@/components/ui/search-picker";

import { searchDocumentCompaniesAction } from "../picker-actions";

type Props = {
  orgId: string;
  name: string;
  label: string;
  initial: SearchPickerChoice;
  onChange?: (choice: SearchPickerChoice) => void;
  className?: string;
};

/** Pick a company by name, searched on the server with the user's session (SearchPicker, never a capped list). */
export function CompanyPicker({ orgId, ...props }: Props) {
  const search = useCallback((query: string) => searchDocumentCompaniesAction(orgId, query), [orgId]);
  return <SearchPicker {...props} search={search} placeholder="הקלידו שם חברה" />;
}
