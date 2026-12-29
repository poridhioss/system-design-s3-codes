
// Only fixed fixture names, database numbers and identifiers enter evidence markup.
const money = n=>'৳'+(n/100).toLocaleString('en-US',{maximumFractionDigits:2})
const name = id=>id[0]+id.slice(1).toLowerCase()
const row = (label,value)=>`<div class="row"><span>${label}</span><b>${value}</b></div>`
const fold = (title,content)=>`<details><summary>${title}</summary>${content}</details>`
const balance = (o,id='MINA')=>o.accounts.find(a=>a.id===id).balance
const steps = {opening:'Opening',fare:'After fare',posted:'Transfer',expired:'Reply expired',
  'rolled-back':'Rollback',first:'First payment',both:'Both payments','b-visible':'B visible'}
const step = o=>steps[o.step]
const receiptRows = o=>o.receipts.map(r=>{
  const t=o.instructions.find(t=>t.payment===r.payment)
  return row(`${name(t.payer)} → ${name(t.recipient)}`,money(t.amount))+
    `<code>Receipt ${r.id}</code><code>${r.payment}</code>`
}).join('') || 'No receipts at this point.'

function journal(o,j) {
  const t=o.instructions.find(t=>t.payment===j.payment)
  return `<p><strong>${j.payment==='OPEN'?'Opening funds':'Order '+t.order_id}</strong></p>`+
    `<code>Journal ${j.id}</code><code>${j.payment}</code>`+
    o.entries.filter(e=>e.journal===j.id).map(e=>row(`#${e.entry_id} · ${name(e.account_id)}`,
      (e.side==='D'?'Debit ':'Credit ')+money(e.amount))).join('')
}

function facts(o,d) {
  return `<small>Primary · ${o.observed}</small><code>Run ${o.run}</code>`+
    row('PostgreSQL',d.database.version.split(' ')[0])+
    row('fsync',d.database.fsync)+row('Session synchronous_commit',d.database.session_commit_setting)+
    `<p>Each stop holds a single read-only Repeatable Read snapshot. The timestamp identifies the observation. It cannot order commits.</p>`+
    row('Recorded attempts',o.attempts.length)+row('Receipts',o.receipts.length)+
    receiptRows(o)+o.journals.map(j=>journal(o,j)).join('')
}

function memory(r,o,guess) {
  const relevant=o.fixture==='mina'
  const sent=o.instructions.find(t=>t.order_id==='B')
  const receipt=o.receipts.find(t=>t.payment===sent?.payment)
  const old=r.observations.find(x=>x.step==='fare')
  const feedback=[
    'The receipt settles the payment. Why does the terminal still show the old amount?',
    'You suspected the transfer stopped. The receipt rules that out for this history.',
    'You suspected a delay. Can an older snapshot explain the terminal?',
    'You suspected an incorrect balance. First check whether the terminal saw the same cutoff.'
  ]
  let insight=''
  if (relevant) {
    if (o.step==='rolled-back') insight=`The writer saw ${money(r.details.uncommitted)} inside its transaction. The application rolled back before it could issue the transfer receipt. The attempt remains. PostgreSQL kept running.`
    else if (!receipt) insight='The sister transfer has no receipt at this stop. Advance the reel to see the next observation.'
    else if (o.step==='expired') insight=`The application withheld the reply after commit. A lookup found the original receipt. The saved reply later expired, but the receipt still identifies the transfer.`
    else insight=`${r.details.injection?'The application withheld the reply. A lookup recovered the original receipt. ':''}Mina’s sister received ${money(sent.amount)}. The receipt and journal share a payment ID. A second transfer could pay her twice.`
  } else insight='Each transfer adds a sealed journal and a receipt. Opening funds have a journal of their own.'
  return (relevant?row('Branch display · story',money(balance(old))):'')+row('Mina at this cutoff',money(balance(o)))+
    row('Payment receipts',o.receipts.length)+`<p>${insight}</p>`+
    (receipt && r.scenario==='mina'?`<p>${feedback[guess]}</p>`:'')+
    (receipt && relevant?fold('Trace the transfer',`<code>Receipt ${receipt.id}</code><code>${sent.payment}</code>`+
       journal(o,o.journals.find(j=>j.payment===sent.payment))):'')+
    '<p><small>This history records application activity. The restart experiments below used separate databases.</small></p>'
}

