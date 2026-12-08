import fs from 'node:fs'
import path from 'node:path'
import projectFiles from '../../scripts/lib/projectFiles.cjs'
import {
    accountIndexesFromEnv,
    envBool,
    envStrFrom,
    normalizeGeoLocale,
    normalizeLanguageCode
} from '../../scripts/lib/env.js'
import { containsControlCharacters, rejectUnknownFields, requestError } from './http.js'

const ACCOUNT_ENV_FIELDS = [
    'EMAIL',
    'PASSWORD',
    'TOTP_SECRET',
    'RECOVERY_EMAIL',
    'GEO_LOCALE',
    'LANG_CODE',
    'PROXY_HTTP',
    'PROXY_URL',
    'PROXY_PORT',
    'PROXY_USERNAME',
    'PROXY_PASSWORD',
    'SAVE_FINGERPRINT_MOBILE',
    'SAVE_FINGERPRINT_DESKTOP'
]

function formatEnvValue(value) {
    const str = String(value)
    if (!str.length) return ''
    if (/[\s#"']/.test(str)) {
        return `'${str.replace(/'/g, '')}'`
    }
    return str
}

function validateSafeString(value, label, { maxLength = 320, allowEmpty = false } = {}) {
    if (typeof value !== 'string') throw requestError(`${label} must be a string.`)
    const trimmed = value.trim()
    if (!allowEmpty && !trimmed) throw requestError(`${label} is required.`)
    if (trimmed.length > maxLength) throw requestError(`${label} exceeds maximum length (${maxLength}).`)
    if (containsControlCharacters(trimmed)) throw requestError(`${label} must not contain control characters.`)
    return trimmed
}

function validateEmail(value, label = 'Email') {
    const email = validateSafeString(value, label)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw requestError(`${label} must be a valid email address.`)
    return email
}

function validateGeoLocale(value) {
    if (value == null || value === '') return 'auto'
    const normalized = normalizeGeoLocale(validateSafeString(value, 'geoLocale', { maxLength: 16 }))
    if (normalized !== 'auto' && !/^[A-Z]{2}$/.test(normalized)) {
        throw requestError('geoLocale must be "auto" or a two-letter ISO country code (e.g. CN, US, NL).')
    }
    return normalized
}

function validateLangCode(value) {
    if (value == null || value === '') return 'en'
    const raw = validateSafeString(value, 'langCode', { maxLength: 32 })
    try {
        return normalizeLanguageCode(raw)
    } catch {
        throw requestError('langCode must be a valid BCP 47 language tag (e.g. zh-CN, en).')
    }
}

function validateProxy(proxy, existing) {
    if (proxy === null) {
        return { proxyHttp: false, url: '', port: 0, username: '', password: '' }
    }
    if (proxy === undefined) return existing
    if (typeof proxy !== 'object' || Array.isArray(proxy)) {
        throw requestError('`proxy` must be an object or null.')
    }
    rejectUnknownFields(proxy, ['url', 'port', 'username', 'password', 'keepPassword', 'clearPassword', 'proxyHttp'])

    const url =
        'url' in proxy
            ? validateSafeString(proxy.url ?? '', 'proxy.url', { maxLength: 512, allowEmpty: true })
            : existing.url
    if (url && !/^https?:\/\/|^socks[45]?:\/\//i.test(url)) {
        throw requestError('proxy.url must start with http://, https://, socks4://, or socks5://.')
    }

    let port = existing.port
    if ('port' in proxy) {
        if (proxy.port === null || proxy.port === '' || proxy.port === 0) {
            port = 0
        } else {
            const parsed = Number(proxy.port)
            if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65535) {
                throw requestError('proxy.port must be an integer between 1 and 65535.')
            }
            port = parsed
        }
    }

    const username =
        'username' in proxy
            ? validateSafeString(proxy.username ?? '', 'proxy.username', { maxLength: 256, allowEmpty: true })
            : existing.username

    let password = existing.password
    if (proxy.clearPassword === true) {
        password = ''
    } else if ('password' in proxy && proxy.password !== undefined) {
        const nextPassword = validateSafeString(proxy.password, 'proxy.password', {
            maxLength: 512,
            allowEmpty: true
        })
        if (nextPassword || proxy.keepPassword !== true) password = nextPassword
    }

    let proxyHttp = existing.proxyHttp
    if ('proxyHttp' in proxy) {
        if (typeof proxy.proxyHttp !== 'boolean') throw requestError('proxy.proxyHttp must be a boolean.')
        proxyHttp = proxy.proxyHttp
    }

    return { proxyHttp, url, port, username, password }
}

