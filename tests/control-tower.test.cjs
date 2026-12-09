const test = require('node:test');
const assert = require('node:assert/strict');
const { build, project, allocate, outstanding, mergeFiles, iso } = require('../js/control-tower.js');
const stock = (site, extras={}) => ({SKU:'K',Warehouse:site,OnHand:50,LastUpdated:'2024-12-31',...extras});
const sale = (site,qty,date='2024-12-31') => ({SKU:'K',Warehouse:site,Quantity:qty,InvoiceDate:date});
const line = (extra={}) => ({PONumber:'P',ShipmentID:'S',SKU:'K',OrderedQty:100,OriginalETA:'2025-01-06',RevisedETA:'2025-01-08',Currency:'USD',...extra});
const run = (stocks,sales,orders=[],headers=[]) => build(stocks,[],sales,orders,{USD:1},headers);

test('two warehouses preserve sales and destinations independent of stock row order',()=>{
  for (const stocks of [[stock('East'),stock('West')],[stock('West'),stock('East')]]) {
    const m=run(stocks,[sale('East',10),sale('West',6)],[line({DestinationWarehouse:'east'}),line({PONumber:'other'})]);
    assert.deepEqual(m.positions.map(p=>[p.warehouse,p.daily]).sort(),[['East',10],['West',6]]);
    assert.equal(m.networkDemand.get('K'),16);
    assert.deepEqual(m.lines.map(l=>l.warehouse),['East','Unassigned']);
  }
});
test('ambiguous demand remains in network once and cannot drive site recommendations',()=>{
  const m=run([stock('A'),stock('B')],[sale('',30),sale('A',20)]);
  assert.equal(m.unresolved.get('K'),30);
  assert.equal(m.networkDemand.get('K'),50);
  assert.ok(m.positions.every(p=>p.daily===null && p.excessVal===null));
});
test('partial receipts, closed lines and zero orders',()=>{
  assert.equal(outstanding(line({Status:'Partially Received',ReceivedQty:40})),60);
  assert.equal(outstanding(line({Status:'Partially Received'})),null);
  assert.equal(outstanding(line({Status:'Received'})),0);
  assert.equal(outstanding(line({ReceivedQty:101})),null);
  assert.equal(outstanding(line({OrderedQty:0})),0);
});
test('delayed receipt produces 20 extra unmet units and 100 available on arrival',()=>{
  const m=run([stock('A')],[sale('',10)],[line()]);
  const l=m.lines[0];
  assert.equal(iso(l.first),'2025-01-06');
  assert.equal(l.avoidable,20); assert.equal(l.shortage,20); assert.equal(l.after,100);
  assert.equal(iso(m.positions[0].stockout),'2025-01-06');
});
test('earlier and simultaneous receipts enter before consumption',()=>{
  const result=project(10,10,0,[{date:2,units:10},{date:2,units:10}],3);
  assert.deepEqual(result,{balance:0,unmet:0,first:null});
});
test('missing history, zero sales and mixed snapshots remain distinguishable',()=>{
  assert.equal(run([stock('A')],[]).positions[0].isDead,false);
  assert.equal(run([stock('A')],[sale('A',0)]).positions[0].isDead,true);
  const mixed=run([stock('A'),stock('B',{LastUpdated:'2025-01-01'})],[sale('A',10)]);
  assert.equal(mixed.asOf,null); assert.ok(mixed.positions.every(p=>p.stockout==null));
});
test('unknown currencies never enter USD capital or open PO value',()=>{
  const result=build([stock('A')],[{SKU:'K',Currency:'XYZ',PurchasePrice:10}],[],[line({Currency:'XYZ',TotalValue:500})],{USD:1});
  assert.equal(result.positions[0].value,null); assert.equal(result.lines[0].value,null);
});
test('whole-cent shared charges reconcile across multiple SKUs',()=>{
  assert.deepEqual(allocate(100,[60,40]),[60,40]);
  assert.deepEqual(allocate(.1,[1,1,1]),[.04,.03,.03]);
  assert.deepEqual(allocate(100,[0,0]),[null,null]);
  const orders=[line({SKU:'K',ExpectedProductCost:60,ActualProductCost:60}),line({SKU:'J',ExpectedProductCost:40,ActualProductCost:40})];
  const header={ShipmentID:'S',ExpectedFreight:100,ActualFreight:125};
  for (const name of ['Duty','Insurance','Handling']) {header['Expected'+name]=0;header['Actual'+name]=0;}
  const m=run([],[],orders,[header]);
  assert.deepEqual(m.lines.map(l=>[l.Expected,l.Actual]),[[120,135],[80,90]]);
  delete header.ActualDuty;
  assert.equal(run([],[],orders,[header]).lines[0].Actual,null);
});
test('only overlapping extracts are deduplicated and separate bins sum',()=>{
  const r=sale('A',10);
  assert.equal(mergeFiles([{data:[r,r]},{data:[r]}]).length,2);
  assert.equal(run([stock('A',{Location:'1'}),stock('A',{Location:'2'})],[]).positions[0].stock,100);
  assert.equal(run([stock('A'),stock('A')],[]).positions[0].invalid,true);
});
test('as-of date excludes future demand and elapsed days include empty dates',()=>{
  const m=run([stock('A')],[sale('A',10,'2024-12-29'),sale('A',20),sale('A',100,'2025-01-01')]);
  assert.equal(m.positions[0].daily,10);
});
