# SteerBrowser scenario corpus report

Generated: 2026-05-09T18:28:16.945Z

## Summary

- Total scenarios: 20
- PASS: 12
- PARTIAL: 0
- FAIL: 8
- SKIP: 0

### By category

| category | pass | partial | fail | skip |
| --- | ---: | ---: | ---: | ---: |
| smoke | 1 | 0 | 0 | 0 |
| content-read | 1 | 0 | 1 | 0 |
| form-submit | 2 | 0 | 0 | 0 |
| search-engine | 1 | 0 | 1 | 0 |
| ecommerce | 1 | 0 | 1 | 0 |
| code-host | 1 | 0 | 0 | 0 |
| docs | 2 | 0 | 0 | 0 |
| qa-site | 1 | 0 | 0 | 0 |
| social | 1 | 0 | 0 | 0 |
| news | 1 | 0 | 1 | 0 |
| spa | 0 | 0 | 2 | 0 |
| media | 0 | 0 | 1 | 0 |
| local | 0 | 0 | 1 | 0 |

### Root-cause distribution (failed/partial steps)

| root cause | count |
| --- | ---: |
| anti-bot-block | 3 |
| action-no-effect | 1 |
| extraction-shape | 1 |
| value-mismatch | 5 |
| harness-error | 3 |

## Scenarios

### 01-example-com-baseline — PASS (188 ms)

- **Title**: example.com loads with title and link
- **Category**: smoke
- **Start URL**: https://example.com
- **Final URL**: https://example.com/
- **Description**: The simplest possible probe — confirms the engine still serves trivial pages quickly.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://example.com) | PASS | 168 |  | finalUrl=https://example.com/ title=Example Domain textLength=125 linkCount=1 controlCount=1 agentNextAction=continue |
| title.read | PASS | 15 |  | preview=Example Domain |
| title-equals-Example-Domain | PASS | 15 |  |  |
| iana-link.locate | PASS | 2 |  | preview=true |
| iana-link-present | PASS | 3 |  |  |

### 02-wikipedia-article-read — FAIL (454 ms)

- **Title**: Wikipedia: read JavaScript article body
- **Category**: content-read
- **Start URL**: https://en.wikipedia.org/wiki/JavaScript
- **Final URL**: https://en.wikipedia.org/wiki/JavaScript
- **Description**: Open a long Wikipedia article and pull the lead paragraph plus first three section headings.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://en.wikipedia.org/wiki/JavaScript) | PASS | 440 |  | finalUrl=https://en.wikipedia.org/wiki/JavaScript title=JavaScript - Wikipedia textLength=66196 linkCount=1760 controlCount=1798 agentNextAction=continue |
| lead-paragraph.read | PASS | 4 |  | preview=JavaScript (JS)[a] is a programming language and core techno… |
| lead-paragraph-mentions-javascript | PASS | 0 |  |  |
| section-headings.read | PASS | 4 |  | preview=[] |
| section-headings-present | FAIL | 4 | value-mismatch | expectation false |

### 03-wikipedia-search-flow — PASS (682 ms)

- **Title**: Wikipedia: fill search box, submit, land on article
- **Category**: form-submit
- **Start URL**: https://en.wikipedia.org/wiki/Main_Page
- **Final URL**: https://en.wikipedia.org/wiki/Main_Page
- **Description**: Fill the article search input, submit the form, and verify the next page is a topic article.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://en.wikipedia.org/wiki/Main_Page) | PASS | 125 |  | finalUrl=https://en.wikipedia.org/wiki/Main_Page title=Wikipedia, the free encyclopedia textLength=11842 linkCount=646 controlCount=672 agentNextAction=continue |
| search.fill.locate | PASS | 3 |  | preview=#searchInput |
| search.fill.click | PASS | 4 |  |  |
| search.fill.fill | PASS | 3 |  |  |
| search.fill.readback | PASS | 3 |  | preview=Anthropic |
| search.fill | PASS | 0 |  | selector=#searchInput |
| search.submit | PASS | 541 |  |  |
| search-navigated-away | PASS | 0 |  |  |

### 04-duckduckgo-search — PASS (1172 ms)

