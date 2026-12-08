const TOKEN_KEY = 'mr_control_api_token'

const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    authRequired: false,
    status: null,
    accounts: [],
    sessions: [],
    schedule: null,
    configRevision: null,
    eventSource: null,
    logs: [],
    maxLogs: 400
}

const el = id => document.getElementById(id)

function showToast(message, kind = 'info') {
    const region = el('toast-region')
    const item = document.createElement('div')
    item.className = 'toast'
    item.dataset.kind = kind
    item.textContent = message
    region.prepend(item)
    setTimeout(() => item.remove(), 5000)
}

function formatTime(iso) {
    if (!iso) return '--'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return String(iso)
    return d.toLocaleString('zh-CN', { hour12: false })
}

async function apiFetch(path, { method = 'GET', body, headers = {} } = {}) {
    const reqHeaders = { ...headers }
    if (state.token) reqHeaders.Authorization = `Bearer ${state.token}`
    if (body !== undefined) reqHeaders['Content-Type'] = 'application/json'

    const res = await fetch(path, {
        method,
        headers: reqHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined
    })

    if (res.status === 401 || res.status === 403) {
        const payload = await res.json().catch(() => ({}))
        if (res.status === 401) openTokenDialog('令牌无效或已缺失，请重新输入 API_TOKEN。')
        throw new Error(payload.error || `HTTP ${res.status}`)
    }

    const etag = res.headers.get('ETag')
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
        throw new Error(data.error || `请求失败 (HTTP ${res.status})`)
    }
    return { data, etag }
}

function openTokenDialog(errorMsg = '') {
    const dlg = el('dialog-token')
    const errEl = el('token-error')
    el('token-input').value = state.token
    if (errorMsg) {
        errEl.textContent = errorMsg
        errEl.hidden = false
    } else {
        errEl.hidden = true
    }
    if (!dlg.open) dlg.showModal()
}

function setupTabs() {
    const buttons = [...document.querySelectorAll('.tab-btn')]
    const panels = {
        overview: el('panel-overview'),
        accounts: el('panel-accounts'),
        schedule: el('panel-schedule')
    }
    for (const btn of buttons) {
        btn.addEventListener('click', () => {
            const target = btn.dataset.tab
            for (const b of buttons) {
                b.setAttribute('aria-pressed', String(b.dataset.tab === target))
            }
            for (const [key, panel] of Object.entries(panels)) {
                panel.hidden = key !== target
            }
        })
    }
}

function setupLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return
    const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false
        dialog.addEventListener('pointerdown', e => {
            pressedOutside = outside(e, dialog)
        })
        dialog.addEventListener('pointerup', e => {
            if (pressedOutside && outside(e, dialog)) dialog.close()
        })
    }
}

function renderStatus(status) {
    state.status = status
    const badge = el('global-state-badge')
    const s = status?.state || 'idle'
    badge.dataset.state = s
    const labels = { idle: '空闲', starting: '启动中', running: '运行中', stopping: '停止中' }
    badge.textContent = labels[s] || s

    el('btn-start-run').disabled = s !== 'idle'
    el('btn-stop-run').hidden = s === 'idle'

    el('kpi-state').textContent = labels[s] || s
    if (s !== 'idle') {
        const op = status.operation === 'session-regeneration' ? '会话登录中' : '签到任务运行中'
        el('kpi-run-meta').textContent = `${op} · 启动于 ${formatTime(status.startedAt)}`
    } else if (status.lastExit) {
        el('kpi-run-meta').textContent = `上次结束: ${status.lastExit.status} (${formatTime(status.lastExit.at)})`
    } else {
        el('kpi-run-meta').textContent = '暂无活动任务'
    }

    const challengeBanner = el('auth-challenge-banner')
    if (status?.authChallenge?.number) {
        el('auth-challenge-number').textContent = status.authChallenge.number
        el('auth-challenge-text').textContent = status.authChallenge.message || '请在手机 Authenticator 上确认数字'
        challengeBanner.hidden = false
    } else {
        challengeBanner.hidden = true
    }

    const promptBanner = el('prompt-banner')
    if (status?.pendingPrompt) {
        el('prompt-banner-text').textContent = status.pendingPrompt.question
        promptBanner.hidden = false
        showPromptDialog(status.pendingPrompt)
    } else {
        promptBanner.hidden = true
    }
}

