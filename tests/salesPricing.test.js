import assert from "node:assert/strict";
import test from "node:test";
import { calculatePricing, decimal } from "../utils/salesPricing.js";

const pricing = {
  packageCost: "99.70",
  flatMarkup: "10",
  markupPercent: "10",
  gst: "5",
  tcs: "2",
  tcsOnGst: true,
};
const days = [{ services: [{ rate: "0.10", quantity: "3" }] }];

test("adds package cost, both markups, and rounded taxes using minor units", () => {
  const totals = calculatePricing(days, pricing, 2);
  assert.equal(totals.services, 0.30);
  assert.equal(totals.cost, 100);
  assert.equal(totals.markup, 20);
  assert.equal(totals.gst, 6);
  assert.equal(totals.tcs, 2.52);
  assert.equal(totals.total, 128.52);
  assert.equal(totals.perPerson, 64.26);
});

test("applies the configured TCS base", () => {
  const totals = calculatePricing(days, { ...pricing, tcsOnGst: false }, 2);
  assert.equal(totals.tcs, 2.40);
  assert.equal(totals.total, 128.40);
});

test("rounds fractional service quantities to the nearest minor unit", () => {
  const totals = calculatePricing(
    [{ services: [{ rate: "0.05", quantity: "0.50" }] }],
    { packageCost: "0", flatMarkup: "0", markupPercent: "0", gst: "0", tcs: "0", tcsOnGst: false },
    2,
  );
  assert.equal(totals.services, 0.03);
  assert.equal(totals.perPerson, 0.02);
});

test("rejects negative values, excess precision, and tax rates over 100 percent", () => {
  for (const amount of ["-1", "1.001", "", "Infinity"]) {
    assert.throws(() => decimal(amount), { status: 400 });
  }
  assert.throws(() => calculatePricing(days, { ...pricing, gst: "100.01" }, 2), { status: 400 });
});