- **Title**: DuckDuckGo: search query, parse top result link
- **Category**: search-engine
- **Start URL**: https://html.duckduckgo.com/html/?q=anthropic+claude
- **Final URL**: https://html.duckduckgo.com/html/?q=anthropic+claude
- **Description**: Submit a search via the noscript HTML endpoint and confirm the top result link host.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://html.duckduckgo.com/html/?q=anthropic+claude) | PASS | 1132 |  | finalUrl=https://html.duckduckgo.com/html/?q=anthropic+claude title=anthropic claude at DuckDuckGo textLength=4085 linkCount=45 controlCount=60 agentNextAction=continue |
| top-result.read | PASS | 38 |  | preview={"href":"https://duckduckgo.com/l/?uddg=https%3A%2F%2Fclaude… |
| top-result-has-href | PASS | 0 |  |  |
| top-result-mentions-anthropic | PASS | 0 |  |  |

### 05-hacker-news-read-and-comment-link — PASS (272 ms)

- **Title**: Hacker News: top story title plus its comments link
- **Category**: content-read
- **Start URL**: https://news.ycombinator.com/news
- **Final URL**: https://news.ycombinator.com/news
- **Description**: Read the front page, take the first story, and confirm the matching `item?id=` comments link exists.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://news.ycombinator.com/news) | PASS | 267 |  | finalUrl=https://news.ycombinator.com/news title=Hacker News textLength=3691 linkCount=229 controlCount=230 agentNextAction=continue |
| top-story.read | PASS | 3 |  | preview={"title":"Internet Archive Switzerland","itemId":"48074265"} |
| top-story-has-title | PASS | 0 |  |  |
| top-story-has-comments-link | PASS | 0 |  |  |

### 06-amazon-search — PASS (28430 ms)

- **Title**: Amazon: search results show prices and product titles
- **Category**: ecommerce
- **Start URL**: https://www.amazon.com/s?k=wireless+mouse
- **Final URL**: https://www.amazon.com/s?k=wireless+mouse
- **Description**: Submit /s?k=wireless+mouse, count product cards, and read the first three titles.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.amazon.com/s?k=wireless+mouse) | PASS | 28409 |  | finalUrl=https://www.amazon.com/s?k=wireless+mouse title=Amazon.com : wireless mouse textLength=44287 linkCount=681 controlCount=1301 agentNextAction=continue |
| product-cards.read | PASS | 11 |  | preview=[{"title":"Amazon Basics 2.4 GHz Wireless Optical Computer M… |
| product-cards-have-titles | PASS | 0 |  |  |

### 07-ebay-search — FAIL (686 ms)

- **Title**: eBay: search headphones and read 5 listing titles
- **Category**: ecommerce
- **Start URL**: https://www.ebay.com/sch/i.html?_nkw=headphones
- **Final URL**: https://www.ebay.com/sch/i.html?_nkw=headphones
- **Description**: eBay /sch and read .s-item titles plus the search filter UI.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.ebay.com/sch/i.html?_nkw=headphones) | FAIL | 681 | anti-bot-block | Anti-bot block detected: challenge:akamai |
| listing-titles.read | PASS | 2 |  | preview=[] |
| listing-count.read | PASS | 2 |  | preview=0 |
| five-listing-titles-present | FAIL | 2 | extraction-shape | cards=0 |

### 08-github-repo-browse — PASS (910 ms)

- **Title**: GitHub: browse vercel/next.js, count file links
- **Category**: code-host
- **Start URL**: https://github.com/vercel/next.js
- **Final URL**: https://github.com/vercel/next.js
- **Description**: Open the repo home and count the /blob/ and /tree/ file/folder links.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://github.com/vercel/next.js) | PASS | 876 |  | finalUrl=https://github.com/vercel/next.js title=GitHub - vercel/next.js: The React Framework · GitHub textLength=7266 linkCount=315 controlCount=362 agentNextAction=continue |
| repo-tab.count | PASS | 27 |  | preview=8 |
| repo-tabs-present | PASS | 27 |  |  |
| blob-link.count | PASS | 3 |  | preview=147 |
| blob-tree-links-present | PASS | 3 |  |  |

### 09-mdn-array-map — PASS (233 ms)

- **Title**: MDN: Array.prototype.map page has examples
- **Category**: docs
- **Start URL**: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map
- **Final URL**: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map
- **Description**: Open the MDN Array map reference and read the syntax block plus an example pre.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map) | PASS | 227 |  | finalUrl=https://developer.mozilla.org/en-US/docs/Web/JavaScript/Refe… title=Array.prototype.map() - JavaScript \| MDN textLength=11907 linkCount=271 controlCount=296 agentNextAction=continue |
| syntax-section.read | PASS | 2 |  | preview=true |
| syntax-section-present | PASS | 3 |  |  |
| code-blocks.count | PASS | 2 |  | preview=18 |
| code-examples-present | PASS | 2 |  |  |

### 10-stackoverflow-question-list — PASS (1878 ms)

