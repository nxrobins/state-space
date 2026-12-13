import { strict as checkControls } from 'node:assert';
afterAll(()=>{
  // Vitest can run this hook before the file observer's afterAll. Keep these
  // extra assertions separate from the final test's original observations.
  globalThis.__observer=(_file,_line,v)=>expect(v);
  const first=fixtures.cellsOnX(2,0,2),second=fixtures.cellsOnX(2,0,2);
  checkControls.deepEqual(first,[[2,0,0],[0,0,0],[2,0,0]]);
  first[0][0]=11;
  checkControls.equal(first[2][0],2);
  checkControls.equal(second[0][0],2);
  const order=[];
  let getters=0;
  const target={get untouched(){getters++;return 0},v:0};
  const proxy=reenterOnKeys(target,()=>{order.push('one');throw Error('first')},()=>{order.push('two');throw Error('second')});
  checkControls.equal(order.length,0);
  checkControls.deepEqual(Reflect.ownKeys(proxy),Reflect.ownKeys(target));
  checkControls.deepEqual(Object.keys(proxy),Object.keys(target));
  checkControls.deepEqual(order,['one','two']);
  checkControls.equal(getters,0);
  const fake={snapshot:()=>({n:1})};
  const fail=()=>{throw Error('blocked')};
  expectRollback(fake,{n:1},fail,/blocked/);
  checkControls.throws(()=>expectRollback(fake,{n:2},fail));
  checkControls.throws(()=>expectRollback(fake,{n:1},fail,/other/));
  checkControls.throws(()=>expectRollback(fake,{n:1},()=>0));
  console.log('Controls passed for ordered fresh cells, once-only attempts, getters, success, wrong state and wrong error');
});
