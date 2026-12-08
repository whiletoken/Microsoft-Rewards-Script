import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

/**
 * Builds an uncompressed (STORE) ZIP archive buffer from a directory of files.
 * @param {string} dirPath
 * @returns {Buffer}
 */
export function buildZipFromDirectory(dirPath) {
    const entries = fs
        .readdirSync(dirPath, { withFileTypes: true })
        .filter(item => item.isFile())
        .sort((a, b) => a.name.localeCompare(b.name))

    /** @type {Buffer[]} */
    const localChunks = []
    /** @type {Buffer[]} */
    const centralChunks = []
    let offset = 0

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8')
        const data = fs.readFileSync(path.join(dirPath, entry.name))
        const crc = zlib.crc32(data) >>> 0

        const localHeader = Buffer.alloc(30)
        localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
        localHeader.writeUInt16LE(20, 4) // Version needed (2.0)
        localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
        localHeader.writeUInt16LE(0, 8) // Compression: STORE
        localHeader.writeUInt16LE(0, 10) // Mod time
        localHeader.writeUInt16LE(0, 12) // Mod date
        localHeader.writeUInt32LE(crc, 14)
        localHeader.writeUInt32LE(data.length, 18)
        localHeader.writeUInt32LE(data.length, 22)
        localHeader.writeUInt16LE(nameBuf.length, 26)
        localHeader.writeUInt16LE(0, 28) // Extra length

        localChunks.push(localHeader, nameBuf, data)

        const centralHeader = Buffer.alloc(46)
        centralHeader.writeUInt32LE(0x02014b50, 0) // Central directory header signature
        centralHeader.writeUInt16LE(20, 4) // Version made by
        centralHeader.writeUInt16LE(20, 6) // Version needed
        centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 filename flag
        centralHeader.writeUInt16LE(0, 10) // Compression: STORE
        centralHeader.writeUInt16LE(0, 12) // Mod time
        centralHeader.writeUInt16LE(0, 14) // Mod date
        centralHeader.writeUInt32LE(crc, 16)
        centralHeader.writeUInt32LE(data.length, 20)
        centralHeader.writeUInt32LE(data.length, 24)
        centralHeader.writeUInt16LE(nameBuf.length, 28)
        centralHeader.writeUInt16LE(0, 30) // Extra length
        centralHeader.writeUInt16LE(0, 32) // Comment length
        centralHeader.writeUInt16LE(0, 34) // Disk number
        centralHeader.writeUInt16LE(0, 36) // Internal attrs
        centralHeader.writeUInt32LE(0, 38) // External attrs
        centralHeader.writeUInt32LE(offset, 42)

        centralChunks.push(centralHeader, nameBuf)
        offset += localHeader.length + nameBuf.length + data.length
    }

    const centralDir = Buffer.concat(centralChunks)
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(entries.length, 8)
    eocd.writeUInt16LE(entries.length, 10)
    eocd.writeUInt32LE(centralDir.length, 12)
    eocd.writeUInt32LE(offset, 16)
    eocd.writeUInt16LE(0, 20)

    return Buffer.concat([...localChunks, centralDir, eocd])
}