function reader(r,o,seen) {
  const d=r.details.readers
  return row('Reader · '+step(seen),money(balance(seen)))+row('Primary · '+step(o),money(balance(o)))+
   `<p>${seen.step===o.step?'The reader has reached this cutoff. A different balance now would need another explanation.':`The reader still sees an earlier snapshot with ${seen.receipts.length} payment receipt${seen.receipts.length===1?'':'s'}. The primary has ${o.receipts.length}. Catch up to check the same history.`}</p>`+
   (d && o.step==='posted'?`<p><strong>Measured on this primary</strong></p>`+
   row('Repeatable Read before / after',money(d.before[0])+' / '+money(d.repeatableRead))+
   row('Read Committed before / after',money(d.before[1])+' / '+money(d.readCommitted))+
   row('Fresh read',money(d.fresh))+
   '<p>Repeatable Read kept its original snapshot. Read Committed took another snapshot for the second statement. Both connections read the primary.</p>':'')
}

function recoveryTraces({A,B,C,E}) {
  return `<p>Recorded PostgreSQL experiments · Separate runs</p>`+
    fold('What survived a stop before commit?',`<small>${E.settings.version} · Immediate database stop</small>`+
      row('Writer before commit',money(E.inside))+row('After restart',money(E.afterInterruption))+
      '<p>The test forced a database checkpoint while the transaction was open. The attempt survived. The uncommitted transfer never became visible. This test stopped the database process. It cannot reproduce a physical power failure.</p>')+
    fold('Follow the write-ahead log (WAL)',`<small>${A.settings.version} · Run ${A.receipt.run}</small>
      <p>PostgreSQL writes changes to WAL before updated pages reach disk. A database checkpoint tells recovery where to begin replay.</p>`+
      fold('1. Check the checkpoint',row('Checkpoint redo position',A.redoStart)+
      `<p>Recovery can start here even if later changes never reached their data files. This primary used fsync ${A.settings.fsync} and synchronous_commit ${A.settings.synchronous_commit}.</p>`)+
      fold('2. Inspect the restart log',row('Redo started',A.redoStart)+row('Redo done',A.redoDone)+row('Primary flush after commit',A.primaryFlush)+
      '<p>Redo shows that PostgreSQL replayed log records. The flush sample and the last redo record describe different positions. Neither identifies the recipient.</p>')+
      fold('3. Find the customer result',row('Before stop',money(A.primary))+row('After restart',money(A.recovered))+
       `<p>The same receipt survived for Mina’s ${money(A.receipt.amount)} transfer to her sister.</p><code>${A.receipt.id}</code>
       <p>A second run on ${B.settings.version} also recovered ${money(B.recovered)} and the original receipt.</p><code>${B.receipt.id}</code>`))+
    fold('Does every acknowledged commit survive?',`<small>${C.versions.join(' and ')} · Two-row SQL test · fsync ${C.fsync}</small>
      <p>Each trial began at ${money(C.before)}. The client saw ${money(C.acknowledged)} before an immediate stop. Both versions gave these results over ${C.trialsPerModePerVersion} trials each.</p>`+
      Object.entries(C.recoveredByCommitMode).map(([mode,values])=>`<p><strong>synchronous_commit ${mode}</strong><br>${values.map(money).join(' · ')}</p>`).join('')+
      '<p>Local synchronous commit waits for a WAL flush on storage that honors it. Asynchronous commit can acknowledge earlier. WAL may reach disk sooner in another run. These trials give no loss probability.</p>')
}

function replicationTraces({A,G,E}) {
  const replay=(stage)=>row('Received',stage.receive)+row('Replayed',stage.replay)+row('Balance',money(stage.balance))
  return '<p>Recorded standby experiments · Separate runs</p>'+
    fold('Did the standby receive or replay the change?',`<small>${A.settings.version} · Run ${A.receipt.run}</small>`+
     row('Primary flush after commit',A.primaryFlush)+'<p>Replay paused</p>'+replay(A.paused)+
     fold('Resume replay in the recording',replay(A.resumed)+'<p>A fresh query now sees the change. Received bytes alone could leave the old balance on screen.</p>'))+
    fold('Which log position can a reader wait for?',Object.entries(G.targets).map(([v,p])=>
      `<p>PostgreSQL ${v} · Both replay targets reached</p>`+row('Before commit · '+p[0],money(G.beforeCommit))+
      row('After commit · '+p[1],money(G.afterCommit))).join('')+
      '<p>A log sequence number (LSN) marks a byte position in WAL. The first target missed commit. Use a position known to cover commit on the same history, then take a fresh snapshot.</p>')+
    fold('What changed after promotion?',`<small>${E.settings.version} · Standby offline during the successful retry</small>`+
      row('Original primary · '+E.originalFlush,money(E.oldPrimary))+
      `<p>The promoted history branched at ${E.branchPoint}, before the original primary flushed the transfer.</p>`+
      row('Promoted primary · '+E.promotedFlush,money(E.promoted))+
      '<p>The new timeline advanced farther without the transfer. Stop and reconcile the histories before deciding whether to retry.</p>')
}

