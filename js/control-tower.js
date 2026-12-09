/* Inventory positions and purchase order lines are distinct from network forecast series. */
const ControlTower = (() => {
  const DAY = 86400000;
  const skuFields = ['SKU','StockCode','ItemCode','ProductCode','ProductId','Code','Item'];
  const siteFields = ['Warehouse','WarehouseID','Site'];
  const quantityFields = ['OrderedQty','OrderedQuantity','Quantity','Qty'];
  const normalized = value => String(value ?? '').trim().toUpperCase();
  const header = value => normalized(value).replace(/[^A-Z0-9]/g, '');
  const schemas = new Map();
  function reader(sample) {
    const keys = Object.keys(sample);
    const signature = JSON.stringify(keys);
    if (!schemas.has(signature)) schemas.set(signature, new Map(keys.map(k => [header(k), k])));
    const columns = schemas.get(signature);
    return (row, fields) => {
      for (const field of fields) {
        const value = row[columns.get(header(field))];
        if (value != null && String(value).trim() !== '') return String(value).trim();
      }
      return '';
    };
  }
  function number(value) {
    if (value == null || String(value).trim() === '') return null;
    const n = Number(String(value).replace(/,(?=\d{3}(?:\D|$))/g,''));
    return Number.isFinite(n) ? n : null;
  }
  function day(value, monthFirst = false) {
    let parts = String(value).match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[ T])/);
    if (!parts) {
      const local = String(value).match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:$|[ T])/);
      if (!local) return null;
      parts = ['',local[3].length === 2 ? '20'+local[3] : local[3],local[monthFirst ? 1 : 2],local[monthFirst ? 2 : 1]];
    }
    const [y,m,d] = parts.slice(1).map(Number);
    const t = Date.UTC(y,m-1,d);
    const date = new Date(t);
    return date.getUTCMonth() === m-1 && date.getUTCDate() === d ? t/DAY : null;
  }
  const iso = d => d == null ? '—' : new Date(d*DAY).toISOString().slice(0,10);
  const positionKey = (sku,site) => JSON.stringify([normalized(sku),normalized(site)]);
  function snapshot(rows) {
    const dates = new Set(rows.map(r => day(reader(r)(r,['SnapshotDate','LastUpdated','AsOfDate']))));
    return dates.size === 1 ? [...dates][0] : null;
  }
  function mergeFiles(files) {
    if (files.length < 2) return files[0]?.data || [];
    const seen = new Set(), rows = [];
    for (const file of files) {
      const local = new Set();
      for (const r of file.data || []) {
        const k = JSON.stringify(Object.keys(r).sort().map(key => [key,r[key]]));
        if (!seen.has(k)) rows.push(r);
        local.add(k);
      }
      for (const key of local) seen.add(key);
    }
    return rows;
  }
  function outstanding(row) {
    const get = reader(row);
    const status = normalized(get(row,['Status','POStatus','State']));
    if (/^(RECEIVED|DELIVERED|CANCELLED|CANCELED|CLOSED|COMPLETED?|REJECTED|FULLY RECEIVED)$/.test(status)) return 0;
    const qty = number(get(row,quantityFields)), received = number(get(row,['ReceivedQty','ReceivedQuantity']));
    if (/PARTIAL/.test(status) && received == null) return null;
    return qty == null || qty < 0 || received < 0 || received > qty ? null : qty - (received ?? 0);
  }
  function project(opening, rate, snapshot, receipts, end) {
    let balance = opening, cursor = snapshot+1, unmet = 0, first = null;
    function consume(days) {
      if (days <= 0) return;
      const gap = Math.max(0,days*rate-balance);
      if (gap > 1e-8 && first == null) first = cursor+Math.floor(balance/rate+1e-10);
      unmet += gap;
      balance = Math.max(0,balance-days*rate);
      cursor += days;
    }
    for (const receipt of receipts.slice().sort((a,b) => a.date-b.date)) {
      if (receipt.date <= snapshot || receipt.date > end) continue;
      consume(receipt.date-cursor);
      balance += receipt.units;
    }
    consume(end-cursor+1);
    return {balance,unmet,first};
  }
  const charges = ['Freight','Duty','Insurance','Handling'];
  function allocate(total, weights) {
    const sum = weights.reduce((s,n) => s+n,0);
    if (total == null || total < 0 || weights.some(v => v == null || v < 0) || (!sum && total)) return weights.map(() => null);
    const cents = Math.round(total*100);
    const shares = weights.map(v => sum ? cents*v/sum : 0);
    const result = shares.map(Math.floor);
    const order = shares.map((v,i) => ({i,f:v-result[i]})).sort((a,b) => b.f-a.f || a.i-b.i);
    const left = cents-result.reduce((s,n) => s+n,0);
    for(let i=0;i<left;i++) result[order[i].i]++;
    return result.map(n => n/100);
  }
  function costShipment(lines) {
    lines.sort((a,b) => a.key.localeCompare(b.key));
    for (const phase of ['Expected','Actual']) {
      const product = lines.map(l => number(l.get(l.row,[phase+'ProductCost',...(phase==='Expected'?['TotalValue']:[])])));
      const breakdown = product.map(Product => ({Product}));
      for (const charge of charges) {
        // Shipment totals may be supplied once or repeated identically on each line.
        const values = new Set(lines.map(l => number(l.get(l.row,[phase+charge]))).filter(v => v != null));
        const total = values.size === 1 ? [...values][0] : null;
        const bases = new Set(lines.map(l=>normalized(l.get(l.row,[charge+'Basis']))).filter(Boolean));
        const basis = bases.size ? [...bases][0] : 'VALUE';
        const weights = basis==='VALUE' ? product : lines.map(l=>basis==='UNITS' ? l.qty : basis==='WEIGHT' ? number(l.get(l.row,['LineWeight'])) : null);
        const direct = lines.map(l=>number(l.get(l.row,[phase+'Line'+charge])));
        const split = total === 0 || (!values.size && direct.every(v=>v!=null)) ? lines.map(()=>0) :
          allocate(bases.size>1 ? null : total, weights);
        lines.forEach((l,i) => { breakdown[i][charge] = split[i]==null ? null : split[i]+(direct[i]??0); });
      }
      lines.forEach((line,i) => {
        line[phase+'Parts'] = breakdown[i];
        const values = Object.values(breakdown[i]);
        line[phase] = values.some(v => v == null || v < 0) ? null : Math.round(values.reduce((s,n) => s+n,0)*100)/100;
      });
    }
  }
  function build(stock,suppliers,sales,orders,rates,shipmentHeaders = [],salesSites = []) {
    const asOf = snapshot(stock), positions = new Map(), sites = new Map(), labels = new Map(), prices = new Map();
    const warnings = new Set(), unresolved = new Map(), inventoryBins = new Set();
    function siteName(s) {
      const key = normalized(s);
      if (!key) return 'Unassigned';
      if (!labels.has(key)) labels.set(key,s.trim());
      return labels.get(key);
    }
    const usd = (n,c) => n != null && Object.hasOwn(rates,c) ? n*rates[c] : null;
    for (const r of suppliers) {
      const get = reader(r), sku = normalized(get(r,skuFields));
      const price = usd(number(get(r,['PurchasePrice','CostPrice','Price'])),normalized(get(r,['Currency'])));
      if (prices.has(sku) && prices.get(sku) !== price) prices.set(sku,null);
      else prices.set(sku,price);
    }
    for (const r of stock) {
      const get = reader(r), sku = normalized(get(r,skuFields)), warehouse = siteName(get(r,siteFields));
      if (!sku) continue;
      const key = positionKey(sku,warehouse);
      const bin = JSON.stringify([key,normalized(get(r,['Location','Bin']))]);
      if (inventoryBins.has(bin)) {
        warnings.add('Duplicate stock position and bin for '+sku+' at '+warehouse+'. Resolve the stock extract.');
        positions.get(key).invalid = true;
        continue;
      }
      inventoryBins.add(bin);
      if (!sites.has(sku)) sites.set(sku,new Set());
      sites.get(sku).add(warehouse);
      if (!positions.has(key)) positions.set(key,{key,sku,warehouse,name:get(r,['Description','Product','Name']),category:get(r,['Category'])||'Uncategorised',stock:0,onhand:0,available:0,reserved:0,safety:0,reorder:0,price:prices.get(sku)??null});
      const p = positions.get(key);
      const onhand = number(get(r,['OnHand','Stock','QtyOnHand','Inventory','CurrentStock','Balance']));
      const reserved = number(get(r,['Reserved','Allocated','Committed']))??0;
      if (onhand == null) p.invalid = true;
      p.onhand += onhand??0; p.stock = p.onhand; p.reserved += reserved;
      p.available += number(get(r,['Available','AvailableQty','FreeStock','ATP']))??Math.max(0,onhand-reserved);
      p.safety += number(get(r,['SafetyStock','Safety']))??0;
      p.reorder += number(get(r,['ReorderPoint','Reorder']))??0;
    }
    function resolve(sku,explicit) {
      if (explicit) return siteName(explicit);
      const candidates = sites.get(sku);
      return candidates?.size === 1 ? [...candidates][0] : 'Unassigned';
    }
    if (asOf == null) warnings.add('A single inventory snapshot date is required for dated projections.');
    const totals = new Map(), observed = new Set(), networkDemand = new Map();
    const fulfillment = new Map();
    for (const row of salesSites) {
      const get = reader(row);
      const key = positionKey(get(row,skuFields),get(row,['InvoiceNo']));
      const site = siteName(get(row,['FulfillmentWarehouse']));
      fulfillment.set(key,fulfillment.has(key) && fulfillment.get(key)!==site ? 'Unassigned' : site);
    }
    let first = Infinity, latest = -Infinity;
    const dateFields = ['InvoiceDate','OrderDate','SaleDate','Date'];
    const formats = new Map();
    for (const row of sales) {
      const get = reader(row), raw = get(row,dateFields);
      const match = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-]/);
      if (match && (+match[1]>12 || +match[2]>12)) formats.set(+match[2]>12,true);
    }
    let invalidSales = 0;
    for (const r of sales) {
      const get = reader(r), sku = normalized(get(r,skuFields));
      const date = day(get(r,dateFields),formats.size===1 && formats.has(true));
      const qty = number(get(r,['Quantity','Qty','Units','UnitsSold','Sales']));
      if (date == null || qty == null || !sku) { invalidSales++; continue; }
      if (asOf == null || date > asOf) continue;
      first = Math.min(first,date); latest = Math.max(latest,date);
      const explicitSite = get(r,['FulfillmentWarehouse',...siteFields]);
      const mappedSite = fulfillment.get(positionKey(sku,get(r,['InvoiceNo'])));
      const warehouse = resolve(sku,explicitSite || mappedSite), key = positionKey(sku,warehouse);
      observed.add(key);
      if (date <= asOf-365 || qty <= 0) continue;
      networkDemand.set(sku,(networkDemand.get(sku)||0)+qty);
      if (warehouse === 'Unassigned') unresolved.set(sku,(unresolved.get(sku)||0)+qty);
      else totals.set(key,(totals.get(key)||0)+qty);
    }
    if (invalidSales) warnings.add(invalidSales+' sales rows lacked a usable SKU, date or quantity.');
    if (unresolved.size) warnings.add([...unresolved.values()].reduce((s,n)=>s+n,0)+' demand units have no supported site assignment. Affected site rates are unavailable.');
    const days = Math.min(365,asOf-first+1);
    for (const p of positions.values()) {
      p.daily = days>0 && latest===asOf && observed.has(p.key) && p.warehouse !== 'Unassigned' && !unresolved.has(p.sku) && !p.invalid ? (totals.get(p.key)||0)/days : null;
      p.monthly = p.daily==null ? null : p.daily*30;
      p.cover = p.daily==null ? null : p.daily>0 ? p.available/p.daily : Infinity;
      p.isDead = p.daily===0 && p.stock>0;
      p.excessUnits = p.daily==null ? null : Math.max(0,p.stock-p.daily*60);
      p.excessVal = p.price==null || p.excessUnits==null ? null : p.price*p.excessUnits;
      p.value = p.price==null || p.invalid ? null : p.stock*p.price;
      p.health = p.available<=0 ? 'stockout' : p.available<=p.reorder ? 'atrisk' : 'healthy';
      p.belowReorder = p.available<=p.reorder; p.resRatio = p.onhand>0 ? p.reserved/p.onhand : 0;
    }
    if (sales.length && latest<asOf) warnings.add('Sales history does not reach the inventory snapshot. Site demand rates are unavailable.');
    const unpriced = [...positions.values()].filter(p=>p.value==null).length;
    if (unpriced) warnings.add(unpriced+' positions lack a usable USD valuation. USD totals include priced positions only.');
    const lines = [], shipments = new Map(), byPosition = new Map(), keys = new Map();
    const headers = new Map();
    for (const h of shipmentHeaders) {
      const id = reader(h)(h,['ShipmentID']);
      if (headers.has(id)) { headers.set(id,null); warnings.add('Duplicate shipment header '+id+'. Resolve its shipment details.'); }
      else headers.set(id,h);
    }
    for (const order of orders) {
      const head = headers.get(reader(order)(order,['ShipmentID']));
      const row = head ? {...head,...Object.fromEntries(Object.entries(order).filter(([,v])=>v!=='' && v!=null))} : order;
      const get = reader(row), sku = normalized(get(row,skuFields)), po = get(row,['PONumber','PurchaseOrder']);
      const explicit = get(row,['DestinationWarehouse','ShipToWarehouse',...siteFields]);
      const warehouse = resolve(sku,explicit), shipment = get(row,['ShipmentID'])||po;
      const key = JSON.stringify([po,get(row,['LineID','POLine'])||sku,shipment]);
      const qty = number(get(row,quantityFields)), open = outstanding(row);
      const orig = day(get(row,['OriginalETA','ExpectedDelivery','DeliveryDate']));
      const revised = day(get(row,['RevisedETA'])), eta = revised??orig;
      const currency = normalized(get(row,['Currency']));
      const value = usd(number(get(row,['TotalValue','ExpectedProductCost'])),currency);
      const line = {get,row,key,sku,po,warehouse,shipment,qty,open,orig,revised,eta,currency,
        value:qty>0 && open!=null && value!=null ? value*open/qty : null,
        assignment:explicit?'Explicit destination':warehouse==='Unassigned'?'Destination unresolved':'Only stocked site',
        delay:orig==null || eta==null ? null : eta-orig};
      if (keys.has(key)) { line.invalid=true; keys.get(key).invalid=true; warnings.add('Conflicting or repeated PO line '+po+' / '+sku+'. Supply distinct line IDs.'); }
      keys.set(key,line); lines.push(line);
      if (!shipments.has(shipment)) shipments.set(shipment,[]);
      shipments.get(shipment).push(line);
      const pos = positionKey(sku,warehouse);
      if (!byPosition.has(pos)) byPosition.set(pos,[]);
      byPosition.get(pos).push(line);
    }
    for (const id of headers.keys()) if (!shipments.has(id)) warnings.add('Shipment '+id+' has no matching PO lines.');
    for (const group of shipments.values()) {
      if (!group[0].shipment || group.some(l=>l.invalid || !l.currency || l.currency!==group[0].currency)) {
        warnings.add('A shipment has inconsistent line IDs or currency. Its landed costs are unavailable.'); continue;
      }
      costShipment(group);
    }
    for (const key of new Set([...byPosition.keys(),...positions.keys()])) {
      const p = positions.get(key), group = byPosition.get(key)||[];
      const openLines = group.filter(l=>l.open!==0);
      const uncertain = openLines.some(l => l.invalid || l.open==null || l.eta==null || l.eta<=asOf);
      if (p && p.daily>0 && !uncertain) {
        const receipts = openLines.map(l=>({date:l.eta,units:l.open}));
        const last = receipts.reduce((end,r)=>Math.max(end,r.date),asOf);
        const known = project(p.available,p.daily,asOf,receipts,last);
        p.stockout = known.first ?? last+1+Math.floor(known.balance/p.daily+1e-10);
      }
      for (const l of openLines) {
        l.risk='Needs data';
        if (l.eta!=null && asOf!=null && l.eta<=asOf) { l.risk='Overdue'; continue; }
        if (!p || p.daily==null || warehouseUnknown(l) || asOf==null || uncertain) continue;
        const receipts = openLines.map(x=>({date:x.eta,units:x.open}));
        const before = project(p.available,p.daily,asOf,receipts,l.eta-1);
        l.first = before.first;
        l.shortage = before.unmet;
        l.after = before.balance + receipts.filter(x=>x.date===l.eta).reduce((s,x)=>s+x.units,0);
        if (l.orig>asOf && l.delay>0) {
          const earlier = openLines.map(x=>({date:x===l?l.orig:x.eta,units:x.open}));
          l.avoidable = Math.max(0,before.unmet-project(p.available,p.daily,asOf,earlier,l.eta-1).unmet);
        }
        l.risk = before.unmet>1e-8 ? 'Stockout before ETA' : l.delay>0 ? 'Delayed · covered' : 'Covered';
      }
    }
    function warehouseUnknown(l) { return l.warehouse==='Unassigned'; }
    return {asOf,positions:[...positions.values()],lines,warnings:[...warnings],unresolved,networkDemand};
  }
  return {build,project,allocate,outstanding,snapshot,iso,mergeFiles};
})();
if (typeof module !== 'undefined') module.exports = ControlTower;
