# SteerBrowser scenario corpus report

Generated: 2026-05-09T18:34:07.761Z

## Summary

- Total scenarios: 1
- PASS: 0
- PARTIAL: 0
- FAIL: 1
- SKIP: 0

### By category

| category | pass | partial | fail | skip |
| --- | ---: | ---: | ---: | ---: |
| news | 0 | 0 | 1 | 0 |

### Root-cause distribution (failed/partial steps)

| root cause | count |
| --- | ---: |
| value-mismatch | 1 |

## Scenarios

### 12-bbc-news-headlines — FAIL (1328 ms)

- **Title**: BBC News: read 10 headlines from the front page
- **Category**: news
- **Start URL**: https://www.bbc.com/news
- **Final URL**: https://www.bbc.com/news
- **Description**: BBC home page — count and read headlines.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.bbc.com/news) | PASS | 1295 |  | finalUrl=https://www.bbc.com/news title=BBC News - Breaking news, video and the latest top stories f… textLength=22005 linkCount=165 controlCount=191 agentNextAction=continue |
| headlines.read | PASS | 30 |  | preview=[] |
| ten-headlines-readable | FAIL | 30 | value-mismatch | expectation false |
