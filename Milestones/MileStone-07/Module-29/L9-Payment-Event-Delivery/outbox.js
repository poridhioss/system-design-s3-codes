// The caller owns BEGIN and COMMIT. Never borrow another connection here.
export async function enqueue(client, run, notice) {
  await client.query('INSERT INTO issuer29_bmt.outbox(run,event_id,body) VALUES($1,$2,$3)', [
    run,
    notice.event,
    notice
  ])
}