function amounts(cols) {
  const keys=Object.keys(cols)
  return `<table><thead><tr><th scope="col">Account</th>${keys.map(k=>`<th scope="col">${k}</th>`).join('')}</tr></thead><tbody>`+
    Object.keys(cols[keys[0]]).map(id=>`<tr><th scope="row">${name(id)}</th>`+keys.map(k=>`<td>${money(cols[k][id])}</td>`).join('')+'</tr>').join('')+'</tbody></table>'
}
const balances=o=>Object.fromEntries(o.accounts.map(a=>[a.id,a.balance]))
function rebuild(r,o,base,a,repeat) {
  const {first,second,full,stored,sql}=a.verifiedSource
  const cutoff=r.details.cutoff
  return `<h2>${step(base)} → ${step(o)}</h2>`+
    row('Journals already covered',base.journals.length)+row('New complete journals',first.applied.length)+
    amounts({Base:balances(base),Rebuilt:first.balances,Full:full.balances})+
    `<p>${first.applied.length?'The rebuild skipped covered journal IDs. Each new debit and its credits entered together.':'The base already covers every journal here. Applying any again would count it twice.'}</p>`+
    (first.applied.length?fold('See the entries applied',first.applied.map(id=>journal(o,o.journals.find(j=>j.id===id))).join('')):'')+
    fold('Check both passes against SQL',amounts({Again:second.balances,Stored:stored,SQL:sql})+
      '<p>Each pass starts from a fresh copy of the base. The full replay starts at zero. SQL sums the entries in the cutoff snapshot.</p>')+
    (repeat?`<p><strong>Rechecked from the same base.</strong> Mina still has ${money(second.balances.MINA)}.</p>`:'')+
    (cutoff && o.step==='both'?`<p>The first snapshot with B held entry IDs ${cutoff.previous.join(', ')}. IDs ${cutoff.arrived.join(', ')} arrived later. A filter above the previous maximum would miss ${cutoff.missed.join(', ')}.</p>`:'')
}

function proof(o,a) {
  const c=a.comparison
  if (!c) return `<h2>Source checks agree</h2>`+row('Payment receipts',o.receipts.length)+
    row('Complete journals',o.journals.length)+row('Entries',o.entries.length)+
    amounts({'Full':a.verifiedSource.full.balances,Stored:a.verifiedSource.stored,SQL:a.verifiedSource.sql})+
    '<p>Each captured payment has its expected recipient, entries and receipt. These checks cannot detect a payment missing from every surviving source.</p>'
  const unknown=a.state==='unresolved'
  return `<h2>${unknown?'Unresolved':'Mismatch found'}</h2>`+
    row('Every balance matches the display',c.allBalancesMatch?'Yes':'No')+
    row('Copied journals / entries',`${c.journalCount} / ${c.entryCount}`)+
    a.problems.map(p=>`<p><strong>${p.issue}</strong>${p.receipt?`<br>Receipt <code>${p.receipt}</code>`:
      p.account?`<br>${name(p.account)} expected ${money(p.expected)}, shown ${money(p.actual)}.`:
      p.expected?`<br>Expected ${name(p.expected)}, credited ${name(p.actual)}.`:''}</p>`).join('')+
    amounts({Display:c.display,Copy:c.balances})+
    `<p>${{unknown:'This simulated review withholds the originals. Equal balances cannot prove completeness. Obtain an independent record before clearing the copy.',
      omit:'Two opposite payments cancel in the balances. Each original receipt still needs its own journal.',
      redirect:'The copy still balances. The credit went to the ticket account instead of Mina’s sister.',
      display:'The display claims to be current. The journal reconstructs a different amount at that very cutoff.'}[a.fault]}</p>`
}

export {money,step,balance,balances,amounts,receiptRows,journal,facts,memory,reader,recoveryTraces,replicationTraces,rebuild,proof}
