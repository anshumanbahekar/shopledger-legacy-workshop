const assert = require('node:assert/strict');
const { test } = require('node:test');

const config = require('../config');
const invoice = require('../lib/invoice');
const reports = require('../lib/reports');

function mixedSlabOrder() {
  return {
    id: 1,
    status: 'completed',
    coupon: 'SAVE10',
    items: [
      { name: 'Rice', hsn: '1006', price: 500, qty: 2 },
      { name: 'Ghee', hsn: '0405', price: 500, qty: 1 },
      { name: 'Tea', hsn: '0902', price: 500, qty: 1 },
    ],
    subtotal: 2000,
    discount: 150,
    tax: 185,
    total: 2035,
  };
}

test('invoice resolves the HSN GST slab for an order line without an explicit rate', () => {
  const { rows, tax, total } = invoice.computeInvoiceFigures({
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
  });

  assert.deepEqual(
    { rate: rows[0].gstPercent, lineTax: rows[0].lineTax, tax, total },
    { rate: 5, lineTax: 5, tax: 5, total: 105 },
  );
});

test('invoice accepts both whole percentage and decimal GST rates', () => {
  const { rows, tax, total } = invoice.computeInvoiceFigures({
    items: [
      { name: 'Whole percentage', price: 100, qty: 1, gstRate: 12 },
      { name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.12 },
    ],
  });

  assert.deepEqual(
    { rates: rows.map(row => row.gstPercent), lineTaxes: rows.map(row => row.lineTax), tax, total },
    { rates: [12, 12], lineTaxes: [12, 12], tax: 24, total: 224 },
  );
});

test('invoice honors the SAVE10 cap and taxes the discounted amount', () => {
  const { subtotal, discount, tax, total } = invoice.computeInvoiceFigures({
    items: [{ name: 'Tea', hsn: '0902', price: 2000, qty: 1 }],
    coupon: 'SAVE10',
    subtotal: 2000,
    discount: 150,
    tax: 333,
    total: 2183,
  });

  // ₹2,000 minus ₹150 leaves ₹1,850 taxable at 18%.
  assert.deepEqual({ subtotal, discount, tax, total }, {
    subtotal: 2000, discount: 150, tax: 333, total: 2183,
  });
});

test('invoice allocates the discount before applying each GST slab', () => {
  const { rows, tax, cgst, sgst, total } = invoice.computeInvoiceFigures(mixedSlabOrder());

  // Post-discount taxable values are ₹925, ₹462.50, and ₹462.50.
  assert.deepEqual({
    rates: rows.map(row => row.gstPercent),
    lineTaxes: rows.map(row => row.lineTax),
    tax, cgst, sgst, total,
  }, {
    rates: [5, 12, 18],
    lineTaxes: [46.25, 55.50, 83.25],
    tax: 185, cgst: 92.50, sgst: 92.50, total: 2035,
  });
});

test('invoice GST total sums rounded line taxes and splits the odd paise', () => {
  const items = Array.from({ length: 3 }, () => ({ price: 0.10, qty: 1, gstRate: 5 }));
  const { rows, tax, cgst, sgst, total } = invoice.computeInvoiceFigures({
    items, subtotal: 0.30, discount: 0, tax: 0.03, total: 0.33,
  });

  assert.deepEqual(
    { lineTaxes: rows.map(row => row.lineTax), tax, cgst, sgst, total },
    { lineTaxes: [0.01, 0.01, 0.01], tax: 0.03, cgst: 0.02, sgst: 0.01, total: 0.33 },
  );
});

test('reconciliation matches the stored GST and grand total of a mixed-slab order', () => {
  const { totalChecked, mismatchCount, totalDelta, rows } =
    reports.getGstReconciliation({ orders: [mixedSlabOrder()] });
  const { invoiceTax, invoiceTotal, delta, matched } = rows[0];

  assert.deepEqual(
    { totalChecked, mismatchCount, totalDelta, invoiceTax, invoiceTotal, delta, matched },
    { totalChecked: 1, mismatchCount: 0, totalDelta: 0, invoiceTax: 185, invoiceTotal: 2035, delta: 0, matched: true },
  );
});

test('invoice skips below-minimum and expired coupons', () => {
  const belowMinimum = invoice.computeInvoiceFigures({
    items: [{ hsn: '0902', price: 400, qty: 1 }],
    coupon: 'SAVE10',
  });
  const expired = invoice.computeInvoiceFigures({
    items: [{ hsn: '0902', price: 2000, qty: 1 }],
    coupon: 'DIWALI20',
  });

  assert.deepEqual([belowMinimum.discount, belowMinimum.tax, belowMinimum.total], [0, 72, 472]);
  assert.deepEqual([expired.discount, expired.tax, expired.total], [0, 360, 2360]);
});

test('reconciliation and the invoice still flag a grand total mismatch', () => {
  const order = { ...mixedSlabOrder(), total: 2034.99 };
  const { mismatchCount, totalDelta } = reports.getGstReconciliation({ orders: [order] });

  assert.deepEqual({ mismatchCount, totalDelta }, { mismatchCount: 1, totalDelta: 0.01 });
  assert.match(invoice.render(order), /Invoice computed total \(₹2035\.00\).*recorded total \(₹2034\.99\) by \+₹0\.01/);
});

