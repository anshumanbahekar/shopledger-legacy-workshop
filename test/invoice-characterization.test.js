const assert = require('node:assert/strict');
const { test } = require('node:test');

const coupons = require('../lib/coupons');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');
const tax = require('../lib/tax');

const mixedCart = [
  { id: 1, name: 'Rice', hsn: '1006', price: 500, qty: 2 },
  { id: 2, name: 'Ghee', hsn: '0405', price: 500, qty: 1 },
  { id: 3, name: 'Tea', hsn: '0902', price: 500, qty: 1 },
];

function billedOrder(id, items, coupon = '') {
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  return { id, items, coupon, subtotal, discount, tax, total, status: 'completed' };
}

test('GST resolves the configured HSN slabs, accepts numeric rate overrides, and falls back to 18%', () => {
  assert.equal(tax.getRateForItem({ hsn: '1006' }), 0.05);
  assert.equal(tax.getRateForItem({ hsn: '0405' }), 0.12);
  assert.equal(tax.getRateForItem({ hsn: '0902' }), 0.18);
  assert.equal(tax.getRateForItem({ hsn: '9999' }), 0.18);
  assert.equal(tax.getRateForItem({}), 0.18);
  assert.equal(tax.getRateForItem({ hsn: '1006', gstRate: 12 }), 0.12);
  assert.equal(tax.getRateForItem({ hsn: '1006', gstRate: 0.12 }), 0.12);
});

test('SAVE10 normalizes its code, requires a ₹500 subtotal, and caps the discount at ₹150', () => {
  assert.equal(coupons.validate(' save10 ', 499.99).valid, false);
  assert.equal(coupons.calculateDiscount(499.99, 'SAVE10'), 0);
  const atMinimum = coupons.validate(' save10 ', 500);
  assert.equal(atMinimum.valid, true);
  assert.equal(atMinimum.code, 'SAVE10');
  assert.equal(atMinimum.discount, 50);
  assert.equal(coupons.calculateDiscount(1500, 'SAVE10'), 150);
  assert.equal(coupons.calculateDiscount(2000, 'SAVE10'), 150);
});

test('coupon discounts support flat amounts and round percentage discounts to paise', () => {
  assert.equal(coupons.calculateDiscount(299.99, 'FLAT50'), 0);
  assert.equal(coupons.calculateDiscount(300, 'FLAT50'), 50);
  assert.equal(coupons.calculateDiscount(10.10, 'WELCOME'), 0.51);
  assert.equal(coupons.calculateDiscount(2000, 'DIWALI20'), 0);
  assert.equal(coupons.calculateDiscount(2000, 'UNKNOWN'), 0);
});

test('checkout apportions capped SAVE10 across mixed GST slabs before computing tax', () => {
  const { lines, ...totals } = pricing.computeTotals(mixedCart, 'SAVE10');
  assert.deepEqual(totals, {
    subtotal: 2000, discount: 150, taxable: 1850, tax: 185,
    cgst: 92.50, sgst: 92.50, total: 2035,
  });
  assert.deepEqual(lines.map(({ gstPercent, discount, taxable, tax }) =>
    ({ gstPercent, discount, taxable, tax })), [
    { gstPercent: 5, discount: 75, taxable: 925, tax: 46.25 },
    { gstPercent: 12, discount: 37.50, taxable: 462.50, tax: 55.50 },
    { gstPercent: 18, discount: 37.50, taxable: 462.50, tax: 83.25 },
  ]);
});

test('invoice and checkout both sum rounded line taxes', () => {
  const items = Array.from({ length: 3 }, () =>
    ({ price: 0.10, qty: 1, hsn: '1006', gstRate: 5 }));
  const billed = pricing.computeTotals(items, '');
  const printed = invoice.computeInvoiceFigures({ items });
  assert.deepEqual(billed.lines.map(line => line.tax), [0.01, 0.01, 0.01]);
  assert.deepEqual(printed.rows.map(line => line.lineTax), [0.01, 0.01, 0.01]);
  assert.deepEqual([billed.tax, billed.cgst, billed.sgst, billed.total], [0.03, 0.02, 0.01, 0.33]);
  assert.deepEqual([printed.tax, printed.cgst, printed.sgst, printed.total], [0.03, 0.02, 0.01, 0.33]);
});

test('CURRENT BEHAVIOUR: rounded line discounts can add up to more than the cart discount', () => {
  const items = Array.from({ length: 3 }, () =>
    ({ price: 0.10, qty: 1, hsn: '1006' }));
  const billed = pricing.computeTotals(items, 'WELCOME');
  assert.deepEqual(billed.lines.map(line => line.discount), [0.01, 0.01, 0.01]);
  assert.equal(billed.discount, 0.02);
  assert.equal(billed.taxable, 0.28);
});

test('invoice uses HSN rates and capped SAVE10 on the mixed cart', () => {
  const order = billedOrder(1, mixedCart, 'SAVE10');
  const { rows, ...figures } = invoice.computeInvoiceFigures(order);
  assert.deepEqual(rows.map(row => row.gstPercent), [5, 12, 18]);
  assert.deepEqual(rows.map(row => row.lineTax), [46.25, 55.50, 83.25]);
  assert.deepEqual(figures, {
    subtotal: 2000, discount: 150, tax: 185, cgst: 92.50, sgst: 92.50, total: 2035,
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice and checkout interpret a decimal gstRate as a fraction', () => {
  const items = [{ price: 100, qty: 1, hsn: '0405', gstRate: 0.12 }];
  assert.equal(pricing.computeTotals(items, '').tax, 12);
  assert.equal(invoice.computeInvoiceFigures({ items }).tax, 12);
});

test('reconciliation matches both billed orders and excludes cancelled orders', () => {
  const mixedOrder = billedOrder(1, mixedCart, 'SAVE10');
  const match = billedOrder(2, [{ price: 100, qty: 1, hsn: '0902' }]);
  const cancelled = { ...mixedOrder, id: 3, status: 'cancelled' };
  const { rows, ...summary } = reports.getGstReconciliation({ orders: [mixedOrder, match, cancelled] });

  assert.deepEqual(summary, { totalChecked: 2, mismatchCount: 0, totalDelta: 0 });
  assert.deepEqual(rows.map(({ orderId, ledgerTax, invoiceTax, delta, matched }) =>
    ({ orderId, ledgerTax, invoiceTax, delta, matched })), [
    { orderId: 1, ledgerTax: 185, invoiceTax: 185, delta: 0, matched: true },
    { orderId: 2, ledgerTax: 18, invoiceTax: 18, delta: 0, matched: true },
  ]);
});

test('reconciliation and the invoice both flag a tax-only mismatch', () => {
  const order = { ...billedOrder(1, [{ price: 100, qty: 1, hsn: '0902' }]), tax: 17.99 };
  const result = reports.getGstReconciliation({ orders: [order] });

  assert.equal(result.mismatchCount, 1);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].matched, false);
  assert.equal(result.rows[0].delta, 0);
  assert.match(invoice.render(order), /Invoice GST \(₹18\.00\) differs from Order Ledger recorded GST \(₹17\.99\)/);
});
