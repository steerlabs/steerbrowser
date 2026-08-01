# SteerBrowser scenario corpus report

Generated: 2026-05-09T18:34:29.891Z

## Summary

- Total scenarios: 1
- PASS: 1
- PARTIAL: 0
- FAIL: 0
- SKIP: 0

### By category

| category | pass | partial | fail | skip |
| --- | ---: | ---: | ---: | ---: |
| spa | 1 | 0 | 0 | 0 |

### Root-cause distribution (failed/partial steps)

| root cause | count |
| --- | ---: |

## Scenarios

### 13-vercel-docs-spa-nav — PASS (3391 ms)

- **Title**: Vercel docs: navigate to nested page
- **Category**: spa
- **Start URL**: https://vercel.com/docs
- **Final URL**: https://vercel.com/docs/getting-started-with-vercel
- **Description**: Open /docs, click into a known sub-page, verify URL and content moved.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://vercel.com/docs) | PASS | 1728 |  | finalUrl=https://vercel.com/docs title=Vercel Documentation textLength=8853 linkCount=231 controlCount=278 agentNextAction=continue |
| nav-anchor.read | PASS | 39 |  | preview=/docs/getting-started-with-vercel |
| navigate(https://vercel.com/docs/getting-started-with-vercel) | PASS | 1616 |  | finalUrl=https://vercel.com/docs/getting-started-with-vercel title=Getting started with Vercel textLength=8462 linkCount=206 controlCount=271 agentNextAction=continue |
| docs-nav-anchor-found | PASS | 1658 |  |  |
