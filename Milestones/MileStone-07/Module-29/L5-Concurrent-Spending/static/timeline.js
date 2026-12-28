export const money = x => '৳'+(x/100).toLocaleString('en-US')
export const labels = {
 'ledger mina':'Mina’s ticket and transfer',
 'ledger counters':'Two ৳700 counters',
 'overwrite mina':'Unsafe overwrite · Mina',
 'overwrite counters':'Unsafe overwrite · counters',
 'subtract counters':'Subtract without a guard',
 'guarded counters':'Guard the debit',
 'guarded mina':'Guard Mina’s debit',
 'guarded exact':'Exactly enough money',
 'version exact':'Require an unchanged version',
 'ledger exact':'Exact fit with receipts',
 'retry retry':'Retry after a deposit',
 'ledger disjoint':'Separate accounts',
 'counter disjoint':'Shared ID counter',
 'strong counters':'Foreign key wait',
 'upgrade counters':'Lock upgrade deadlock',
 'deadlock opposite':'Opposite lock order',
 'ledger opposite':'Consistent lock order'
}
export const names = f => ({
 A:f==='opposite'?'To sister':'Bus ticket',
 B:f==='opposite'?'To Mina':f==='mina'?'To sister':'Medicine'
})
const text = o => o.state==='created'?'Paid':o.state==='committed'?(o.count?'Wrote balance':'No change'):
 o.code==='23514'?'Rejected':o.state
const stamp = v => v.at.slice(11,23)+' UTC'
const read = v => money(v.balance)+' at '+stamp(v)
const line = (id,o) => id+' · '+text(o)+(o.code?' ('+o.code+')':'')
const describe = o => o.receipt ? o.receipt.payment : o.code || o.state

