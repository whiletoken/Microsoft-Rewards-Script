export function getProjectRoot(startDir?: string): string
export function resolveProjectFile(filename: string, root?: string): string | undefined
export function loadEnvFile(root: string): string | null
export function writeJsonAtomic(target: string, value: unknown, options?: { backup?: boolean }): { backupPath?: string }
export function writeTextAtomic(
    target: string,
    content: string,
    options?: { backup?: boolean; mode?: number }
): { backupPath?: string }
