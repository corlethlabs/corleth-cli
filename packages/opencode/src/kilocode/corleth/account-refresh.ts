type Actions = Pick<typeof import('./account'), 'login' | 'logout'>
export function refreshAccount<T extends Actions>(account: T, refresh: () => Promise<unknown>): T {
  return {
    ...account,
    async login(notify: Parameters<Actions['login']>[0], signal?: AbortSignal) {
      await account.login(notify, signal)
      await refresh()
    },
    async logout() {
      const result = await account.logout()
      await refresh()
      return result
    },
  }
}
