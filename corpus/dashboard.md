# SteerBrowser Compatibility Dashboard
## 2026-04-11

### Overall
| Metric | Value |
|--------|-------|
| Total sites | 50 |
| Pass rate | 64.0% |
| Edge-emulated success | 64.0% (of 50 routed) |
| Native success | n/a |
| Oracle fallback | 8.0% |
| Anti-bot block rate | 6.0% |
| Avg page load | 0.7s |
| P95 page load | 1.3s |

### By Category
| Category | Total | Pass | Fail | Block | Rate |
|----------|-------|------|------|-------|------|
| search | 30 | 12 | 15 | 3 | 40.0% |
| docs-reference | 20 | 20 | 0 | 0 | 100.0% |

### Anti-Bot Breakdown
| Provider | Sites | Passed | Blocked | Rate |
|----------|-------|--------|---------|------|
| cloudflare-turnstile | 3 | 3 | 0 | 100.0% |
| cloudflare | 3 | 0 | 3 | 0.0% |

### Trend (last 7 runs)
| Date | Pass | Fail | Block | Rate |
|------|------|------|-------|------|
| 04-11 | 9 | 1 | 0 | 90.0% |
| 04-11 | 15 | 12 | 3 | 50.0% |
| 04-11 | 6 | 4 | 0 | 60.0% |
| 04-11 | 5 | 5 | 0 | 50.0% |
| 04-11 | 48 | 2 | 0 | 96.0% |
| 04-11 | 48 | 2 | 0 | 96.0% |
| 04-11 | 32 | 15 | 3 | 64.0% |

### Failure Analysis
Top 10 failure reasons:
1. timeout: Timed out after 30000ms (9 sites)
2. validation-failure: stats.searchFieldPresent expected true but saw false (6 sites)
3. anti-bot: Challenge detected: cloudflare (3 sites)

### Router Accuracy
| Decision | Correct | Wrong | Accuracy |
|----------|---------|-------|----------|
| edge-emulated | 0 | 0 | 0.0% |
| native | 0 | 0 | 0.0% |
| oracle | 0 | 0 | 0.0% |
