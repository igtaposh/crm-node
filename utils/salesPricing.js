export function decimal(value, maximum = 100000000) {
  const input = String(value);
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(input) || Number(input) > maximum) {
    throw Object.assign(
      new Error(
        "Enter a valid non-negative amount with up to two decimal places.",
      ),
      { status: 400 },
    );
  }
  const [whole, fraction = ""] = input.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

export function calculatePricing(days, pricing, pax) {
  const percentage = (amount, rate) =>
    (amount * decimal(rate, 100) + 5000n) / 10000n;
  // Each service is rounded to the nearest cent before adding it to the package.
  let services = 0n;
  for (const day of days) {
    for (const service of day.services) {
      const rate = decimal(service.rate);
      const quantity = decimal(service.quantity, 10000);
      services += (rate * quantity + 50n) / 100n;
    }
  }
  const packageCost = decimal(pricing.packageCost);
  const cost = services + packageCost;
  const markup =
    decimal(pricing.flatMarkup) + percentage(cost, pricing.markupPercent);
  const subtotal = cost + markup;
  const gst = percentage(subtotal, pricing.gst);
  const tcs = percentage(subtotal + (pricing.tcsOnGst ? gst : 0n), pricing.tcs);
  const total = subtotal + gst + tcs;
  if (total > 900000000000000n) {
    throw Object.assign(
      new Error("The quotation total exceeds the supported limit."),
      { status: 400 },
    );
  }
  const people = BigInt(pax);
  return {
    services: Number(services) / 100,
    packageCost: Number(packageCost) / 100,
    cost: Number(cost) / 100,
    markup: Number(markup) / 100,
    subtotal: Number(subtotal) / 100,
    gst: Number(gst) / 100,
    tcs: Number(tcs) / 100,
    total: Number(total) / 100,
    perPerson: Number((total + people / 2n) / people) / 100,
  };
}