- **Title**: Stack Overflow: top question list visible
- **Category**: qa-site
- **Start URL**: https://stackoverflow.com/questions
- **Final URL**: https://stackoverflow.com/questions
- **Description**: Open the questions index and confirm the question summary list is present.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://stackoverflow.com/questions) | PASS | 1851 |  | finalUrl=https://stackoverflow.com/questions title=Newest Questions - Stack Overflow textLength=10078 linkCount=223 controlCount=268 agentNextAction=continue |
| question-summaries.count | PASS | 23 |  | preview=15 |
| question-summaries-present | PASS | 23 |  |  |

### 11-reddit-subreddit — PASS (2306 ms)

- **Title**: Reddit: open r/programming and read post titles
- **Category**: social
- **Start URL**: https://www.reddit.com/r/programming/
- **Final URL**: https://www.reddit.com/r/programming/
- **Description**: Reddit fronted by anti-bot. Strict expectation: usable subreddit content. Used to surface the JS challenge gate when fingerprinting trips.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.reddit.com/r/programming/) | PASS | 2301 |  | finalUrl=https://www.reddit.com/r/programming/ title=Reddit - The heart of the internet textLength=5859 linkCount=75 controlCount=86 agentNextAction=continue |
| subreddit-not-on-challenge-gate | PASS | 0 |  |  |
| post-titles.count | PASS | 3 |  | preview=6 |
| post-titles-present | PASS | 3 |  |  |

### 12-bbc-news-headlines — FAIL (1188 ms)

- **Title**: BBC News: read 10 headlines from the front page
- **Category**: news
- **Start URL**: https://www.bbc.com/news
- **Final URL**: https://www.bbc.com/news
- **Description**: BBC home page — count and read headlines.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.bbc.com/news) | PASS | 1182 |  | finalUrl=https://www.bbc.com/news title=BBC News - Breaking news, video and the latest top stories f… textLength=21956 linkCount=165 controlCount=191 agentNextAction=halt |
| headlines.read | FAIL | 3 | harness-error | JavaScript heap exceeded the 512MB per-page budget |
| ten-headlines-readable | FAIL | 3 | value-mismatch | expectation false |

### 13-vercel-docs-spa-nav — FAIL (1611 ms)

- **Title**: Vercel docs: navigate to nested page
- **Category**: spa
- **Start URL**: https://vercel.com/docs
- **Final URL**: https://vercel.com/docs
- **Description**: Open /docs, click into a known sub-page, verify URL and content moved.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://vercel.com/docs) | PASS | 1604 |  | finalUrl=https://vercel.com/docs title=Vercel Documentation textLength=8853 linkCount=231 controlCount=278 agentNextAction=halt |
| nav-anchor.read | FAIL | 3 | harness-error | JavaScript heap exceeded the 512MB per-page budget |
| docs-nav-anchor-found | FAIL | 3 | action-no-effect | currentUrl=https://vercel.com/docs |

### 14-httpbin-form-submit — PASS (604 ms)

