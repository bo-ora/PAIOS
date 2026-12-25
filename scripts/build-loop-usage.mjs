// Reads a Claude Code `--output-format stream-json` file and reports, as one
// line of JSON, what the build loop needs to keep the build inside the
// subscription's included usage: how full each usage window is, whether any
// request was served from paid usage credits, and how the session ended.
//
// Usage: node scripts/build-loop-usage.mjs <stream-json file>

import { readFileSync } from 'node:fs';

const CREDIT_TEXT =
    /usage credits? (ran out|required)|requires usage credits|switching to usage credits|out of usage credits|credit balance is too low|monthly spend limit/i;
const LIMIT_TEXT = /hit your [a-z0-9 ]*limit|usage limit reached/i;

function scan(text) {
    const report = {
        events: 0,
        utilization: 0,
        window: null,
        resetsAt: null,
        usingCredits: false,
        ended: false,
        isError: false,
        limitText: false,
        creditText: false,
    };
    for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        let event;
        try {
            event = JSON.parse(line);
        } catch {
            continue;
        }
        if (event.type === 'rate_limit_event' && event.rate_limit_info) {
            const info = event.rate_limit_info;
            report.events += 1;
            if (info.isUsingOverage === true) report.usingCredits = true;
            const windows = info.unifiedWindows ?? {};
            for (const [name, window] of Object.entries(windows)) {
                const used = Number(window?.utilization ?? 0);
                if (used >= report.utilization) {
                    report.utilization = used;
                    report.window = name;
                    report.resetsAt = window?.resetsAt ?? null;
                }
            }
            // "allowed_warning" still serves requests: the window is nearly full.
            // Any other status that is not "allowed" refuses them: it is full.
            // A status this tool does not know is read as a refusal, the safe side.
            if (typeof info.status === 'string' && info.status !== 'allowed') {
                const floor = info.status === 'allowed_warning' ? 0.99 : 1;
                report.utilization = Math.max(report.utilization, floor);
                report.window ??= info.rateLimitType ?? null;
                report.resetsAt ??= info.resetsAt ?? null;
            }
        }
        const credit = event?.message?.usage?.fallback_credit ?? event?.usage?.fallback_credit;
        if (credit !== undefined && credit !== null) report.usingCredits = true;
        if (event.type === 'result') {
            report.ended = true;
            report.isError = event.is_error === true;
            const result = String(event.result ?? '');
            if (LIMIT_TEXT.test(result)) report.limitText = true;
            if (CREDIT_TEXT.test(result)) report.creditText = true;
        }
        if (event.type === 'system' && CREDIT_TEXT.test(JSON.stringify(event))) {
            report.creditText = true;
        }
    }
    return report;
}

let text = '';
try {
    text = readFileSync(process.argv[2] ?? '', 'utf8');
} catch {
    // A file that does not exist yet reads as no events.
}
console.log(JSON.stringify(scan(text)));
