import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { FingerprintGenerator } from 'fingerprint-generator'
import {
    getSessionDbPath,
    openSessionDb,
    ensureSessionSchema,
    closeSessionDb,
    clearSessionRows
} from '../../scripts/lib/sessionDatabase.cjs'

function cookieCount(storageState) {
    if (!storageState) return 0
    try {
        const parsed = JSON.parse(storageState)
        return Array.isArray(parsed?.cookies) ? parsed.cookies.length : 0
    } catch {
        return null
    }
}

function toSession(row) {
    const updatedAt = Number(row.updated_at)
    const updatedDate = new Date(updatedAt)
    return {
        email: row.email,
        platform: row.platform,
        updatedAt:
            Number.isFinite(updatedAt) && !Number.isNaN(updatedDate.getTime()) ? updatedDate.toISOString() : null,
        hasStorageState: Boolean(row.storage_state),
        hasFingerprint: Boolean(row.fingerprint),
        cookieCount: cookieCount(row.storage_state)
    }
}

export function listStoredSessions(projectRoot, sessionPath) {
    const { dbPath, exists } = getSessionDbPath(projectRoot, sessionPath)
    if (!exists) {
        return { databaseExists: false, sessions: [], count: 0, accounts: 0 }
    }

    const db = openSessionDb(dbPath, { readonly: true })
    try {
        const rows = db
            .prepare(
                `SELECT email, platform, storage_state, fingerprint, updated_at
                 FROM sessions
                 ORDER BY LOWER(email), platform`
            )
            .all()
        return {
            databaseExists: true,
            sessions: rows.map(toSession),
            count: rows.length,
            accounts: new Set(rows.map(row => String(row.email).toLowerCase())).size
        }
    } finally {
        closeSessionDb(db)
    }
}

export function deleteStoredSessions(projectRoot, sessionPath, email) {
    const { dbPath, exists } = getSessionDbPath(projectRoot, sessionPath)
    if (!exists) return { found: false, removed: 0, email, platforms: [] }

    const db = openSessionDb(dbPath)
    try {
        const matches = db
            .prepare('SELECT email, platform FROM sessions WHERE LOWER(email) = LOWER(?) ORDER BY platform')
            .all(email)

        if (!matches.length) return { found: false, removed: 0, email, platforms: [] }

        const removed = clearSessionRows(db, email)

        return {
            found: true,
            removed,
            email: matches[0]?.email ?? email,
            platforms: [...new Set(matches.map(row => row.platform))]
        }
    } finally {
        closeSessionDb(db, { checkpoint: true })
    }
}

function normalizeSameSite(value) {
    if (typeof value !== 'string') return 'Lax'
    const lower = value.trim().toLowerCase()
    if (lower === 'strict') return 'Strict'
    if (lower === 'none' || lower === 'no_restriction') return 'None'
    return 'Lax'
}

/** @param {unknown} rawCookies */
export function normalizeImportedCookies(rawCookies) {
    const list = Array.isArray(rawCookies)
        ? rawCookies
        : rawCookies &&
            typeof rawCookies === 'object' &&
            Array.isArray(/** @type {{ cookies?: unknown }} */ (rawCookies).cookies)
          ? /** @type {{ cookies: unknown[] }} */ (rawCookies).cookies
          : null

    if (!list) {
        throw Object.assign(
            new Error('Cookies must be a JSON array or a storageState object with a `cookies` array.'),
            {
                code: 'BAD_REQUEST'
            }
        )
    }

    const normalized = []
    for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const c = /** @type {Record<string, unknown>} */ (item)
        const name = typeof c.name === 'string' ? c.name.trim() : ''
        const value = typeof c.value === 'string' ? c.value : ''
        const domain = typeof c.domain === 'string' ? c.domain.trim() : ''
        if (!name || !domain) continue

        const rawExp = c.expires ?? c.expirationDate
        let expires = -1
        if (typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > 0) {
            expires = rawExp > 1e12 ? Math.floor(rawExp / 1000) : rawExp
        }

        const sameSite = normalizeSameSite(c.sameSite)
        const secure = sameSite === 'None' ? true : Boolean(c.secure)

        normalized.push({
            name,
            value,
            domain,
            path: typeof c.path === 'string' && c.path.trim() ? c.path.trim() : '/',
            expires,
            httpOnly: Boolean(c.httpOnly),
            secure,
            sameSite
        })
    }
    return normalized
}