- **Title**: httpbin: GET /forms/post — fill and submit
- **Category**: form-submit
- **Start URL**: https://httpbin.org/forms/post
- **Final URL**: https://httpbin.org/forms/post
- **Description**: Classic form submission test. Fill custname/custtel/email, click submit, verify response.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://httpbin.org/forms/post) | PASS | 442 |  | finalUrl=https://httpbin.org/forms/post title= textLength=181 linkCount=0 controlCount=25 agentNextAction=continue |
| custname.locate | PASS | 14 |  | preview=input[name='custname'] |
| custname.click | PASS | 3 |  |  |
| custname.fill | PASS | 2 |  |  |
| custname.readback | PASS | 2 |  | preview=Steer Browser |
| custname | PASS | 0 |  | selector=input[name='custname'] |
| custtel.locate | PASS | 2 |  | preview=input[name='custtel'] |
| custtel.click | PASS | 2 |  |  |
| custtel.fill | PASS | 2 |  |  |
| custtel.readback | PASS | 2 |  | preview=5551234 |
| custtel | PASS | 0 |  | selector=input[name='custtel'] |
| custemail.locate | PASS | 2 |  | preview=input[name='custemail'] |
| custemail.click | PASS | 2 |  |  |
| custemail.fill | PASS | 3 |  |  |
| custemail.readback | PASS | 2 |  | preview=agent@example.com |
| custemail | PASS | 0 |  | selector=input[name='custemail'] |
| submit | PASS | 109 |  |  |
| submitted-to-post-endpoint | PASS | 0 |  |  |
| response-body.read | PASS | 14 |  | preview={
  "args": {}, 
  "data": "", 
  "files": {}, 
  "form": {
… |
| response-shows-form-fields | PASS | 14 |  |  |

### 15-linear-features-spa — FAIL (1651 ms)

- **Title**: Linear: features page → /plan client-side route
- **Category**: spa
- **Start URL**: https://linear.app/features
- **Final URL**: https://linear.app/features
- **Description**: Linear is a SPA. From /features, click an in-page link to /plan and verify URL changes.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://linear.app/features) | PASS | 1645 |  | finalUrl=https://linear.app/features title=Features – Linear textLength=1143 linkCount=62 controlCount=73 agentNextAction=halt |
| plan-link.read | FAIL | 3 | harness-error | JavaScript heap exceeded the 512MB per-page budget |
| plan-link.skip | SKIP | 0 | extraction-shape | no /plan\|/build\|/insights anchor found |

### 16-twitch-directory — FAIL (1503 ms)

- **Title**: Twitch: top games directory has thumbnails
- **Category**: media
- **Start URL**: https://www.twitch.tv/directory
- **Final URL**: https://www.twitch.tv/directory
- **Description**: Twitch is a heavy React SPA. Open /directory and check that the games grid hydrated.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.twitch.tv/directory) | PASS | 1472 |  | finalUrl=https://www.twitch.tv/directory title=Twitch textLength=0 linkCount=0 controlCount=0 agentNextAction=continue |
| directory.read | PASS | 29 |  | preview={"cards":0,"loginWall":false} |
| game-cards-or-login-wall | FAIL | 29 | value-mismatch | expectation false |

### 17-yelp-search — FAIL (235 ms)

- **Title**: Yelp: NYC pizza search returns business cards
- **Category**: local
- **Start URL**: https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY
- **Final URL**: https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY
- **Description**: Yelp can serve a slimmed page server-side; the test is biz cards or links.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY) | FAIL | 232 | anti-bot-block | Anti-bot block detected: challenge:datadome |
| biz-card.count | PASS | 2 |  | preview=0 |
| biz-cards-or-detail-links-present | FAIL | 2 | value-mismatch | expectation false |

### 18-google-search — FAIL (763 ms)

- **Title**: Google: search and read result titles
- **Category**: search-engine
- **Start URL**: https://www.google.com/search?q=anthropic+claude&hl=en
- **Final URL**: https://www.google.com/sorry/index?continue=https://www.google.com/search%3Fq%3Danthropic%2Bclaude%26hl%3Den%26sei%3Dunz_acWKMYnGkPIPvv7E0Qk&hl=en&q=EhAmAIgCJxWaAOzjwBh3S4TIGLv5_c8GIjDpVi8gIwriPMsnxhqhely9zhb_m3SuArO-lMi_zGuRUk-0YNiel3YH9j7HAGeT-e8yAVJaAUM
- **Description**: Google often degrades to noscript; we just expect query-shaped result links.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.google.com/search?q=anthropic+claude&hl=en) | FAIL | 760 | anti-bot-block | Anti-bot block detected: challenge:recaptcha |
| result-anchors.count | PASS | 2 |  | preview=0 |
| search-result-anchors-present | FAIL | 2 | value-mismatch | expectation false |

### 19-nytimes-home — PASS (4124 ms)

- **Title**: NYT: home page shows headlines and section nav
- **Category**: news
- **Start URL**: https://www.nytimes.com/
- **Final URL**: https://www.nytimes.com/
- **Description**: The NYT home renders server-side; we count headlines and section anchors.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.nytimes.com/) | PASS | 4116 |  | finalUrl=https://www.nytimes.com/ title=The New York Times - Breaking News, US News, World News and … textLength=13142 linkCount=128 controlCount=172 agentNextAction=continue |
| nyt.read | PASS | 4 |  | preview={"headlines":11,"sections":10} |
| headlines-and-section-nav | PASS | 4 |  |  |

### 20-tailwind-docs-search — PASS (1359 ms)

- **Title**: Tailwind docs: install page and side nav
- **Category**: docs
- **Start URL**: https://tailwindcss.com/docs/installation
- **Final URL**: https://tailwindcss.com/docs/installation/using-vite
- **Description**: Tailwind v4 docs — confirm sidebar and an installation code block.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://tailwindcss.com/docs/installation) | PASS | 1334 |  | finalUrl=https://tailwindcss.com/docs/installation/using-vite title=Installing Tailwind CSS with Vite - Tailwind CSS textLength=5125 linkCount=247 controlCount=258 agentNextAction=continue |
| sidebar.read | PASS | 20 |  | preview=true |
| sidebar-present | PASS | 20 |  |  |
| code-block.count | PASS | 3 |  | preview=19 |
| code-block-present | PASS | 3 |  |  |
