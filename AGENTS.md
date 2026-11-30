# ShopLedger

## Technology stack

- Node.js with CommonJS modules and npm.
- Express 4 serves the browser UI and JSON API. `body-parser` 1 parses JSON request bodies.
- The frontend uses plain HTML, CSS, and browser JavaScript.
- The application stores its data in `data/db.json` through `lib/store.js`.

## Module map

| Path | Responsibility |
| --- | --- |
| `server.js` | Serves static assets, mounts the API routers, and serves printable invoices. |
| `public/` | Point-of-sale UI, order register, Khata ledger, and inventory and GST views. |
| `routes/` | Product and coupon listing, order creation and cancellation, customer settlements, pricing previews, reports, and export. |
| `lib/orders.js`, `lib/inventory.js`, `lib/ledger.js` | Order records, stock operations, and customer credit balances. |
| `lib/pricing.js`, `lib/coupons.js`, `lib/tax.js` | Order totals, coupon rules, and GST calculations. |
| `lib/invoice.js`, `lib/reports.js`, `lib/dates.js` | Invoice rendering and figures, dashboard and GST reconciliation, and date helpers. |
| `lib/store.js`, `data/db.json` | JSON persistence and audit entries. |
| `config.js` | Port, shop details, tax rates, inventory defaults, and coupon settings. |

## Available commands

- `npm install --no-package-lock` installs the dependencies declared in `package.json` without generating a lockfile.
- `npm start` runs `node server.js`. The default port is `3000`, and `PORT` overrides it.
- `npm test` prints `Error: no test specified` and exits with status 1. It is a placeholder.
- `package.json` defines no build or lint scripts.

## Mandatory rules

1. Write characterization tests before changing behaviour.
2. Change only the module(s) the selected ticket is about.
3. Tests must never touch `data/db.json`.
4. Add no new dependencies.
