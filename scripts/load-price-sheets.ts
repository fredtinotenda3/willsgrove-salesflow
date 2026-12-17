/**
 * Milestone 20's price-sheet loader, RETIRED in Milestone 31.
 *
 * It matched sheet rows by name only (ignoring the Buying Costs book's SAP
 * ItemCode), copied a cost to every product with a similar description, and
 * its --use-sold-products option accepted a guessed product. Each of those can
 * put the wrong price on a product, so it no longer writes anything.
 *
 * Use instead (report, then apply only what is certain or reviewed):
 *   npm run db:reconcile-price-books -- --selling "<Selling Prices book>" --buying "<Buying Costs book>"
 * See docs/milestones/m31-price-book-reconciliation.md.
 */
console.error("db:load-price-sheets was replaced by db:reconcile-price-books (Milestone 31). Nothing was changed.");
console.error('Run: npm run db:reconcile-price-books -- --selling "<Selling Prices book>" --buying "<Buying Costs book>"');
process.exitCode = 1;
