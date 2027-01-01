"use client";

import { useState, type ReactNode } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

import { DO_NOT_CALL_CONFIRM_TEXT, DO_NOT_CALL_CONFIRM_TITLE, DO_NOT_CALL_LABEL } from "../model";

type Props = {
  tel: string;
  // CNS-12: the record's phone is marked "אל תתקשר": ask before dialling
  doNotCall?: boolean;
  className: string;
  children: ReactNode;
  ariaLabel?: string;
  title?: string;
  // after the dialler opened (the call-log window, the lead panel's "התקשרתי")
  onDialled?: () => void;
};

/**
 * CNS-12: a call link. A number marked "אל תתקשר" never dials at one tap: the button asks first, and only "להתקשר בכל
 * זאת" (a real tel: link) dials. Safer than hiding the button, because a call the person asked for is still possible,
 * and the same on every screen.
 */
export function DialLink({ tel, doNotCall = false, className, children, ariaLabel, title, onDialled }: Props) {
  const [open, setOpen] = useState(false);
  if (!doNotCall) {
    return (
      <a href={tel} className={className} aria-label={ariaLabel} title={title} onClick={onDialled}>
        {children}
      </a>
    );
  }
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel ? `${ariaLabel} (${DO_NOT_CALL_LABEL})` : undefined}
        title={DO_NOT_CALL_CONFIRM_TITLE}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {children}
        <span className="rounded-full bg-danger-soft px-1.5 text-caption font-medium text-danger">{DO_NOT_CALL_LABEL}</span>
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={DO_NOT_CALL_CONFIRM_TITLE}
        description={DO_NOT_CALL_CONFIRM_TEXT}
        footer={
          <>
            <Button variant="secondary" autoFocus onClick={() => setOpen(false)}>
              ביטול
            </Button>
            <a
              href={tel}
              className={buttonClasses("danger", "md")}
              onClick={() => {
                setOpen(false);
                onDialled?.();
              }}
            >
              להתקשר בכל זאת
            </a>
          </>
        }
      />
    </>
  );
}