function readSlotFromEnv(index, sourceEnv = process.env) {
    const prefix = `ACCOUNT_${index}_`
    const email = envStrFrom(sourceEnv, `${prefix}EMAIL`)
    if (!email) return null
    return {
        index,
        email,
        password: envStrFrom(sourceEnv, `${prefix}PASSWORD`) ?? '',
        totpSecret: envStrFrom(sourceEnv, `${prefix}TOTP_SECRET`) ?? '',
        recoveryEmail: envStrFrom(sourceEnv, `${prefix}RECOVERY_EMAIL`) ?? '',
        geoLocale: normalizeGeoLocale(envStrFrom(sourceEnv, `${prefix}GEO_LOCALE`) ?? 'auto'),
        langCode: normalizeLanguageCode(envStrFrom(sourceEnv, `${prefix}LANG_CODE`) ?? 'en'),
        proxy: {
            proxyHttp: envBool(`${prefix}PROXY_HTTP`, false, sourceEnv),
            url: envStrFrom(sourceEnv, `${prefix}PROXY_URL`) ?? '',
            port: Number(envStrFrom(sourceEnv, `${prefix}PROXY_PORT`) ?? '0') || 0,
            username: envStrFrom(sourceEnv, `${prefix}PROXY_USERNAME`) ?? '',
            password: envStrFrom(sourceEnv, `${prefix}PROXY_PASSWORD`) ?? ''
        },
        saveFingerprint: {
            mobile: envBool(`${prefix}SAVE_FINGERPRINT_MOBILE`, true, sourceEnv),
            desktop: envBool(`${prefix}SAVE_FINGERPRINT_DESKTOP`, true, sourceEnv)
        }
    }
}

function slotToEnvEntries(slot) {
    const prefix = `ACCOUNT_${slot.index}_`
    /** @type {Array<[string, string]>} */
    const pairs = [[`${prefix}EMAIL`, slot.email]]
    if (slot.password) pairs.push([`${prefix}PASSWORD`, slot.password])
    if (slot.totpSecret) pairs.push([`${prefix}TOTP_SECRET`, slot.totpSecret])
    if (slot.recoveryEmail) pairs.push([`${prefix}RECOVERY_EMAIL`, slot.recoveryEmail])
    pairs.push([`${prefix}GEO_LOCALE`, slot.geoLocale])
    pairs.push([`${prefix}LANG_CODE`, slot.langCode])
    if (slot.proxy.url) {
        pairs.push([`${prefix}PROXY_HTTP`, String(slot.proxy.proxyHttp)])
        pairs.push([`${prefix}PROXY_URL`, slot.proxy.url])
        if (slot.proxy.port > 0) pairs.push([`${prefix}PROXY_PORT`, String(slot.proxy.port)])
        if (slot.proxy.username) pairs.push([`${prefix}PROXY_USERNAME`, slot.proxy.username])
        if (slot.proxy.password) pairs.push([`${prefix}PROXY_PASSWORD`, slot.proxy.password])
    }
    pairs.push([`${prefix}SAVE_FINGERPRINT_MOBILE`, String(slot.saveFingerprint.mobile)])
    pairs.push([`${prefix}SAVE_FINGERPRINT_DESKTOP`, String(slot.saveFingerprint.desktop)])
    return pairs
}

function applySlotToEnv(slot) {
    const prefix = `ACCOUNT_${slot.index}_`
    for (const suffix of ACCOUNT_ENV_FIELDS) {
        delete process.env[`${prefix}${suffix}`]
    }
    for (const [key, value] of slotToEnvEntries(slot)) {
        process.env[key] = value
    }
}

