import {expect,test} from 'bun:test'
import {refreshAccount} from '@/kilocode/corleth/account-refresh'

test('waits for worker refresh after login and logout before completing',async()=>{
  const events:string[]=[]
  const gate=Promise.withResolvers<void>()
  const account=refreshAccount({
    login:async()=>{events.push('saved')},
    logout:async()=>{events.push('removed');return {revoked:true}},
  },async()=>{events.push('refresh');await gate.promise;events.push('ready')})
  const pending=account.login().then(()=>events.push('complete'))
  await Promise.resolve();await Promise.resolve()
  expect(events).toEqual(['saved','refresh'])
  gate.resolve();await pending
  expect(events).toEqual(['saved','refresh','ready','complete'])
  expect(await account.logout()).toEqual({revoked:true})
  expect(events.slice(-3)).toEqual(['removed','refresh','ready'])
})
test('does not refresh failed logins and does not conceal refresh failure',async()=>{
  let calls=0
  const account=refreshAccount({login:async()=>{throw Error('cancelled')},logout:async()=>({revoked:true})},async()=>{calls++})
  await expect(account.login()).rejects.toThrow('cancelled');expect(calls).toBe(0)
  const broken=refreshAccount({login:async()=>{},logout:async()=>({revoked:true})},async()=>{throw Error('offline')})
  await expect(broken.login()).rejects.toThrow('offline')
})
