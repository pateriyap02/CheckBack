import {chromium} from '@playwright/test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const b=await chromium.launch({channel:'chrome'})
try{
 const p=await b.newPage()
 p.setDefaultTimeout(7000)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 const preview=p.waitForResponse(r=>r.url().includes('run?preview'))
 await p.goto('http://127.0.0.1:8765/')
 const data=await (await preview).json()
 const click=name=>p.getByRole('button',{name,exact:true}).click()
 const money=s=>Number(s.replace(/[₹,]/g,'').replace('−','-'))
 await p.locator('.fees summary').click()
 for(const side of ['Long','Short','Both']){
   const replay=p.waitForResponse(r=>r.url().includes('run?preview'))
   await click(side==='Both'?side:side+' only')
   const trades=(await (await replay).json()).trades
   await p.locator('.setup .run:enabled').waitFor()
   assert.ok(trades.every(t=>side==='Both'||t.side===side))
   let v=0,peak=0,dd=0
   for (const t of trades){v+=t.pnl;peak=Math.max(peak,v);dd=Math.max(dd,peak-v)}
   const stats=await p.locator('.stats strong').allTextContents()
   assert.equal(money(stats[0]),+v.toFixed(2))
   assert.equal(stats[1],(100*trades.filter(t=>t.pnl>0).length/trades.length).toFixed(1)+'%')
   assert.equal(money(stats[2]),+dd.toFixed(2))
   assert.equal(+stats[3],trades.length)
   assert.equal(await p.locator('tbody tr').count(),trades.length)
   const totals=(await p.locator('.fees summary b').allTextContents()).map(money)
   assert.deepEqual(totals,['gross','charges'].map(k=>+trades.reduce((sum,t)=>sum+t[k],0).toFixed(2)))
   const [file]=await Promise.all([p.waitForEvent('download'),click('Export CSV')])
   const lines=fs.readFileSync(await file.path(),'utf8').split('\n').slice(1)
   assert.deepEqual(lines.map(l=>l.split(',')[2]),trades.map(t=>t.side))
   console.log(side,trades.length,'verified')
   await click('Equity')
   await click('Price')
 }
 await p.setViewportSize({width:390,height:840})
 await click('Long only')
 assert.equal(await p.evaluate(()=>document.body.scrollWidth),390)
 assert.deepEqual(errors,[])
}finally{await b.close()}
