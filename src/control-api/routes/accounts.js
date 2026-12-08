import { readJsonObject, sendJson, requestError } from '../http.js'
import { upsertAccount, removeAccount } from '../accountStore.js'
import { loadAccounts, mergeAccountStats } from '../accounts.js'
import { toHistoryRecord } from '../history.js'

export function createAccountRoutes({ projectRoot, pm, allowAccountWrite }) {
    return async (req, res, url, method, pathname) => {
        if (method === 'GET' && pathname === '/accounts') {
            const accounts = mergeAccountStats(
                loadAccounts(),
                pm.getHistory().map(toHistoryRecord),
                pm.getPoints().accounts
            )
            return sendJson(res, 200, { accounts, count: accounts.length, writable: allowAccountWrite })
        }

        if (method === 'POST' && pathname === '/accounts') {
            if (!allowAccountWrite) {
                return sendJson(res, 403, {
                    error: 'Account writes are disabled. Set API_ALLOW_ACCOUNT_WRITE=true or API_ALLOW_CONFIG_WRITE=true to enable.'
                })
            }
            const body = await readJsonObject(req)
            const result = upsertAccount(projectRoot, body, null)
            pm.note('info', `Added account ${result.account.email} (ACCOUNT_${result.account.index}) via Web UI/API.`)
            return sendJson(res, 201, result)
        }

        if ((method === 'PUT' || method === 'PATCH') && pathname.startsWith('/accounts/')) {
            if (!allowAccountWrite) {
                return sendJson(res, 403, {
                    error: 'Account writes are disabled. Set API_ALLOW_ACCOUNT_WRITE=true or API_ALLOW_CONFIG_WRITE=true to enable.'
                })
            }
            const rawIndex = pathname.slice('/accounts/'.length).trim()
            const index = Number(rawIndex)
            if (!/^[1-9]\d*$/.test(rawIndex) || !Number.isSafeInteger(index)) {
                throw requestError('Account slot in PUT /accounts/:index must be a positive integer.')
            }
            const body = await readJsonObject(req)
            const result = upsertAccount(projectRoot, body, index)
            pm.note('info', `Updated account ${result.account.email} (ACCOUNT_${result.account.index}) via Web UI/API.`)
            return sendJson(res, 200, result)
        }

        if (method === 'DELETE' && pathname.startsWith('/accounts/')) {
            if (!allowAccountWrite) {
                return sendJson(res, 403, {
                    error: 'Account writes are disabled. Set API_ALLOW_ACCOUNT_WRITE=true or API_ALLOW_CONFIG_WRITE=true to enable.'
                })
            }
            if (pm.getStatus().state !== 'idle') {
                return sendJson(res, 409, {
                    error: 'Cannot remove an account while a bot run is active. Stop the run first.',
                    code: 'RUN_ACTIVE'
                })
            }
            const rawIndex = pathname.slice('/accounts/'.length).trim()
            const index = Number(rawIndex)
            if (!/^[1-9]\d*$/.test(rawIndex) || !Number.isSafeInteger(index)) {
                throw requestError('Account slot in DELETE /accounts/:index must be a positive integer.')
            }
            const result = removeAccount(projectRoot, index)
            pm.note('info', `Removed account ${result.email} (ACCOUNT_${result.index}) via Web UI/API.`)
            return sendJson(res, 200, result)
        }

        return sendJson(res, 404, { error: 'Not found', path: pathname })
    }
}
