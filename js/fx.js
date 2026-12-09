/* fx.js — one currency table for the whole site (dashboard + warehouse).
   Supplier prices and PO values come in EUR / GBP / USD; every total is
   shown in USD. Rates: ECB euro reference rates, 2 Oct 2026
   (EUR/USD 1.1225, EUR/GBP 0.85033 → GBP/USD 1.3201). Edit to update. */
window.FX = (function () {
  var TO_USD = { USD: 1, EUR: 1.1225, GBP: 1.3201 };
  var unknown = {};
  function toUSD(v, cur) {
    cur = String(cur || 'USD').trim().toUpperCase();
    if (!Object.hasOwn(active.TO_USD,cur)) { unknown[cur] = 1; return null; }
    return v * active.TO_USD[cur];
  }
  var active = { TO_USD, toUSD, unknown, selectSource };
  function selectSource(source) {
    const demo = source === 'Synthetic demo';
    active.TO_USD = demo ? { USD: 1, EUR: 1.04, GBP: 1.25 } : TO_USD;
    active.asOf = demo ? '31 Dec 2024' : '2 Oct 2026';
    active.note = demo ? 'Illustrative demo FX · EUR 1.04, GBP 1.25 USD' : 'Reference FX · ECB rates of 2 Oct 2026';
  }
  selectSource('');
  return active;
})();
