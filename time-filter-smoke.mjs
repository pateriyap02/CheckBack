import {chromium} from '@playwright/test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const browser=await chromium.launch({channel:'chrome'})
try{
 const p=await browser.newPage()
 p.setDefaultTimeout(7000)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 const base='http://127.0.0.1:8765/'
 const strategies=async()=> (await (await p.request.get(base+'api/state')).json()).strategies
 const before=await strategies()
 const preview=p.waitForResponse(r=>r.url().includes('run?preview'))
 await p.goto(base)
 const original=await (await preview).json()
 const click=name=>p.getByRole('button',{name,exact:true}).click()
 const from=p.getByLabel('Entry time from (IST)'),to=p.getByLabel('Entry time to (IST)')
 async function check(action){
   const result=p.waitForResponse(r=>r.url().includes('run?preview'))
   await action()
   const run=await (await result).json()
   await p.locator('.setup .run:enabled').waitFor()
   assert.deepEqual(run.config.rules,original.config.rules)
   assert.equal(await p.locator('tbody tr').count(),run.trades.length)
   if(run.trades.length>=2)assert.equal(await p.locator('.fanRead b').innerText(),'Trade '+run.trades.length)
   return run.trades
 }
 const all=await check(()=>click('All day'))
 assert.ok(all.some(t=>t.entry.slice(11)<'11:00'))
 await check(()=>from.selectOption('09:30'))
 const early=await check(()=>to.selectOption('10:55'))
 assert.ok(early.length>0&&early.every(t=>'09:30'<=t.entry.slice(11)&&t.entry.slice(11)<='10:55'))
 const shorts=await check(()=>click('Short only'))
 assert.ok(shorts.length>0&&shorts.every(t=>t.side==='Short'&&t.entry.slice(11)<='10:55'))
 const [file]=await Promise.all([p.waitForEvent('download'),click('Export CSV')])
 const lines=fs.readFileSync(await file.path(),'utf8').split('\n').slice(1)
 assert.deepEqual(lines.map(l=>l.split(',')[0]),shorts.map(t=>t.entry))
 assert.deepEqual(await check(()=>click('Restore strategy defaults')),original.trades)
 assert.deepEqual(await strategies(),before)
 await p.setViewportSize({width:390,height:850})
 await check(()=>click('All day'))
 assert.equal(await p.evaluate(()=>document.body.scrollWidth),390)
 assert.deepEqual(errors,[])
 console.log('Verified early entries, direction, CSV, reset, Monte Carlo, unchanged strategy records and mobile width')
}finally{await browser.close()}
