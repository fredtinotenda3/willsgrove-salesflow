# M29 - Set a product's unit while adding its buying cost

Prices -> Buying costs -> Add cost / New cost: when the chosen product has no unit, the dialog now shows a required **Unit** picker
(pre-selected from the name when the name says it clearly, e.g. "Per Kg" -> KG). Saving does two things in one transaction:
the product's unit is set (only while it is still empty, audited as `PRODUCT_UNIT_SET`), and the cost is saved in that unit.
Orders, trips, the cost lookup on new orders and the contribution then match this product's cost to its lines.

- A product that already has a unit is never changed here (the dialog shows it read-only); an administrator edits it under Admin -> Products.
- Price-sheet imports are unchanged: they tag a cost with a unit but never edit the catalogue.
- Note: a later SAP item-master import that carries a blank unit will show it as a change in its preview; do not confirm that line.