function showPromptDialog(promptInfo) {
    if (!promptInfo) return
    const dlg = el('dialog-prompt')
    if (dlg.open && el('prompt-id').value === promptInfo.id) return
    el('prompt-id').value = promptInfo.id
    el('prompt-question').textContent = promptInfo.question
    el('prompt-value').value = ''
    el('prompt-error').hidden = true
    if (!dlg.open) dlg.showModal()
}

function renderLogs() {
    const filter = el('log-level-filter').value
    const rank = { debug: 0, info: 1, warn: 2, error: 3 }
    const floor = filter === 'all' ? -1 : (rank[filter] ?? 1)
    const box = el('log-box')
    const visible = state.logs.filter(entry => (rank[entry.level] ?? 1) >= floor)

    if (!visible.length) {
        box.textContent = '暂无匹配的日志…'
        return
    }

    const fragment = document.createDocumentFragment()
    for (const entry of visible) {
        const line = document.createElement('span')
        line.className = 'log-line'
        line.dataset.level = entry.level || 'info'
        line.textContent =
            entry.raw || `[${entry.ts || ''}] [${entry.level || 'info'}] ${entry.title || ''} ${entry.message || ''}`
        fragment.appendChild(line)
    }
    box.replaceChildren(fragment)
    if (el('log-autoscroll').checked) {
        box.scrollTop = box.scrollHeight
    }
}

function appendLogEntry(entry) {
    if (!entry) return
    if (entry.id && state.logs.some(item => item.id === entry.id)) return
    state.logs.push(entry)
    if (state.logs.length > state.maxLogs) {
        state.logs.splice(0, state.logs.length - state.maxLogs)
    }
    renderLogs()
}

function sessionLookup() {
    const map = new Map()
    for (const s of state.sessions) {
        const key = String(s.email).toLowerCase()
        if (!map.has(key)) map.set(key, {})
        map.get(key)[s.platform] = s
    }
    return map
}