async function buildMatchingFingerprint(projectRoot, account, isMobile, resolvedRegion) {
    const distFile = (...parts) => pathToFileURL(path.join(projectRoot, 'dist', ...parts)).href
    const [sessionStateMod, userAgentMod, appIdentityMod, localeMod] = await Promise.all([
        import(distFile('session', 'SessionState.js')),
        import(distFile('browser', 'UserAgent.js')),
        import(distFile('rewards', 'app', 'AppIdentity.js')),
        import(distFile('util', 'Locale.js'))
    ]).catch(() => {
        throw Object.assign(new Error('Build artifacts are missing; run `npm run build` first.'), {
            code: 'BUILD_REQUIRED'
        })
    })

    const locale = localeMod.resolveAccountLocale(account, resolvedRegion)
    const userAgentManager = new userAgentMod.UserAgentManager({
        appIdentity: appIdentityMod.createAppIdentity(account.email)
    })
    userAgentManager.setEngineVersion('136.0.0.0')
    const rawFingerprint = new FingerprintGenerator().getFingerprint({
        devices: isMobile ? ['mobile'] : ['desktop'],
        operatingSystems: isMobile ? ['android'] : ['windows'],
        browsers: [{ name: 'chrome' }],
        locales: locale.acceptedLocales
    })
    const fingerprint = await userAgentManager.updateFingerprintUserAgent(rawFingerprint, isMobile)
    return {
        fingerprint,
        createSessionState: sessionStateMod.createSessionState,
        userAgentManager,
        fingerprintMatchesLocale: localeMod.fingerprintMatchesLocale,
        locale
    }
}

/** @param {string} projectRoot @param {string} sessionPath @param {{ email: string, geoLocale: string, langCode: string }} account @param {'desktop' | 'mobile'} platform @param {unknown} rawCookies */
export async function importStoredSession(projectRoot, sessionPath, account, platform, rawCookies) {
    const isMobile = platform === 'mobile'
    const normalizedCookies = normalizeImportedCookies(rawCookies)

    const sessionDir = path.resolve(projectRoot, sessionPath)
    fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
    const dbPath = path.join(sessionDir, 'sessions.db')

    const db = openSessionDb(dbPath)
    try {
        ensureSessionSchema(db)
        const metaRow = db
            .prepare('SELECT resolved_region FROM account_metadata WHERE LOWER(email) = LOWER(?)')
            .get(account.email)
        const resolvedRegion = metaRow?.resolved_region ?? undefined

        const {
            fingerprint: generatedFingerprint,
            createSessionState,
            userAgentManager,
            fingerprintMatchesLocale,
            locale
        } = await buildMatchingFingerprint(projectRoot, account, isMobile, resolvedRegion)

        const storageState = createSessionState(normalizedCookies)
        if (!storageState.cookies.length) {
            throw Object.assign(
                new Error('No valid unexpired Microsoft/Bing/MSN cookies were found in the imported payload.'),
                { code: 'BAD_REQUEST' }
            )
        }

        const existingRow = db
            .prepare('SELECT fingerprint FROM sessions WHERE LOWER(email) = LOWER(?) AND platform = ?')
            .get(account.email, platform)
        let fingerprintToStore = generatedFingerprint
        if (existingRow?.fingerprint) {
            try {
                const parsed = JSON.parse(String(existingRow.fingerprint))
                if (userAgentManager.matchesFingerprint(parsed, isMobile) && fingerprintMatchesLocale(parsed, locale)) {
                    fingerprintToStore = parsed
                }
            } catch {
                // Regenerate fingerprint when stored one is invalid
            }
        }

        const now = Date.now()
        db.prepare(
            `INSERT INTO sessions (email, platform, storage_state, fingerprint, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(email, platform)
             DO UPDATE SET storage_state = excluded.storage_state, fingerprint = excluded.fingerprint, updated_at = excluded.updated_at`
        ).run(account.email, platform, JSON.stringify(storageState), JSON.stringify(fingerprintToStore), now)

        return {
            imported: true,
            email: account.email,
            platform,
            cookieCount: storageState.cookies.length,
            updatedAt: new Date(now).toISOString()
        }
    } finally {
        closeSessionDb(db, { checkpoint: true })
    }
}
