import {chromium} from '@playwright/test'
import assert from 'node:assert/strict'
const b=await chromium.launch({channel:'chrome'})
try {
 const p=await b.newPage()
 const errors=[]
 p.setDefaultTimeout(8000)
 p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/api/run',r=>r.continue({url:r.request().url()+'?preview=true'}))
 await p.goto('http://127.0.0.1:8765/')
 const card=p.locator('form.setup')
 const click=name=>card.getByRole('button',{name,exact:true}).click()
 const zero=card.getByLabel('Assume zero brokerage and taxes')
 await p.locator('.stats').waitFor()
 await click('1Y')
 await zero.check()
 for(const [n,label,count] of [[5,'5 min',75],[15,'15 min',25],[60,'1 hr',7]]){
   await click(label)
   const promise=p.waitForResponse(r=>r.url().includes('/api/run'))
   await click('Run backtest')
   const run=await (await promise).json()
   assert.equal(run.config.interval,n)
   assert.equal(run.config.zero_cost,true)
   assert.equal(run.net,run.gross)
   assert.equal(run.charges,0)
   assert.equal(run.bars.length,count*run.days)
   await card.locator('.run:enabled').waitFor()
   assert.ok((await p.locator('.plot h2').innerText()).includes(label))
   if(run.trades.length>=2)assert.equal(await p.locator('.fanRead b').innerText(),'Trade '+run.trades.length)
   console.log(label,run.bars.length,'bars',run.trades.length,'trades, verified')
 }
 await zero.uncheck()
 assert.equal(await card.getByRole('combobox',{name:'Brokerage'}).inputValue(),'Flat ₹20 per order')
 await p.setViewportSize({width:390,height:850})
 assert.equal(await p.evaluate(()=>document.body.scrollWidth),390)
 assert.deepEqual(errors,[])
}finally{await b.close()}