function renderAccountsAndSessions() {
    const byEmail = sessionLookup()
    el('kpi-accounts').textContent = String(state.accounts.length)
    const validSessions = state.sessions.filter(s => s.hasStorageState).length
    el('kpi-sessions-meta').textContent = `已保存有效会话: ${validSessions} 个平台`

    // Overview table
    const tbody = el('overview-accounts-body')
    if (!state.accounts.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="muted">暂无账号，请切换到“账号与登录”添加账号</td></tr>'
    } else {
        tbody.replaceChildren(
            ...state.accounts.map(acc => {
                const sess = byEmail.get(acc.email.toLowerCase()) || {}
                const desk = sess.desktop?.hasStorageState ? `桌面:${sess.desktop.cookieCount ?? 0}` : '桌面:未登录'
                const mob = sess.mobile?.hasStorageState ? `移动:${sess.mobile.cookieCount ?? 0}` : '移动:未登录'
                const tr = document.createElement('tr')
                const balance = acc.currentBalance ?? acc.pointsProgress
                const cells = [
                    acc.email,
                    acc.lastSuccess === true ? '成功' : acc.lastSuccess === false ? '失败/部分' : '未运行',
                    balance != null ? String(balance) : '--',
                    acc.lastCollected != null ? `+${acc.lastCollected}` : '--',
                    `${desk} / ${mob}`
                ]
                for (const text of cells) {
                    const td = document.createElement('td')
                    td.textContent = text
                    tr.appendChild(td)
                }
                return tr
            })
        )
    }

    // Account management cards
    const container = el('account-cards')
    if (!state.accounts.length) {
        container.innerHTML = '<p class="muted">尚未配置任何账号。点击右上角“+ 添加账号”开始配置与登录。</p>'
    } else {
        container.replaceChildren(
            ...state.accounts.map(acc => {
                const sess = byEmail.get(acc.email.toLowerCase()) || {}
                const card = document.createElement('article')
                card.className = 'account-card'

                const head = document.createElement('div')
                head.className = 'account-card-head'

                const titleWrap = document.createElement('div')
                const emailEl = document.createElement('div')
                emailEl.className = 'account-email'
                emailEl.textContent = `#${acc.index} · ${acc.email}`
                const metaEl = document.createElement('div')
                metaEl.className = 'muted'
                metaEl.textContent = `地区: ${acc.geoLocale} · 语言: ${acc.langCode}`
                titleWrap.append(emailEl, metaEl)
                head.appendChild(titleWrap)

                const pills = document.createElement('div')
                pills.className = 'pill-row'
                const addPill = (text, kind = '') => {
                    const span = document.createElement('span')
                    span.className = `pill ${kind}`
                    span.textContent = text
                    pills.appendChild(span)
                }
                addPill(acc.password ? `密码: ${acc.password}` : '无密码模式', acc.password ? 'pill-ok' : '')
                if (acc.totpSecret) addPill(`TOTP: ${acc.totpSecret}`, 'pill-ok')
                if (acc.recoveryEmail) addPill(`辅助邮箱: ${acc.recoveryEmail}`)
                if (acc.proxy) {
                    const portText = acc.proxy.port ? `:${acc.proxy.port}` : ''
                    const authText = acc.proxy.username ? ` (${acc.proxy.username})` : ''
                    addPill(`代理: ${acc.proxy.url}${portText}${authText}`)
                }
                addPill(
                    sess.desktop?.hasStorageState ? `桌面会话(${sess.desktop.cookieCount ?? 0} cookies)` : '桌面未登录',
                    sess.desktop?.hasStorageState ? 'pill-ok' : 'pill-warn'
                )
                addPill(
                    sess.mobile?.hasStorageState ? `移动会话(${sess.mobile.cookieCount ?? 0} cookies)` : '移动未登录',
                    sess.mobile?.hasStorageState ? 'pill-ok' : 'pill-warn'
                )

                const actions = document.createElement('div')
                actions.className = 'account-actions'

                const makeBtn = (label, cls, onClick) => {
                    const btn = document.createElement('button')
                    btn.type = 'button'
                    btn.className = `btn btn-sm ${cls}`
                    btn.textContent = label
                    btn.addEventListener('click', onClick)
                    return btn
                }

                actions.append(
                    makeBtn('网页登录 (双端)', 'btn-primary', () => triggerSessionLogin(acc.index, acc.email)),
                    makeBtn('导入 Cookie', 'btn-ghost', () => openImportCookiesDialog(acc.email)),
                    makeBtn('立即签到此号', 'btn-ghost', () => triggerSingleRun(acc.index, acc.email)),
                    makeBtn('编辑', 'btn-ghost', () => openAccountDialog(acc)),
                    makeBtn('清会话', 'btn-ghost', () => clearAccountSession(acc.email)),
                    makeBtn('删除', 'btn-danger', () => deleteAccountSlot(acc))
                )

                card.append(head, pills, actions)
                return card
            })
        )
    }

    // Excluded accounts checkboxes in Schedule tab
    const exclBox = el('sched-excluded-list')
    if (!state.accounts.length) {
        exclBox.innerHTML = '<span class="muted">暂无账号</span>'
    } else {
        const excluded = new Set(state.schedule?.excludedAccountIndexes || [])
        exclBox.replaceChildren(
            ...state.accounts.map(acc => {
                const label = document.createElement('label')
                label.className = 'checkbox-label'
                const cb = document.createElement('input')
                cb.type = 'checkbox'
                cb.value = String(acc.index)
                cb.checked = excluded.has(acc.index)
                const span = document.createElement('span')
                span.textContent = `#${acc.index} ${acc.email}`
                label.append(cb, span)
                return label
            })
        )
    }
}

function renderPoints(points) {
    if (!points) return
    const totalCollected = points.collected != null ? `+${points.collected}` : '--'
    el('kpi-points').textContent = totalCollected
    el('kpi-balance-meta').textContent =
        points.balance != null ? `最新余额: ${points.balance}` : `已统计账号: ${points.accountsSeen ?? 0}`
}

function resolveHistoryCollected(run) {
    if (!run || run.operation === 'session-regeneration') return '--'
    const direct = run.collected ?? run.totals?.collected ?? null
    if (typeof direct === 'number' && Number.isFinite(direct)) {
        return direct >= 0 ? `+${direct}` : String(direct)
    }
    const accounts = Array.isArray(run.accounts) ? run.accounts : []
    const knownAccounts = accounts.filter(a => a && a.pointsKnown !== false && typeof a.collected === 'number')
    if (knownAccounts.length > 0 && knownAccounts.length === accounts.length) {
        const sum = knownAccounts.reduce((acc, a) => acc + a.collected, 0)
        return sum >= 0 ? `+${sum}` : String(sum)
    }
    if (run.pointsKnown === false && accounts.length > 0) return '未知'
    return '--'
}

