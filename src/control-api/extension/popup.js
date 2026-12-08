const TARGET_DOMAINS = ['bing.com', 'live.com', 'microsoft.com', 'microsoftonline.com', 'msn.com']
const STORAGE_KEY = 'mr_cookie_sync_settings'

const el = id => document.getElementById(id)

function setStatus(message, kind = 'info') {
    const node = el('status-msg')
    node.textContent = message
    node.dataset.kind = kind
    node.hidden = false
}

function normalizeSameSite(value) {
    if (value === 'strict') return 'Strict'
    if (value === 'no_restriction') return 'None'
    return 'Lax'
}

async function collectMicrosoftCookies() {
    const seen = new Set()
    const collected = []
    const nowSec = Date.now() / 1000

    for (const domain of TARGET_DOMAINS) {
        const list = await chrome.cookies.getAll({ domain })
        for (const c of list) {
            if (c.expirationDate && c.expirationDate <= nowSec) continue
            const key = `${c.storeId || '0'}|${c.domain}|${c.path}|${c.name}`
            if (seen.has(key)) continue
            seen.add(key)

            const sameSite = normalizeSameSite(c.sameSite)
            collected.push({
                name: c.name,
                value: c.value,
                domain: c.domain,
                path: c.path || '/',
                expires: c.expirationDate ? Math.floor(c.expirationDate) : -1,
                httpOnly: Boolean(c.httpOnly),
                secure: sameSite === 'None' ? true : Boolean(c.secure),
                sameSite
            })
        }
    }
    return collected
}

async function saveSettings() {
    await chrome.storage.local.set({
        [STORAGE_KEY]: {
            serverUrl: el('server-url').value.trim(),
            apiToken: el('api-token').value.trim(),
            email: el('account-email').value.trim(),
            platform: el('platform').value
        }
    })
}

async function restoreSettings() {
    const stored = await chrome.storage.local.get(STORAGE_KEY)
    const cfg = stored?.[STORAGE_KEY]
    if (!cfg || typeof cfg !== 'object') return
    if (cfg.serverUrl) el('server-url').value = cfg.serverUrl
    if (cfg.apiToken) el('api-token').value = cfg.apiToken
    if (cfg.email) el('account-email').value = cfg.email
    if (cfg.platform) el('platform').value = cfg.platform
}

async function refreshSummary() {
    try {
        const cookies = await collectMicrosoftCookies()
        const bingCount = cookies.filter(c => c.domain.includes('bing.com')).length
        const liveCount = cookies.filter(c => c.domain.includes('live.com')).length
        const httpOnlyCount = cookies.filter(c => c.httpOnly).length
        el('cookie-summary').textContent =
            `已检测到 ${cookies.length} 条有效 Cookie（bing: ${bingCount}，live: ${liveCount}，含 HttpOnly: ${httpOnlyCount}）`
    } catch (err) {
        el('cookie-summary').textContent = `读取 Cookie 失败: ${err instanceof Error ? err.message : String(err)}`
    }
}

async function init() {
    await restoreSettings()
    await refreshSummary()

    el('btn-copy').addEventListener('click', async () => {
        try {
            const cookies = await collectMicrosoftCookies()
            if (!cookies.length) {
                setStatus(
                    '当前浏览器未检测到有效的微软/必应 Cookie，请先登录 rewards.bing.com 与 login.live.com。',
                    'err'
                )
                return
            }
            await navigator.clipboard.writeText(JSON.stringify(cookies, null, 2))
            setStatus(`已复制 ${cookies.length} 条 Cookie（含 HttpOnly）到剪贴板！可直接粘贴到 Web UI。`, 'ok')
        } catch (err) {
            setStatus(`复制失败: ${err instanceof Error ? err.message : String(err)}`, 'err')
        }
    })

    el('sync-form').addEventListener('submit', async e => {
        e.preventDefault()
        const btn = el('btn-sync')
        btn.disabled = true
        try {
            await saveSettings()
            const baseUrl = el('server-url').value.trim().replace(/\/+$/, '')
            const token = el('api-token').value.trim()
            const email = el('account-email').value.trim()
            const platform = el('platform').value

            const cookies = await collectMicrosoftCookies()
            if (!cookies.length) {
                setStatus('未检测到有效的微软/必应 Cookie，请先在浏览器中完成登录。', 'err')
                return
            }

            const headers = { 'Content-Type': 'application/json' }
            if (token) headers.Authorization = `Bearer ${token}`

            const res = await fetch(`${baseUrl}/sessions/import`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ email, platform, cookies })
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) {
                throw new Error(data.error || `HTTP ${res.status}`)
            }
            setStatus(
                `同步成功！已写入 ${data.cookieCount} 条 Cookie (${(data.platforms || [platform]).join('+')}) 到 sessions.db。`,
                'ok'
            )
        } catch (err) {
            setStatus(`同步失败: ${err instanceof Error ? err.message : String(err)}`, 'err')
        } finally {
            btn.disabled = false
        }
    })
}

void init()
