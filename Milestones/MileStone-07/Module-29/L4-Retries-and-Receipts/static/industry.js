const names=['Amazon Pay v2','Stripe v1','Stripe v2','PayPal','Adyen','Our service']
const sources=['https://developer.amazon.com/docs/amazon-pay-api-v2/idempotency.html','https://docs.stripe.com/api/idempotent_requests','https://docs.stripe.com/api-v2-overview#idempotency','https://developer.paypal.com/api/rest/reference/idempotency/','https://docs.adyen.com/development-resources/api-idempotency/','#lab']
const cases=['A successful reply gets lost','Two requests arrive together','Same key, different recipient','Server error after work begins','Late retry','Different regional endpoint']
const unknown='The cited contract does not settle this case. Check the original operation before sending more money.'
function outcome(p,c,h){
 const replay=[
 'The same merchant gets the saved POST result. Check the original payment reference.',
 'The executed POST returns its saved response. Compare the original reference.',
 'The same API and account preserve completed work. Check the returned result.',
 'Supported calls return the latest status while the request ID is retained. Check the endpoint window.',
 'The same company and region can recover the original response within the protection window.',
 'The original receipt returns. Check the single fare journal in Payments.'
 ]
 let text,kind='Documented'
 if(c===0)text=replay[p]
 if(c===1){
   text=[null,'An execution conflict can leave the second attempt without a saved result. Retry that key later.',null,
   'The second request may fail. Look up the first request.',
   'A transient error is possible. Check the transient-error header before retrying.',
   'The second writer can wait. Check the first writer’s outcome or retry the same key after a timeout.'][p]
   kind='Possible'
 }
 if(c===2)text=['DuplicateIdempotencyKey. Restore the original terms.','Different parameters cause an error. Review the original recipient.',null,null,null,'409 conflict. No extra debit. Check the authorized recipient.'][p]
 if(c===3){
   text=[null,'A saved 500 can return again. Check the original object. A debit is still possible.',
     'Failed work can resume where possible. Check the updated result before starting a new operation.',null,null,
     'A missing commit reply leaves the outcome unknown. Look up the same key.'][p]
   kind='Possible'
 }
 if(c===4){
   text=[replay[0]+' Merchant keys are stored indefinitely.',h<24?replay[1]:'The key is eligible for removal. Reuse after removal can create a new operation.',
   h<720?replay[2]:'The 30 day window has reached its boundary. Verify the payment before retrying.',null,
   h<168?replay[4]:h<=336?'The documented range is 7 to 14 days. Check the payment.':'Past the documented range. Check the payment before retrying.',
   h<24?replay[5]:'410. The reply has expired. Follow the retained key to the original payment.'][p]
 }
 if(c===5&&p===4)text='Separate regional endpoints do not check each other’s keys. Check both records. Two charges are possible.'
 return [text?kind:'Unspecified',text||unknown]
}
export function industry(view,ticket){
 const $=id=>view.querySelector('#'+id)
 const options=(list,n)=>list.map((s,i)=>`<option value="${i}" ${i===n?'selected':''}>${s}</option>`).join('')
 view.innerHTML=`<p>Compare two policies for the same request. These examples use fictional fares and assume a matching key within scope. No money moves.</p>
 <div class="row"><label>Policy A<select id="left">${options(names,0)}</select></label><label>Policy B<select id="right">${options(names,1)}</select></label></div>
 <div class="row"><label>Scenario<select id="scenario">${options(cases,4)}</select></label>
 <label id="delay">Elapsed hours<input id="elapsed" type="number" value="25" min="0" max="8760"></label></div>
 <div class="row"><label>Your prediction (optional)<select id="guess"><option>Explore first</option><option>Both can recover the payment</option><option>The policies differ</option><option>I need more evidence</option></select></label>
 <button class="primary" id="compare">Compare policies</button></div>
 <div class="muted" id="example"></div><p id="prediction"></p><div class="split" aria-live="polite" id="answer"></div>
 <div id="trace" hidden><div class="controls"><button id="prior">Previous</button><button id="playBoth">Replay both</button><button id="next">Next</button></div></div>
 <small>Documented describes a stated rule. Possible shows one allowed outcome. Unspecified means the source leaves a question open. A missing guarantee alone cannot prove a second charge.</small>`
 $('example').textContent=(ticket?.name||'Mina')+' · ৳'+((ticket?.amount??120000)/100)+' · '+(ticket?.recipient||'OP-1042')+' · Same key'
 let timer
 function stop(){
   clearInterval(timer)
   timer=null
   if($('playBoth'))$('playBoth').textContent='Replay both'
 }
 view.oninput=()=>{
   stop()
   $('trace').hidden=true
   if(!$('answer'))return
   $('prediction').textContent=''
   $('answer').textContent=''
   $('delay').hidden=$('scenario').value!=='4'
 }
 $('compare').onclick=()=>{
   stop()
   const c=+$('scenario').value,h=$('elapsed').valueAsNumber
   if(c===4&&(!Number.isInteger(h)||h<0||h>8760))return $('answer').textContent='Choose 0 to 8,760 whole hours.'
   if($('left').value===$('right').value)return $('answer').textContent='Choose two different policies.'
   const results=[$('left'),$('right')].map(el=>outcome(+el.value,c,h))
   const uncertainty=results.some(([kind])=>kind==='Unspecified')
   $('prediction').textContent=$('guess').selectedIndex?'You predicted: '+$('guess').value+'. '+(uncertainty?'One source leaves this open. Check what evidence you still need.':c===0?'Both policies address the retry. Compare what each returns.':'Compare the two rules before deciding whether another charge is possible.'):''
   $('answer').innerHTML=['left','right'].map(side=>{
     const p=+$(side).value
     const [kind,text]=outcome(p,c,h)
     return `<article><span class="tag">${kind}</span><h2>${names[p]}</h2><p>${text}</p><a href="${sources[p]}" ${p===5?'':'target="_blank" rel="noopener"'}>${p===5?'Test in Payments':'Read the source'} →</a></article>`
   }).join('')
   const notes=[...view.querySelectorAll('#answer article p')]
   const labels=[...view.querySelectorAll('#answer article .tag')]
   const moves=[
     ['The payment succeeds.','The phone gets no reply. It resends the same request.'],
     ['The first request is still running.','A second request arrives with the same key.'],
     ['The original payment goes to '+(ticket?.recipient||'OP-1042')+'.','A retry names the other merchant under the same key.'],
     ['Work starts on the payment.','The caller sees a server error and tries again.'],
     ['The payment succeeds at hour zero.','The caller retries at hour '+h+'.'],
     ['One region receives the first request.','A different region receives the same key.']
   ][c]
   let step=2
   function draw(n){
     step=n
     notes.forEach((el,i)=>{
       labels[i].textContent=n===2?results[i][0]:'Step '+(n+1)+' of 3'
       el.textContent=n===2?results[i][1]:moves[n]
     })
     $('prior').disabled=n===0
     $('next').disabled=n===2
     if(n===2)stop()
   }
   $('trace').hidden=false
   $('prior').onclick=()=>{stop();draw(step-1)}
   $('next').onclick=()=>{stop();draw(step+1)}
   $('playBoth').onclick=()=>{
     if(timer)return stop()
     if(step===2)draw(0)
     $('playBoth').textContent='Pause'
     timer=setInterval(()=>draw(step+1),3000)
   }
   draw(2)
   $('answer').scrollIntoView({block:'nearest'})
 }
 return ()=>{stop();view.oninput=null}
}