function renderHistory(runs) {
    const tbody = el('history-body')
    if (!runs?.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="muted">暂无执行记录</td></tr>'
        return
    }
    tbody.replaceChildren(
        ...runs.slice(0, 25).map(run => {
            const tr = document.createElement('tr')
            const cells = [
                formatTime(run.endedAt || run.startedAt),
                run.operation === 'session-regeneration' ? '会话登录' : '签到任务',
                run.exit?.status || run.status || '--',
                resolveHistoryCollected(run)
            ]
            for (const text of cells) {
                const td = document.createElement('td')
                td.textContent = text
                tr.appendChild(td)
            }
            return tr
        })
    )
}

function renderSchedule(sched) {
    state.schedule = sched
    el('sched-enabled').checked = Boolean(sched.enabled)
    el('sched-cron').value = sched.cron || '0 8 * * *'
    el('sched-skip-running').checked = sched.skipIfRunning !== false

    const parts = String(sched.cron || '')
        .trim()
        .split(/\s+/)
    if (parts.length === 5 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
        el('sched-time').value = `${parts[1].padStart(2, '0')}:${parts[0].padStart(2, '0')}`
    }

    el('kpi-schedule').textContent = sched.enabled ? sched.cron : '未开启'
    el('kpi-schedule-meta').textContent = `调度器: ${sched.backend || 'none'} · 时区: ${sched.timezone || 'UTC'}`
    el('schedule-backend-desc').textContent =
        `当前调度后端: ${sched.backend || '不可用'} · 时区: ${sched.timezone || 'UTC'} · 配置保存在 config/schedule.json`
    el('sched-meta-text').textContent = sched.writable
        ? sched.updatedAt
            ? `上次更新: ${formatTime(sched.updatedAt)}`
            : ''
        : '当前未开启 API_ALLOW_SCHEDULE_WRITE=true，只读'
    el('btn-save-schedule').disabled = !sched.writable
}

function renderConfig(cfgData, etag) {
    state.configRevision = etag || cfgData.revision || null
    const cfg = cfgData.config || {}
    el('cfg-rewards-mode').value = cfg.rewardsMode === 'api' ? 'api' : 'browser'
    el('cfg-clusters').value = String(cfg.clusters ?? 1)
    el('cfg-headless').checked = Boolean(cfg.headless)
    el('cfg-streak-protect').checked = cfg.ensureStreakProtection !== false

    const w = cfg.workers || {}
    el('cfg-worker-checkin').checked = w.doDailyCheckIn !== false
    el('cfg-worker-dailyset').checked = w.doDailySet !== false
    el('cfg-worker-promotions').checked = w.doMorePromotions !== false
    el('cfg-worker-read').checked = w.doReadToEarn !== false
    el('cfg-worker-desktop').checked = w.doDesktopSearch !== false
    el('cfg-worker-mobile').checked = w.doMobileSearch !== false
    el('cfg-meta-text').textContent = `配置路径: ${cfgData.path || 'config.json'}`
}

async function loadAllData() {
    const [statusRes, accountsRes, sessionsRes, pointsRes, historyRes, scheduleRes, logsRes] = await Promise.all([
        apiFetch('/status'),
        apiFetch('/accounts'),
        apiFetch('/sessions'),
        apiFetch('/points'),
        apiFetch('/history?limit=25'),
        apiFetch('/schedule'),
        apiFetch('/logs?limit=200')
    ])

    renderStatus(statusRes.data)
    state.accounts = accountsRes.data.accounts || []
    state.sessions = sessionsRes.data.sessions || []
    renderSchedule(scheduleRes.data)
    renderAccountsAndSessions()
    renderPoints(pointsRes.data)
    renderHistory(historyRes.data.runs || [])

    state.logs = logsRes.data.logs || []
    renderLogs()

    try {
        const cfgRes = await apiFetch('/config')
        renderConfig(cfgRes.data, cfgRes.etag)
    } catch (err) {
        el('cfg-meta-text').textContent = `配置读取提示: ${err.message}`
    }
}