export function timeline(t) {
 const {fixture:f,mode:m,order:[a,b],outcomes:o,wait:w,report}=t
 const initial=t.initial||t.before.A
 const cost = t.cost || Object.fromEntries(t.terms.map(r=>[r.order_id,r.amount]))
 const frames=[]
 let states={A:'Ready',B:'Ready'}
 const add=(title,copy,caption,detail,extra={})=>{
   frames.push({title,copy,caption,detail,states:{...states},...extra})
 }
 const start='Mina starts with '+money(initial.balance)
 const end=report?report.balances.MINA:t.final.balance
 const common=f==='disjoint'?'Mina buys a ticket. Her sister pays for medicine from a separate ৳1,000. Can these payments finish independently?':
 f==='opposite'?'Mina and her sister each have ৳1,000. Each sends the other ৳700. Will either have to wait?':
 f==='mina'?'<q lang="bn">দুটো পেমেন্টই তো আমি করেছি। কিন্তু আমার অ্যাকাউন্টে এত টাকা ছিল না!</q><small>“I made both payments. But I didn’t have that much money!”</small>':
 'A fresh wallet holds ৳1,000. The ticket costs ৳700. The medicine costs '+money(cost.B)+'. What will each request see?'
 const intro = f==='mina'?'Two payments, ৳400 short':f==='opposite'?'Can they trade places?':f==='disjoint'?'Two different payers':'Can both go through?'
 const terms=t.terms?t.terms.map(r=>r.order_id+' · '+r.payer+' to '+r.recipient+' · '+money(r.amount)).join('\n'):
 'Practice wallet only. No recipient accounts.'
 add(intro,common,start,terms+'\nOpening read · '+read(initial))
 const finalCaption='Mina finishes with '+money(end)
 if (m==='retry') {
   states={A:'Paid',B:'Declined'}
   add('The medicine costs too much','The ticket has a receipt. The failed medicine transaction rolled back its claim. What if the same request arrives later?',
     'Mina has '+money(t.afterDecline.balances.MINA),describe(t.ticket)+'\nB · '+t.decline.state,{report:t.afterDecline})
   add('Her sister sends ৳1,000','Mina now has enough. Would the original request still fail? This experiment deliberately submits it again.',
     'Credit · '+money(t.funding.receipt.amount),describe(t.funding))
   states.B='Paid on retry'
   add('The old key can spend again','The earlier decline left no binding. The explicit retry succeeded. A further copy retrieved the same receipt. TigerBeetle retains certain failed IDs and would require a new ID instead.',
     finalCaption,'B · '+describe(t.requestedAgain)+'\nReplay · '+describe(t.replayed),{report})
   return frames
 }
 if (t.recovery) {
   const id=t.recovery.id, other=id==='A'?'B':'A'
   states={A:'Holds a lock',B:'Holds a lock'}
   add('Each holds a lock',m==='upgrade'?'Both saved orders refer to Mina. Each foreign key check protects her account key. Both now need a stronger lock.':'Each transfer locked its own sender first. Each needs the row held by the other.',
     start,Object.entries(t.locks).map(([k,v])=>k+' · '+v.join(' on ')).join('\n'))
   states[a]='Waiting'
   add('One wait becomes a cycle',a+' waits for '+b+'. The runner then releases '+b+' to request the other lock. PostgreSQL must break the cycle.',
     'First wait observed · '+stamp(w),w.query,{wait:true})
   states[id]='Aborted';states[other]='Paid'
   add('PostgreSQL aborts '+id,'The victim can change across runs. '+other+' finished. Will '+id+' still have enough money after a complete retry?',
     'Mina has '+money(t.beforeRecovery.balances.MINA),line(id,o[id])+'\n'+line(other,o[other]),{report:t.beforeRecovery})
   states[id]=text(t.recovery.result)
   add('Retry the whole payment',id+' checked funds again using the same order and key. '+(states[id]==='Paid'?'Both transfers now have receipts.':'The winning purchase left too little money.'),
     finalCaption,line(id,t.recovery.result),{report})
   return frames
 }
 const before=t.before||t.observedBeforeLock
 states={A:'Read',B:'Read'}
 add('Both see the same number',f==='disjoint'||f==='opposite'?'Both sessions sample Mina’s account for comparison. Each payer has a separate account.':
 'Both requests read '+money(initial.balance)+'. A read reserves nothing. '+a+' writes first. Can an outside reader see that change yet?',
 start,['A','B'].map(id=>id+' reads Mina · '+read(before[id])).join('\n'))
 const pending=t.pending?.[a]||{balance:t.writes[a].returned[0]}
 const amount=money(pending.balance)
 const sql=t.sql||w?.query||'Ordered account locks, separate payers'
 states[a]='Pending'
 const write=t.sql?t.sql+'\n$2 = '+t.writes[a].value+' poisha (practice)\nRETURNING '+pending.balance:
   'Pending journal · '+a+'\nMina · '+read(pending)
 add(a+' writes first','Mina’s balance inside '+a+' is '+amount+'. The transaction can still roll back. Predict what the outside reader will see.',
   'Pending for '+a+' · '+amount,write,{pending:amount})
 if (t.independentCommittedFirst) {
   states[b]='Paid'
   add(b+' finishes independently','The two orders share no financial account. '+b+' committed while '+a+' still held its locks.',
     'Outside read · '+money(t.outside.balance),line(b,o[b]),{outside:t.outside,pending:amount})
 } else {
   states[b]='Waiting'
   const reason=m==='strong'?'The instruction insert needs a foreign key check. It stops before the explicit account query.':
     m==='counter'?'Both orders update one ID counter despite using separate accounts.':'The other writer still holds a conflicting lock. Waiting tells us nothing yet about approval.'
   add(b+' has to wait',reason,'Blocked by '+a+' · '+stamp(w),sql,{wait:true,pending:amount})
   add('What can a reader see?','The outside reader still sees '+money(t.outside.balance)+'. '+a+' will '+(t.rollback?'roll back':'commit')+'. What will '+b+' do next?',
     'Outside read · '+money(t.outside.balance),read(t.outside),{outside:t.outside,wait:true,pending:amount})
   states[a]=text(o[a]);states[b]='Resuming'
   add(a+(t.rollback?' rolls back':' commits'),t.rollback?'The pending change disappears. The waiting request can use the original funds.':
     m==='overwrite'?'The waiting writer still has a balance it calculated earlier. Its SQL assigns that value directly.':
     m==='version'?'Enough money remains, but the earlier version has changed.':t.sql?'PostgreSQL resumes the waiting statement and checks its condition again.':'The waiting service can now check the protected account balance.',
     a+' · '+states[a],t.rollback?'ROLLBACK':'COMMIT',{outside:t.outside})
   const result=t.writes?.[b]
   const prior=t.beforeSecondCommit
   states[b]=o[b].state==='created'||o[b].count?'Pending':text(o[b])
   const explanation=result?result.count===1?
     m==='overwrite'?(t.rollback?'The earlier write rolled back. Only this replacement can survive.':'Both assignments matched. The later one replaced the earlier deduction.'):
     'One row returned '+money(result.returned[0])+(result.returned[0]===0?'. Zero is a valid remaining amount.':'. The change still needs to commit.'):
     o[b].code?'The nonnegative balance check rejected the subtraction.':
     m==='version'?'The version changed. No row matched the original version.':'No row matched the funds condition. The statement changed nothing.':
     o[b].state==='declined'?'The locked balance was too small. The claim and payment rolled back.':'The protected funds check passed. The journal still needs to commit.'
   add(b+' gets a result',explanation,prior?'Outside read · '+money(prior.balance):line(b,o[b]),
     result?sql+'\n$2 = '+result.value+' poisha'+(m==='version'?' · $3 = '+before[b].version:'')+'\n'+(result.count==null?line(b,o[b]):'UPDATE '+result.count+'\nReturned poisha '+JSON.stringify(result.returned)):
       'Account check · '+states[b],{outside:prior,pending:states[b]==='Pending'?money(t.pending?.[b]?.balance??result.returned[0]):null})
 }
 states={A:text(o.A),B:text(o.B)}
 const winners=['A','B'].filter(id=>o[id].state==='created')
 const final=report?(winners.length===2?'Both payments':'Payment '+winners[0])+' posted. Open SQL & records to match each journal with its receipt.':
   m==='overwrite'&&!t.rollback?'Two writes committed. One deduction disappeared. These wallet rows cannot prove a recipient was paid.':
   'Check the row counts. A committed statement can change zero rows. This wallet records no recipient credit.'
 add(finalCaption,final,finalCaption,[line('A',o.A),line('B',o.B)].join('\n'),{report,outside:t.final})
 return frames
}
