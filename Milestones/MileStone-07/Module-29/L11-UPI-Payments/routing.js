// Fictional directory. The handle selects a resolver, not necessarily the account bank.
const directory = new Map([
  ['godhuli@riverbank', ['River PSP', 'Hooghly Bank', 'M17']],
  ['godhuli@jetty', ['Jetty PSP', 'Hooghly Bank', 'M17']],
  ['godhuli@direct', ['Hooghly Bank', 'Hooghly Bank', 'M17']],
  ['tea@riverbank', ['River PSP', 'Hooghly Bank', 'M22']]
])
export const apps = { PhonePe: 'Violet PSP', Paytm: 'Blue PSP' }
export const accounts = { A: 'Bengal Bank', B: 'Garden Bank' }

// Fictional device association, with no user credentials or phone numbers.
export function discover(app, device) {
  if (!Object.hasOwn(apps, app) || device !== 'riya-device') return []
  return Object.keys(accounts).map((account) => ({ account, bank: accounts[account] }))
}

export function route(app, account, address = 'godhuli@riverbank') {
  if (
    !Object.hasOwn(apps, app) ||
    !discover(app, 'riya-device').some((a) => a.account === account) ||
    !directory.has(address)
  )
    return null
  const [payeePSP, beneficiary, merchant] = directory.get(address)
  return {
    app,
    payerPSP: apps[app],
    account,
    remitter: accounts[account],
    payerAddress: 'riya.' + account.toLowerCase() + '@' + (app === 'PhonePe' ? 'violet' : 'blue'),
    switch: 'NPCI UPI',
    address,
    payeePSP,
    beneficiary,
    merchant
  }
}
