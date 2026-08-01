# SteerBrowser scenario corpus report

Generated: 2026-05-10T19:06:18.076Z

## Summary

- Total scenarios: 1
- PASS: 1
- PARTIAL: 0
- FAIL: 0
- SKIP: 0

### By category

| category | pass | partial | fail | skip |
| --- | ---: | ---: | ---: | ---: |
| media | 1 | 0 | 0 | 0 |

### Root-cause distribution (failed/partial steps)

| root cause | count |
| --- | ---: |

## Scenarios

### 16-twitch-directory — PASS (8490 ms)

- **Title**: Twitch: top games directory has thumbnails
- **Category**: media
- **Start URL**: https://www.twitch.tv/directory
- **Final URL**: https://www.twitch.tv/directory
- **Description**: Twitch is a heavy React SPA. Open /directory and check that the games grid hydrated.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.twitch.tv/directory) | PASS | 7707 |  | finalUrl=https://www.twitch.tv/directory title=Twitch textLength=1490 linkCount=19 controlCount=39 agentNextAction=continue |
| directory.read | PASS | 778 |  | preview={"cards":0,"loginWall":true} |
| game-cards-or-login-wall | PASS | 778 |  |  |
