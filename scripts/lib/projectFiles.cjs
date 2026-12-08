const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function getProjectRoot(startDir = process.cwd()) {
    let dir = path.resolve(startDir)
    let nearest
    while (true) {
        const file = path.join(dir, 'package.json')
        if (fs.existsSync(file)) {
            nearest ??= dir
            try {
                if (JSON.parse(fs.readFileSync(file, 'utf8')).name) return dir
            } catch {
                /* Continue to the parent project when package metadata is incomplete. */
            }
        }
        const parent = path.dirname(dir)
        if (parent === dir) break
        dir = parent
    }
    if (nearest) return nearest
    throw new Error('Could not locate project root (package.json not found)')
}

function resolveProjectFile(filename, root = getProjectRoot()) {
    return [
        path.resolve(process.cwd(), filename),
        path.join(root, filename),
        path.join(root, 'dist', filename),
        path.join(root, 'src', filename)
    ].find(file => fs.existsSync(file))
}

function parseEnvLines(content) {
    const entries = []
    for (const line of content.split(/\r?\n/)) {
        const text = line.trim()
        if (!text || text.startsWith('#')) continue
        const separator = text.indexOf('=')
        if (separator < 1) continue
        const key = text.slice(0, separator).trim()
        let value = text.slice(separator + 1).trim()
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
            value = value.slice(1, -1)
        entries.push([key, value])
    }
    return entries
}

function resolveAccountsEnvFile(root = getProjectRoot()) {
    const candidates = [
        path.join(root, 'config', 'accounts.env'),
        path.resolve(process.cwd(), 'config', 'accounts.env')
    ]
    return candidates.find(file => fs.existsSync(file)) ?? null
}

function loadEnvFile(root) {
    const file = resolveProjectFile('.env', root)
    if (file) {
        for (const [key, value] of parseEnvLines(fs.readFileSync(file, 'utf8'))) {
            if (process.env[key] === undefined) process.env[key] = value
        }
    }
    const accountsFile = resolveAccountsEnvFile(root)
    if (accountsFile) {
        for (const key of Object.keys(process.env)) {
            if (/^ACCOUNT_\d+_/.test(key)) delete process.env[key]
        }
        for (const [key, value] of parseEnvLines(fs.readFileSync(accountsFile, 'utf8'))) {
            if (/^ACCOUNT_\d+_/.test(key)) process.env[key] = value
        }
    }
    return file ?? accountsFile
}

function writeTextAtomic(requested, content, { backup = false, mode = 0o600 } = {}) {
    const target = fs.existsSync(requested) ? fs.realpathSync(requested) : requested
    fs.mkdirSync(path.dirname(target), { recursive: true })
    let backupPath
    if (backup && fs.existsSync(target)) {
        backupPath = `${target}.bak`
        fs.copyFileSync(target, backupPath)
        try {
            fs.chmodSync(backupPath, mode)
        } catch {
            // Ignore on platforms where chmod is a no-op
        }
    }
    const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
    try {
        fs.writeFileSync(tmp, content, { mode, flag: 'wx' })
        fs.renameSync(tmp, target)
    } finally {
        fs.rmSync(tmp, { force: true })
    }
    return { backupPath }
}

function writeJsonAtomic(requested, value, { backup = true } = {}) {
    return writeTextAtomic(requested, JSON.stringify(value, null, 2) + '\n', { backup, mode: 0o600 })
}

module.exports = { getProjectRoot, resolveProjectFile, loadEnvFile, writeJsonAtomic, writeTextAtomic }
