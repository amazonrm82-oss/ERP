import { describe, expect, it } from "vitest";

import { allDelivered, nextStatuses, quantitiesLeft, shownTrackingUrl, TRACKING_NUMBER_PATTERN, type OrderDelivery } from "@/features/order-deliveries/model";

const delivery = (id: string, status: OrderDelivery["status"], lines: [string, number][]): OrderDelivery => ({
  id,
  seq: 1,
  numberDisplay: null,
  status,
  carrier: null,
  trackingNumber: null,
  trackingUrl: null,
  shippedAt: null,
  deliveredAt: null,
  lines: lines.map(([orderLineId, quantity], i) => ({ id: `${id}-${i}`, orderLineId, quantity })),
});

// ORD-07: what is left to deliver, and whether everything arrived
describe("order deliveries (ORD-07)", () => {
  const items = [
    { id: "a", kind: "item", quantity: 5 },
    { id: "g", kind: "group", quantity: 1 },
    { id: "b", kind: "item", quantity: 1.5 },
  ];
  it("left = quantity less deliveries that are not cancelled; groups are not items", () => {
    const left = quantitiesLeft(items, [delivery("1", "shipped", [["a", 2]]), delivery("2", "cancelled", [["a", 3]]), delivery("3", "pending", [["b", 0.5]])]);
    expect([...left.entries()]).toEqual([
      ["a", 3],
      ["b", 1],
    ]);
  });
  it("all delivered only when delivered deliveries cover every item", () => {
    expect(allDelivered(items, [delivery("1", "delivered", [["a", 5], ["b", 1.5]])])).toBe(true);
    expect(allDelivered(items, [delivery("1", "shipped", [["a", 5], ["b", 1.5]])])).toBe(false);
  });
  it("tracking: https links only; the number's characters as the database's check", () => {
    expect(shownTrackingUrl("https://track.example.com/x")).toBe("https://track.example.com/x");
    expect(shownTrackingUrl("javascript:alert(1)")).toBeNull();
    expect(shownTrackingUrl("http://x.example")).toBeNull();
    expect(TRACKING_NUMBER_PATTERN.test("RR123456789IL")).toBe(true);
    expect(TRACKING_NUMBER_PATTERN.test("<b>")).toBe(false);
  });
  it("a delivery that left is never offered preparation again (review 1)", () => {
    expect(nextStatuses("pending")).toContain("pending");
    expect(nextStatuses("shipped")).not.toContain("pending");
    expect(nextStatuses("cancelled")).toEqual(["cancelled"]);
  });
});
