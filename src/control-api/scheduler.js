import { buildExcludedAccountsEnv } from './accounts.js'
import { hasDockerCronBackend, matchesCronExpression, readSchedule } from './scheduleStore.js'

/**
 * Starts an in-process cron scheduler when running outside Docker (where /etc/cron.d template is absent).
 * @param {{ projectRoot: string, pm: import('./processManager.js').ProcessManager }} options
 */
export function startBuiltinScheduler({ projectRoot, pm }) {
    if (hasDockerCronBackend()) {
        return { stop: () => {}, refresh: () => {} }
    }

    let lastFiredKey = ''
    let timer = null

    const getMinuteKey = (date, timeZone) => {
        try {
            const fmt = new Intl.DateTimeFormat('sv-SE', {
                timeZone: timeZone || undefined,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            })
            return fmt.format(date)
        } catch {
            return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()} ${date.getHours()}:${date.getMinutes()}`
        }
    }

    const triggerScheduledRun = schedule => {
        if (pm.getStatus().state !== 'idle') {
            if (schedule.skipIfRunning) {
                pm.note('info', 'Scheduled run skipped because another run is already in progress.')
            } else {
                pm.note('warn', 'Scheduled run deferred/skipped because another run is currently active.')
            }
            return
        }
        try {
            const overrides = {}
            if (schedule.excludedAccountIndexes?.length) {
                const selection = buildExcludedAccountsEnv(schedule.excludedAccountIndexes)
                overrides.env = selection.env
            }
            pm.note('info', `Builtin scheduler triggering daily check-in (${schedule.cron}, TZ=${schedule.timezone}).`)
            pm.start(overrides)
        } catch (error) {
            pm.note('error', `Scheduled run failed to start: ${error instanceof Error ? error.message : String(error)}`)
        }
    }

    const tick = () => {
        let schedule
        try {
            schedule = readSchedule(projectRoot)
        } catch {
            return
        }
        if (!schedule.enabled || !schedule.cron) return

        const now = new Date()
        const tz = process.env.TZ || undefined
        const minuteKey = getMinuteKey(now, tz)
        if (minuteKey === lastFiredKey) return

        if (matchesCronExpression(schedule.cron, now, tz)) {
            lastFiredKey = minuteKey
            triggerScheduledRun(schedule)
        }
    }

    timer = setInterval(tick, 20_000)
    if (typeof timer.unref === 'function') timer.unref()

    return {
        stop: () => {
            if (timer) {
                clearInterval(timer)
                timer = null
            }
        },
        refresh: () => {
            lastFiredKey = ''
        }
    }
}