function connectEventStream() {
    if (state.eventSource) {
        state.eventSource.close()
        state.eventSource = null
    }
    const qs = new URLSearchParams({ replay: '50' })
    if (state.token) qs.set('token', state.token)
    const es = new EventSource(`/events?${qs.toString()}`)
    state.eventSource = es

    const sseBadge = el('sse-badge')
    es.onopen = () => {
        sseBadge.dataset.connected = 'true'
        sseBadge.textContent = 'SSE 实时连接'
    }
    es.onerror = () => {
        sseBadge.dataset.connected = 'false'
        sseBadge.textContent = 'SSE 重连中…'
    }
    es.addEventListener('hello', ev => {
        renderStatus(JSON.parse(ev.data))
    })
    es.addEventListener('status', ev => {
        renderStatus(JSON.parse(ev.data))
        void apiFetch('/points')
            .then(r => renderPoints(r.data))
            .catch(() => {})
    })
    es.addEventListener('log', ev => {
        appendLogEntry(JSON.parse(ev.data))
    })
    es.addEventListener('prompt', ev => {
        const prompt = JSON.parse(ev.data)
        if (prompt) {
            el('prompt-banner-text').textContent = prompt.question
            el('prompt-banner').hidden = false
            showPromptDialog(prompt)
        } else {
            el('prompt-banner').hidden = true
        }
    })
    es.addEventListener('exit', () => {
        void loadAllData().catch(() => {})
    })
}

async function triggerSessionLogin(accountIndex, email) {
    try {
        await apiFetch('/sessions/regenerate', {
            method: 'POST',
            body: accountIndex ? { accountIndex, platform: 'both', fresh: false } : { platform: 'both', fresh: false }
        })
        showToast(email ? `已启动 ${email} 的浏览器登录流程` : '已启动全部账号登录流程', 'success')
    } catch (err) {
        showToast(err.message, 'error')
    }
}

async function triggerSingleRun(accountIndex, email) {
    try {
        await apiFetch('/start', { method: 'POST', body: { accountIndex } })
        showToast(`已启动 ${email} 的签到任务`, 'success')
    } catch (err) {
        showToast(err.message, 'error')
    }
}

async function clearAccountSession(email) {
    if (!confirm(`确认删除 ${email} 的已保存会话与指纹吗？`)) return
    try {
        await apiFetch(`/sessions/${encodeURIComponent(email)}`, { method: 'DELETE' })
        showToast(`已清除 ${email} 的本地会话`, 'success')
        await loadAllData()
    } catch (err) {
        showToast(err.message, 'error')
    }
}

async function deleteAccountSlot(acc) {
    if (!confirm(`确认删除账号 #${acc.index} (${acc.email}) 吗？`)) return
    try {
        await apiFetch(`/accounts/${acc.index}`, { method: 'DELETE' })
        showToast(`已删除账号 ${acc.email}`, 'success')
        await loadAllData()
    } catch (err) {
        showToast(err.message, 'error')
    }
}

function openAccountDialog(existing = null) {
    const dlg = el('dialog-account')
    el('account-form-error').hidden = true
    el('acct-index').value = existing ? String(existing.index) : ''
    el('dialog-account-title').textContent = existing ? `编辑账号 #${existing.index}` : '添加微软账号'
    el('acct-email').value = existing ? existing.email : ''
    el('acct-password').value = existing?.password ?? ''
    el('acct-password').placeholder = '可选，无密码模式可留空'
    el('acct-totp').value = existing?.totpSecret ?? ''
    el('acct-totp').placeholder = 'Base32 密钥（可选）'
    el('acct-recovery').value = existing?.recoveryEmail ?? ''
    el('acct-recovery').placeholder = 'recovery@example.com'
    el('acct-geo').value = existing?.geoLocale || 'auto'
    el('acct-lang').value = existing?.langCode || 'zh-CN'
    el('acct-proxy-url').value = existing?.proxy?.url || ''
    el('acct-proxy-port').value = existing?.proxy?.port || '0'
    el('acct-proxy-user').value = existing?.proxy?.username ?? ''
    el('acct-proxy-pass').value = existing?.proxy?.password ?? ''
    el('acct-proxy-http').checked = Boolean(existing?.proxy?.proxyHttp)
    el('acct-login-after-save').checked = !existing
    dlg.showModal()
}

function openImportCookiesDialog(email) {
    el('import-email').value = email
    el('import-email-display').value = email
    el('import-cookies-file').value = ''
    el('import-cookies-json').value = ''
    el('import-cookies-error').hidden = true
    el('dialog-import-cookies').showModal()
}

