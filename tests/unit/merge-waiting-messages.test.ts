import { describe, expect, it } from "vitest";

import { mergedWaitingMessagesLine } from "@/features/activities/system-entries";

describe("the merged entry's line about cancelled waiting messages (RVW-209 ד)", () => {
  it("says nothing when nothing was cancelled or the count is not a whole number", () => {
    for (const n of [null, 0, -1, 1.5]) expect(mergedWaitingMessagesLine(n)).toBeNull();
  });
  it("names one message and several", () => {
    expect(mergedWaitingMessagesLine(1)).toBe("הודעה ממתינה אחת בוטלה במיזוג (לא נשלחה).");
    expect(mergedWaitingMessagesLine(3)).toBe("3 הודעות ממתינות בוטלו במיזוג (לא נשלחו).");
  });
});
