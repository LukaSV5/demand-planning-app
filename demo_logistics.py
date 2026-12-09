"""Extend freshly generated base CSVs with deterministic logistics scenarios."""
import csv
from datetime import date, timedelta
from pathlib import Path


def extend_demo(directory):
    root = Path(directory)

    def read(name):
        with (root / name).open(encoding="utf-8", newline="") as stream:
            return list(csv.DictReader(stream))

    def write(name, rows):
        with (root / name).open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=rows[0], lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)

    stock = read("stock_levels.csv")
    orders = read("purchase_orders.csv")
    if "ShipmentID" in orders[0]:
        return
    by_sku = {r["SKU"]: r for r in stock}
    split = by_sku[orders[0]["SKU"]]
    other = dict(split)
    other["Warehouse"] = next(r["Warehouse"] for r in stock if r["Warehouse"] != split["Warehouse"])
    other["Location"] = "D12-1"
    for field in ("Stock", "OnHand", "Available", "Reserved", "SafetyStock", "ReorderPoint"):
        initial = int(split[field])
        kept = {"Stock": 40, "OnHand": 40, "Available": 35, "Reserved": 5}.get(field, initial // 2)
        split[field], other[field] = str(kept), str(initial - kept)
    stock.append(other)
    sales = read("sales_history.csv")
    assignments = {}
    for row in sales:
        if row["StockCode"] == split["SKU"]:
            invoice = row["InvoiceNo"]
            site = other["Warehouse"] if int(invoice) % 4 == 0 else split["Warehouse"]
            assignments[invoice] = {"InvoiceNo": invoice, "SKU": split["SKU"], "FulfillmentWarehouse": site}

    for i, row in enumerate(orders):
        eta = date.fromisoformat(row["ExpectedDelivery"])
        delay = {0: 12, 1: 2, 2: 8}.get(i, 0)
        row.update(ShipmentID=f"SHP-{1000+i}", LineID="1",
                   DestinationWarehouse=by_sku[row["SKU"]]["Warehouse"],
                   OriginalETA=eta.isoformat(), RevisedETA=(eta+timedelta(days=delay)).isoformat() if delay else "",
                   ReceivedQty="0", ExpectedProductCost=row["TotalValue"], ActualProductCost="")
        for phase in ("Expected", "Actual"):
            for name, rate in [("Freight", .045), ("Duty", .025), ("Insurance", .006), ("Handling", .008)]:
                row[phase+name] = round(float(row["TotalValue"])*rate, 2) if phase == "Expected" else ""
    first = orders[0]
    first.update(Status="Partially Received", ReceivedQty="20", ActualProductCost=first["TotalValue"],
                 OriginalETA="2025-01-02", RevisedETA="2025-01-18")
    for charge in ("Freight", "Duty", "Insurance", "Handling"):
        first["Actual"+charge] = first["Expected"+charge] + (125 if charge == "Freight" else 0)
    # A second item from the same supplier travels under the same shipment.
    suppliers = read("suppliers.csv")
    product = next(r for r in suppliers if r["Supplier"] == first["Supplier"] and r["SKU"] != first["SKU"]
                   and r["Currency"] == first["Currency"])
    component = dict(first)
    value = round(100 * float(product["CostPrice"]), 2)
    component.update(LineID="2", SKU=product["SKU"], StockCode=product["SKU"], Description=product["Description"],
                     OrderedQty=100, OrderedQuantity=100, ReceivedQty=10, TotalValue=value,
                     ExpectedProductCost=value, ActualProductCost=value)
    orders.append(component)
    ambiguous = dict(first)
    ambiguous.update(PONumber="PO-2024-1040", PurchaseOrder="PO-2024-1040", ShipmentID="SHP-1040",
                     DestinationWarehouse="", ReceivedQty=0, Status="Confirmed", ActualProductCost="")
    for charge in ("Freight", "Duty", "Insurance", "Handling"):
        ambiguous["Actual"+charge] = ""
    orders.append(ambiguous)
    write("sales_sites.csv", list(assignments.values()))
    write("stock_levels.csv", stock)
    write("purchase_orders.csv", orders)


if __name__ == "__main__":
    extend_demo(Path(__file__).parent)