function historicalOrder() {
  return {
    id: 10,
    coupon: 'SAVE10',
    items: [{ name: 'Rice', hsn: '1006', price: 1000, qty: 1 }],
    subtotal: 1000,
    discount: 100,
    tax: 45,
    total: 945,
  };
}

function assertPrintedAmounts(html, { subtotal, discount, tax, total }) {
  assert.ok(html.includes('Gross Subtotal</td><td class="r">₹' + subtotal.toFixed(2)));
  assert.ok(html.includes('(Total GST)</td><td class="r">₹' + tax.toFixed(2)));
  assert.ok(html.includes('Invoice Total</td><td class="r">₹' + total.toFixed(2)));
  if (discount) {
    assert.ok(html.includes('>-₹' + discount.toFixed(2) + '</td>'));
  } else {
    assert.doesNotMatch(html, /<td>Coupon Discount/);
  }
}

test('a changed HSN slab cannot rewrite the billed total or GST on a printed invoice', (t) => {
  const order = historicalOrder();
  const slabs = config.tax.hsnSlabs;
  const originalRate = slabs['1006'];
  t.after(() => { slabs['1006'] = originalRate; });
  slabs['1006'] = 12;

  const { rows: [row], mismatchCount } = reports.getGstReconciliation({ orders: [order] });
  assert.deepEqual([row.invoiceTax, row.invoiceTotal, row.delta, mismatchCount], [108, 1008, 63, 1]);

  const html = invoice.render(order);
  assertPrintedAmounts(html, { subtotal: 1000, discount: 100, tax: 45, total: 945 });
  assert.match(html, /Historical line GST is unavailable/);
  assert.doesNotMatch(html, /class="r">12%|class="r">₹108\.00/);
});

test('disabling a coupon cannot remove the recorded discount or change the printed bill', (t) => {
  const order = historicalOrder();
  const coupon = config.coupons.SAVE10;
  const originalActive = coupon.active;
  t.after(() => { coupon.active = originalActive; });
  coupon.active = false;

  const { rows: [row], mismatchCount } = reports.getGstReconciliation({ orders: [order] });
  assert.deepEqual([row.invoiceDiscount, row.invoiceTax, row.invoiceTotal, mismatchCount], [0, 50, 1050, 1]);

  const html = invoice.render(order);
  assertPrintedAmounts(html, { subtotal: 1000, discount: 100, tax: 45, total: 945 });
  assert.match(html, /Historical line GST is unavailable/);
  assert.doesNotMatch(html, /class="r">5%|class="r">₹50\.00/);
});

test('a GST-only difference prints the recorded GST and withholds divergent line figures', () => {
  const html = invoice.render({ ...historicalOrder(), tax: 44.99 });
  assertPrintedAmounts(html, { subtotal: 1000, discount: 100, tax: 44.99, total: 945 });
  assert.match(html, /Invoice GST \(₹45\.00\) differs from Order Ledger recorded GST \(₹44\.99\)/);
  assert.match(html, /Historical line GST is unavailable/);
});

test('matching figures still label line GST as a current calculation', () => {
  const html = invoice.render(mixedSlabOrder());
  assertPrintedAmounts(html, { subtotal: 2000, discount: 150, tax: 185, total: 2035 });
  assert.match(html, /Line GST is recalculated using current pricing rules/);
  assert.match(html, /class="r">5%<\/td><td class="r">₹46\.25/);
  assert.match(html, /class="r">12%<\/td><td class="r">₹55\.50/);
  assert.match(html, /class="r">18%<\/td><td class="r">₹83\.25/);
});

test('empty and missing items calculate to zero without applying a flat coupon', () => {
  const empty = { subtotal: 0, discount: 0, tax: 0, cgst: 0, sgst: 0, total: 0, rows: [] };
  assert.deepEqual(invoice.computeInvoiceFigures({}), empty);
  assert.deepEqual(invoice.computeInvoiceFigures({ items: [], coupon: 'FLAT50' }), empty);
});

test('partial records keep their recorded zero tax without inventing missing billed amounts', () => {
  const html = invoice.render({
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    tax: 0,
  });

  assert.match(html, /Gross Subtotal<\/td><td class="r">Unavailable/);
  assert.match(html, /\(Total GST\)<\/td><td class="r">₹0\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">Unavailable/);
  assert.match(html, /Some billed amounts were not recorded/);
  assert.match(html, /Historical line GST is unavailable/);
});

test('offsetting HSN changes keep the original aggregate and label changed line GST as recalculated', (t) => {
  const slabs = config.tax.hsnSlabs;
  const riceRate = slabs['1006'];
  const gheeRate = slabs['0405'];
  t.after(() => {
    slabs['1006'] = riceRate;
    slabs['0405'] = gheeRate;
  });
  slabs['1006'] = gheeRate;
  slabs['0405'] = riceRate;

  const order = {
    id: 11,
    items: [{ hsn: '1006', price: 100, qty: 1 }, { hsn: '0405', price: 100, qty: 1 }],
    subtotal: 200,
    discount: 0,
    tax: 17,
    total: 217,
  };
  const html = invoice.render(order);

  assertPrintedAmounts(html, { subtotal: 200, discount: 0, tax: 17, total: 217 });
  assert.match(html, /The original line breakdown was not recorded/);
  assert.match(html, /class="r">12%<\/td><td class="r">₹12\.00/);
  assert.match(html, /class="r">5%<\/td><td class="r">₹5\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});
