"use client";

import { useId, useState, useTransition } from "react";

import { FormError } from "@/components/ui/feedback";
import { Select } from "@/components/ui/field";

import { moveProjectAction } from "../actions";

type Props = {
  orgId: string;
  projectId: string;
  projectName: string;
  stageId: string;
  stages: Array<{ id: string; name: string }>;
  disabled?: boolean;
};

/** PRJ-03: moves a project to another stage at once (the board's card and the project card). */
export function StageSelect({ orgId, projectId, projectName, stageId, stages, disabled }: Props) {
  const id = useId();
  const [value, setValue] = useState(stageId);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="sr-only">
        {`השלב של ${projectName}`}
      </label>
      <Select
        id={id}
        controlSize="sm"
        value={value}
        disabled={disabled || pending}
        onChange={(event) => {
          const next = event.target.value;
          const previous = value;
          setValue(next);
          setError(null);
          startTransition(async () => {
            const result = await moveProjectAction(orgId, projectId, next);
            if (!result.ok) {
              setValue(previous);
              setError(result.message);
            }
          });
        }}
      >
        {stages.map((stage) => (
          <option key={stage.id} value={stage.id}>
            {stage.name}
          </option>
        ))}
      </Select>
      <FormError message={error} />
    </div>
  );
}
