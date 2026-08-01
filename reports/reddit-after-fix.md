# SteerBrowser scenario corpus report

Generated: 2026-05-09T18:40:01.131Z

## Summary

- Total scenarios: 1
- PASS: 0
- PARTIAL: 0
- FAIL: 1
- SKIP: 0

### By category

| category | pass | partial | fail | skip |
| --- | ---: | ---: | ---: | ---: |
| social | 0 | 0 | 1 | 0 |

### Root-cause distribution (failed/partial steps)

| root cause | count |
| --- | ---: |
| anti-bot-soft-gate | 2 |

## Scenarios

### 11-reddit-subreddit — FAIL (2187 ms)

- **Title**: Reddit: open r/programming and read post titles
- **Category**: social
- **Start URL**: https://www.reddit.com/r/programming/
- **Final URL**: https://www.reddit.com/r/programming/?solution=d1e4c8a47de7f04bd1e4c8a47de7f04b&js_challenge=1&token=bbbe4bf1c9a2b5160829c4be34da58610d85bc086ae3266669189f45e1ed71e6&jsc_orig_r=
- **Description**: Reddit fronted by anti-bot. Strict expectation: usable subreddit content. Used to surface the JS challenge gate when fingerprinting trips.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.reddit.com/r/programming/) | FAIL | 2182 | anti-bot-soft-gate | Anti-bot block detected: challenge:reddit-js-challenge |
| subreddit-not-on-challenge-gate | FAIL | 0 | anti-bot-soft-gate | url=https://www.reddit.com/r/programming/?solution=d1e4c8a47de7f04bd1e4c8a47de7f04b&js_challenge=1&token=bbbe4bf1c9a2b5160829c4be34da58610d85bc086ae3266669189f45e1ed71e6&jsc_orig_r= |
| post-titles.count | PASS | 1 |  | preview=6 |
| post-titles-present | PASS | 1 |  |  |