function clearSlotFromEnv(index) {
    const prefix = `ACCOUNT_${index}_`
    for (const suffix of ACCOUNT_ENV_FIELDS) {
        delete process.env[`${prefix}${suffix}`]
    }
    delete process.env[`${prefix}PROXY_AXIOS`]
}

function persistAccountStore(projectRoot) {
    const indexes = accountIndexesFromEnv(process.env)
    const lines = [
        '# Managed by Microsoft Rewards Control API / Web UI',
        '# Persisted under config/ so Docker container restarts retain accounts.',
        ''
    ]
    for (const index of indexes) {
        const slot = readSlotFromEnv(index, process.env)
        if (!slot) continue
        lines.push(`# Account ${index}`)
        for (const [key, value] of slotToEnvEntries(slot)) {
            lines.push(`${key}=${formatEnvValue(value)}`)
        }
        lines.push('')
    }

    const accountsEnvPath = path.join(projectRoot, 'config', 'accounts.env')
    projectFiles.writeTextAtomic(accountsEnvPath, lines.join('\n'), { mode: 0o600 })

    const dotEnvPath = path.join(projectRoot, '.env')
    if (fs.existsSync(dotEnvPath)) {
        try {
            fs.accessSync(dotEnvPath, fs.constants.W_OK)
            const existing = fs.readFileSync(dotEnvPath, 'utf8')
            const keptLines = existing
                .split(/\r?\n/)
                .filter(line => !/^\s*(?:#\s*)?ACCOUNT_[1-9][0-9]*_[A-Z0-9_]+\s*=/.test(line))
            while (keptLines.length && keptLines[keptLines.length - 1] === '') keptLines.pop()

            const accountSection = []
            for (const index of indexes) {
                const slot = readSlotFromEnv(index, process.env)
                if (!slot) continue
                accountSection.push(`# Account ${index}`)
                for (const [key, value] of slotToEnvEntries(slot)) {
                    accountSection.push(`${key}=${formatEnvValue(value)}`)
                }
                accountSection.push('')
            }
            const merged = [...keptLines, '', ...accountSection].join('\n').replace(/^\n+/, '')
            projectFiles.writeTextAtomic(dotEnvPath, merged.endsWith('\n') ? merged : `${merged}\n`, { mode: 0o600 })
        } catch {
            // In Docker, .env is usually absent or read-only; config/accounts.env is authoritative.
        }
    }

    return accountsEnvPath
}

function validateSaveFingerprint(input, existing) {
    if (input === undefined) return existing
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        throw requestError('`saveFingerprint` must be an object.')
    }
    rejectUnknownFields(input, ['mobile', 'desktop'])
    const mobile = 'mobile' in input ? Boolean(input.mobile) : existing.mobile
    const desktop = 'desktop' in input ? Boolean(input.desktop) : existing.desktop
    return { mobile, desktop }
}

/** @param {string} projectRoot @param {Record<string, unknown>} body @param {number | null} [targetIndex] */
export function upsertAccount(projectRoot, body, targetIndex = null) {
    rejectUnknownFields(body, [
        'email',
        'password',
        'keepPassword',
        'clearPassword',
        'totpSecret',
        'keepTotpSecret',
        'clearTotpSecret',
        'recoveryEmail',
        'clearRecoveryEmail',
        'geoLocale',
        'langCode',
        'proxy',
        'saveFingerprint'
    ])

    const indexes = accountIndexesFromEnv(process.env)
    let index = targetIndex
    if (index === null) {
        index = indexes.length ? Math.max(...indexes) + 1 : 1
    } else if (!Number.isSafeInteger(index) || index < 1) {
        throw requestError('Account slot index must be a positive integer.')
    }

    const loadedExisting = targetIndex !== null ? readSlotFromEnv(index, process.env) : null
    if (targetIndex !== null && !loadedExisting) {
        throw requestError(`Account slot ACCOUNT_${index} was not found.`, 'ACCOUNT_NOT_FOUND', 404)
    }

    const existing = loadedExisting ?? {
        index,
        email: '',
        password: '',
        totpSecret: '',
        recoveryEmail: '',
        geoLocale: 'auto',
        langCode: 'en',
        proxy: { proxyHttp: false, url: '', port: 0, username: '', password: '' },
        saveFingerprint: { mobile: true, desktop: true }
    }

    const email =
        'email' in body ? validateEmail(body.email) : existing.email ? existing.email : validateEmail(body.email)

    for (const otherIndex of indexes) {
        if (otherIndex === index) continue
        const otherEmail = envStrFrom(process.env, `ACCOUNT_${otherIndex}_EMAIL`)
        if (otherEmail && otherEmail.toLowerCase() === email.toLowerCase()) {
            throw requestError(
                `Account ${email} is already configured in slot ACCOUNT_${otherIndex}.`,
                'DUPLICATE',
                409
            )
        }
    }

    let password = existing.password
    if (body.clearPassword === true) {
        password = ''
    } else if ('password' in body && body.password !== undefined) {
        const nextPassword = validateSafeString(body.password, 'password', { maxLength: 512, allowEmpty: true })
        if (nextPassword || body.keepPassword !== true) password = nextPassword
    }

    let totpSecret = existing.totpSecret
    if (body.clearTotpSecret === true) {
        totpSecret = ''
    } else if ('totpSecret' in body && body.totpSecret !== undefined) {
        const nextSecret = validateSafeString(body.totpSecret, 'totpSecret', {
            maxLength: 256,
            allowEmpty: true
        }).replace(/\s+/g, '')
        if (nextSecret || body.keepTotpSecret !== true) totpSecret = nextSecret
    }

    let recoveryEmail = existing.recoveryEmail
    if (body.clearRecoveryEmail === true) {
        recoveryEmail = ''
    } else if ('recoveryEmail' in body && body.recoveryEmail !== undefined) {
        const raw = validateSafeString(body.recoveryEmail, 'recoveryEmail', { allowEmpty: true })
        recoveryEmail = raw ? validateEmail(raw, 'recoveryEmail') : ''
    }

    const geoLocale = 'geoLocale' in body ? validateGeoLocale(body.geoLocale) : existing.geoLocale
    const langCode = 'langCode' in body ? validateLangCode(body.langCode) : existing.langCode
    const proxy = validateProxy(body.proxy, existing.proxy)
    const saveFingerprint = validateSaveFingerprint(body.saveFingerprint, existing.saveFingerprint)

    const nextSlot = {
        index,
        email,
        password,
        totpSecret,
        recoveryEmail,
        geoLocale,
        langCode,
        proxy,
        saveFingerprint
    }

    applySlotToEnv(nextSlot)
    const storedAt = persistAccountStore(projectRoot)

    return {
        created: targetIndex === null,
        storedAt,
        account: {
            index: nextSlot.index,
            email: nextSlot.email,
            password: nextSlot.password,
            totpSecret: nextSlot.totpSecret,
            recoveryEmail: nextSlot.recoveryEmail,
            geoLocale: nextSlot.geoLocale,
            langCode: nextSlot.langCode,
            proxy: nextSlot.proxy.url ? nextSlot.proxy : null,
            hasPassword: Boolean(nextSlot.password),
            hasTotp: Boolean(nextSlot.totpSecret),
            hasRecoveryEmail: Boolean(nextSlot.recoveryEmail),
            saveFingerprint: nextSlot.saveFingerprint
        }
    }
}

/** @param {string} projectRoot @param {number} index */
export function removeAccount(projectRoot, index) {
    if (!Number.isSafeInteger(index) || index < 1) {
        throw requestError('Account slot index must be a positive integer.')
    }
    const existing = readSlotFromEnv(index, process.env)
    if (!existing) {
        throw requestError(`Account slot ACCOUNT_${index} was not found.`, 'ACCOUNT_NOT_FOUND', 404)
    }

    clearSlotFromEnv(index)
    const storedAt = persistAccountStore(projectRoot)
    return {
        deleted: true,
        index,
        email: existing.email,
        storedAt
    }
}
