/* All imported labels and calculated cells pass through the same text escaper. */
function towerPanels(model, selection) {
  const visible = line => selection === 'all' || line.warehouse === selection;
  const lines = model.lines.filter(visible);
  const esc = value => String(value ?? '—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const units = n => n == null ? '—' : n.toLocaleString(undefined,{maximumFractionDigits:1});
  const money = (v,c) => v == null ? '—' : (c+' '+v.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}));
  const date = ControlTower.iso;
  function panel(title,note,headers,rows,empty) {
    return '<section class="panel"><div class="panel-head"><h2 class="panel-title">'+esc(title)+'</h2><span class="panel-note">'+esc(note)+'</span></div>'+
      (rows.length ? '<div class="tower-scroll" tabindex="0" aria-label="'+esc(title)+'"><table class="tbl"><thead><tr>'+headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
        rows.map(cells=>'<tr>'+cells.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>' : '<p class="panel-note">'+esc(empty)+'</p>')+'</section>';
  }
  const actions = [], shortages = new Map(), costRows = [];
  const open = lines.filter(l=>l.open!==0).sort((a,b)=>(a.eta??Infinity)-(b.eta??Infinity)||a.key.localeCompare(b.key));
  for (const l of open) {
    const ref = l.po+' · '+l.sku+' · '+l.warehouse;
    if (l.risk==='Stockout before ETA') {
      const key = JSON.stringify([l.sku,l.warehouse]);
      if (shortages.has(key)) continue;
      shortages.set(key,true);
      const p = model.positions.find(p=>p.sku===l.sku && p.warehouse===l.warehouse);
      actions.push([1,l.first,ref,'Check an earlier receipt or transfer',units(l.shortage)+' units short before '+date(l.eta),
        p.price==null?'—':money(p.price*l.shortage,'USD')+' at purchase cost',
        units(p.available)+' available at snapshot, '+units(p.daily)+' units/day. First unmet demand '+date(l.first)+'.'+(l.avoidable==null?'':' Restoring the original ETA would cover '+units(l.avoidable)+' units.')]);
    } else if (l.risk==='Overdue' || l.risk==='Needs data') {
      actions.push([l.risk==='Overdue'?1:2,l.eta,ref,l.risk==='Overdue'?'Confirm receipt or obtain a new ETA':'Resolve shipment inputs',
        units(l.open)+' units on order','—',l.risk==='Overdue'?'The open line has reached its ETA at the snapshot.':
        l.warehouse==='Unassigned'?'Destination is missing and a unique site cannot be established.':'Check the dated stock, site sales coverage, remaining quantity and ETAs for this position.']);
    }
  }
  for (const l of lines) {
    const variance = l.Actual!=null && l.Expected!=null ? l.Actual-l.Expected : null;
    const label = l.shipment+' · '+l.sku+' · '+l.warehouse;
    const part = phase => ['Product','Freight','Duty','Insurance','Handling'].map(k=>units(l[phase+'Parts']?.[k])).join(' / ');
    costRows.push([label,l.currency||'—',part('Expected'),part('Actual'),money(l.Expected,l.currency),money(l.Actual,l.currency),
      money(variance,l.currency),variance!=null && l.Expected>0?(variance/l.Expected*100).toFixed(1)+'%':'—',
      l.qty>0?money(l.Expected==null?null:l.Expected/l.qty,l.currency):'—',l.qty>0?money(l.Actual==null?null:l.Actual/l.qty,l.currency):'—']);
    if (variance>0.005) actions.push([3,null,label,'Review the invoice and allocated charges','—',money(variance,l.currency)+' over budget',
      'Actual landed cost '+money(l.Actual,l.currency)+' exceeds expected '+money(l.Expected,l.currency)+'. See component amounts below.']);
  }
  for (const p of model.positions.filter(visible)) {
    if (p.invalid || p.stockout==null || p.stockout-model.asOf>14 || shortages.has(JSON.stringify([p.sku,p.warehouse]))) continue;
    actions.push([2,p.stockout,p.sku+' · '+p.warehouse,'Review replenishment or a site transfer',
      'First unmet demand '+date(p.stockout),'—',units(p.available)+' available units and '+units(p.daily)+' units/day, including assigned open receipts.']);
  }
  actions.sort((a,b)=>a[0]-b[0] || (a[1]??Infinity)-(b[1]??Infinity) || a[2].localeCompare(b[2]));
  const warnings = model.warnings.map(w=>'<li>'+esc(w)+'</li>').join('');
  return (warnings?'<details class="panel" open><summary>Data quality</summary><ul>'+warnings+'</ul></details>':'')+
    panel('Operational action center','Priority follows stockout or overdue date, missing inputs, then cost variance.',
      ['Priority','Affected line or position','Recommended action','Inventory impact','Financial impact','Reason'],
      actions.map(a=>['P'+a[0],...a.slice(2)]),'No actionable exceptions for this selection.')+
    panel('Inbound shipment risk','Receipts arrive before daily demand. Shortage is cumulative unmet demand through the day before arrival.',
      ['Shipment / PO','SKU','Destination','Assignment','Remaining units','Original ETA','Revised ETA','Delay days','Projected stockout','Shortage before ETA','Available after arrival','Risk'],
      open.map(l=>[l.shipment+' / '+l.po,l.sku,l.warehouse,l.assignment,units(l.open),date(l.orig),date(l.revised),l.revised==null?'—':units(l.delay),date(model.positions.find(p=>p.sku===l.sku && p.warehouse===l.warehouse)?.stockout),units(l.shortage),units(l.after),l.risk]),'No open inbound lines for this selection.')+
    panel('Landed cost','Components are product / freight / duty / insurance / handling. Shared charges default to product value. A supplied units or weight basis overrides the default per charge. Unit cost uses ordered units.',
      ['Shipment · SKU · site','Currency','Expected components','Actual components','Expected landed','Actual landed','Variance','Variance %','Expected / unit','Actual / unit'],costRows,'No purchase order costs for this selection.');
}
