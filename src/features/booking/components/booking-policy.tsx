import type { BookingPolicy } from "../public";

type Texts = {
  policyTitle: string;
  policyLate: (hours: number, what: string) => string;
  policyNoShow: (what: string) => string;
  policyEntry: string;
  policyFee: (amount: string) => string;
};

/** PKG-04: the business's cancellation policy on the booking page and the personal page (customer language). */
export function BookingPolicyNote({ policy, texts, money }: { policy: BookingPolicy; texts: Texts; money: (agorot: number) => string }) {
  const what = (a: BookingPolicy["lateCancel"]) => (a === "use_entry" ? texts.policyEntry : a === "fee" ? texts.policyFee(money(policy.feeAgorot ?? 0)) : null);
  const late = what(policy.lateCancel);
  const noShow = what(policy.noShow);
  return (
    <section aria-labelledby="booking-policy" className="mt-4 space-y-1 rounded-lg border border-line bg-surface p-4 text-md">
      <h2 id="booking-policy" className="font-semibold">
        {texts.policyTitle}
      </h2>
      {late ? <p>{texts.policyLate(policy.lateHours, late)}</p> : null}
      {noShow ? <p>{texts.policyNoShow(noShow)}</p> : null}
    </section>
  );
}