function bindEvents() {
    el('btn-token-modal').addEventListener('click', () => openTokenDialog())
    el('btn-clear-token').addEventListener('click', () => {
        state.token = ''
        localStorage.removeItem(TOKEN_KEY)
        el('token-input').value = ''
        showToast('已清除本地保存的令牌')
    })
    el('token-form').addEventListener('submit', async e => {
        e.preventDefault()
        const candidate = el('token-input').value.trim()
        state.token = candidate
        try {
            const { data } = await apiFetch('/health')
            localStorage.setItem(TOKEN_KEY, candidate)
            el('dialog-token').close()
            el('server-meta').textContent = `v${data.version} · 已连接`
            await loadAllData()
            connectEventStream()
            showToast('连接认证成功', 'success')
        } catch (err) {
            el('token-error').textContent = err.message
            el('token-error').hidden = false
        }
    })

    el('btn-start-run').addEventListener('click', async () => {
        try {
            await apiFetch('/start', { method: 'POST', body: {} })
            showToast('已触发全部账号签到任务', 'success')
        } catch (err) {
            showToast(err.message, 'error')
        }
    })

    el('btn-stop-run').addEventListener('click', async () => {
        try {
            await apiFetch('/stop', { method: 'POST', body: {} })
            showToast('已发送停止请求')
        } catch (err) {
            showToast(err.message, 'error')
        }
    })

    el('btn-refresh-overview').addEventListener('click', () => {
        void loadAllData()
            .then(() => showToast('状态已刷新'))
            .catch(err => showToast(err.message, 'error'))
    })

    el('log-level-filter').addEventListener('change', renderLogs)
    el('btn-clear-logs').addEventListener('click', () => {
        state.logs = []
        renderLogs()
    })

    el('btn-add-account').addEventListener('click', () => openAccountDialog(null))
    el('btn-regen-all').addEventListener('click', () => triggerSessionLogin(null, null))
    el('btn-open-prompt').addEventListener('click', () => showPromptDialog(state.status?.pendingPrompt))

    el('account-form').addEventListener('submit', async e => {
        e.preventDefault()
        const errEl = el('account-form-error')
        errEl.hidden = true

        const rawIndex = el('acct-index').value.trim()
        const isEdit = Boolean(rawIndex)
        const password = el('acct-password').value
        const totpSecret = el('acct-totp').value.trim()
        const recoveryEmail = el('acct-recovery').value.trim()
        const proxyUrl = el('acct-proxy-url').value.trim()

        const body = {
            email: el('acct-email').value.trim(),
            password,
            totpSecret,
            recoveryEmail,
            geoLocale: el('acct-geo').value.trim() || 'auto',
            langCode: el('acct-lang').value.trim() || 'en'
        }

        if (proxyUrl) {
            body.proxy = {
                url: proxyUrl,
                port: Number(el('acct-proxy-port').value || 0),
                username: el('acct-proxy-user').value.trim(),
                password: el('acct-proxy-pass').value,
                proxyHttp: el('acct-proxy-http').checked
            }
        } else if (isEdit) {
            body.proxy = null
        }

        try {
            const res = await apiFetch(isEdit ? `/accounts/${rawIndex}` : '/accounts', {
                method: isEdit ? 'PUT' : 'POST',
                body
            })
            el('dialog-account').close()
            showToast(`已保存账号 ${res.data.account.email}`, 'success')
            await loadAllData()
            if (el('acct-login-after-save').checked) {
                await triggerSessionLogin(res.data.account.index, res.data.account.email)
            }
        } catch (err) {
            errEl.textContent = err.message
            errEl.hidden = false
        }
    })

    el('import-cookies-file').addEventListener('change', async e => {
        const input = e.target
        const file = input.files?.[0]
        if (!file) return
        el('import-cookies-error').hidden = true
        el('import-cookies-json').value = await file.text()
    })

    el('import-cookies-form').addEventListener('submit', async e => {
        e.preventDefault()
        const errEl = el('import-cookies-error')
        errEl.hidden = true
        const rawText = el('import-cookies-json').value.trim()
        if (!rawText) {
            errEl.textContent = '请先粘贴 Cookies 内容。'
            errEl.hidden = false
            return
        }
        let payloadCookies = rawText
        if (rawText.startsWith('[') || rawText.startsWith('{')) {
            try {
                payloadCookies = JSON.parse(rawText)
            } catch {
                errEl.textContent = 'JSON 格式无效，请检查粘贴是否完整。'
                errEl.hidden = false
                return
            }
        }
        try {
            const { data } = await apiFetch('/sessions/import', {
                method: 'POST',
                body: {
                    email: el('import-email').value,
                    platform: el('import-platform').value,
                    cookies: payloadCookies
                }
            })
            el('dialog-import-cookies').close()
            showToast(
                `已导入 ${data.cookieCount} 条 Cookie (${(data.platforms || [data.platform]).join('+')}) 到 sessions.db`,
                'success'
            )
            await loadAllData()
        } catch (err) {
            errEl.textContent = err.message
            errEl.hidden = false
        }
    })

    el('prompt-form').addEventListener('submit', async e => {
        e.preventDefault()
        const errEl = el('prompt-error')
        errEl.hidden = true
        try {
            await apiFetch('/input', {
                method: 'POST',
                body: {
                    id: el('prompt-id').value || undefined,
                    value: el('prompt-value').value.trim()
                }
            })
            el('dialog-prompt').close()
            el('prompt-banner').hidden = true
            showToast('验证信息已提交', 'success')
        } catch (err) {
            errEl.textContent = err.message
            errEl.hidden = false
        }
    })

    // Sync time picker <-> cron input
    el('sched-time').addEventListener('change', e => {
        const [hh, mm] = e.target.value.split(':')
        if (hh !== undefined && mm !== undefined) {
            el('sched-cron').value = `${Number(mm)} ${Number(hh)} * * *`
        }
    })

    for (const btn of document.querySelectorAll('[data-cron]')) {
        btn.addEventListener('click', () => {
            const cron = btn.dataset.cron
            el('sched-cron').value = cron
            const parts = cron.split(' ')
            el('sched-time').value = `${parts[1].padStart(2, '0')}:${parts[0].padStart(2, '0')}`
            el('sched-enabled').checked = true
        })
    }

    el('schedule-form').addEventListener('submit', async e => {
        e.preventDefault()
        const excludedAccountIndexes = [...el('sched-excluded-list').querySelectorAll('input:checked')].map(cb =>
            Number(cb.value)
        )
        try {
            const { data } = await apiFetch('/schedule', {
                method: 'PUT',
                body: {
                    enabled: el('sched-enabled').checked,
                    cron: el('sched-cron').value.trim(),
                    skipIfRunning: el('sched-skip-running').checked,
                    excludedAccountIndexes
                }
            })
            renderSchedule(data)
            showToast(data.enabled ? `定时任务已保存: ${data.cron}` : '定时任务已关闭', 'success')
        } catch (err) {
            showToast(err.message, 'error')
        }
    })

    el('btn-sync-config').addEventListener('click', async () => {
        try {
            const { data } = await apiFetch('/config/sync', { method: 'POST', body: {} })
            showToast(data.patched ? `已补全 ${data.addedKeys.length} 项默认配置` : '配置已是最新', 'success')
            await loadAllData()
        } catch (err) {
            showToast(err.message, 'error')
        }
    })

    el('config-form').addEventListener('submit', async e => {
        e.preventDefault()
        const headers = state.configRevision ? { 'If-Match': state.configRevision } : {}
        try {
            const { data, etag } = await apiFetch('/config', {
                method: 'PATCH',
                headers,
                body: {
                    rewardsMode: el('cfg-rewards-mode').value,
                    clusters: Number(el('cfg-clusters').value || 1),
                    headless: el('cfg-headless').checked,
                    ensureStreakProtection: el('cfg-streak-protect').checked,
                    workers: {
                        doDailyCheckIn: el('cfg-worker-checkin').checked,
                        doDailySet: el('cfg-worker-dailyset').checked,
                        doMorePromotions: el('cfg-worker-promotions').checked,
                        doReadToEarn: el('cfg-worker-read').checked,
                        doDesktopSearch: el('cfg-worker-desktop').checked,
                        doMobileSearch: el('cfg-worker-mobile').checked
                    }
                }
            })
            renderConfig({ config: data.config, path: data.path }, etag || data.revision)
            showToast('运行配置已保存，下次任务生效', 'success')
        } catch (err) {
            showToast(err.message, 'error')
        }
    })
}

async function init() {
    setupTabs()
    setupLightDismissFallback()
    bindEvents()

    try {
        const { data } = await apiFetch('/health')
        state.authRequired = Boolean(data.authRequired)
        el('server-meta').textContent = `v${data.version} · 已连接${data.authRequired ? ' (已启用令牌认证)' : ''}`
        await loadAllData()
        connectEventStream()
    } catch (err) {
        el('server-meta').textContent = `未连接: ${err.message}`
        if (!state.token) {
            openTokenDialog()
        }
    }
}

void init()
