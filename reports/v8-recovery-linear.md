# SteerBrowser scenario corpus report

Generated: 2026-05-09T18:34:33.107Z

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

### 15-linear-features-spa — PASS (2954 ms)

- **Title**: Linear: features page → /plan client-side route
- **Category**: spa
- **Start URL**: https://linear.app/features
- **Final URL**: https://linear.app/plan
- **Description**: Linear is a SPA. From /features, click an in-page link to /plan and verify URL changes.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://linear.app/features) | PASS | 1558 |  | finalUrl=https://linear.app/features title=Features – Linear textLength=1143 linkCount=62 controlCount=73 agentNextAction=continue |
| plan-link.read | PASS | 67 |  | preview=/plan |
| navigate(https://linear.app/plan) | PASS | 1320 |  | finalUrl=https://linear.app/plan title=Linear Plan – Define the product direction textLength=5101 linkCount=64 controlCount=79 agentNextAction=continue |
| navigated-to-feature-subpage | PASS | 0 |  |  |
