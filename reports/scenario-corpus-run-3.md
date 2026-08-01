# SteerBrowser scenario corpus report

Generated: 2026-05-10T17:33:51.014Z

## Summary

- Total scenarios: 20
- PASS: 15
- PARTIAL: 0
- FAIL: 5
- SKIP: 0

### By category

| category | pass | partial | fail | skip |
| --- | ---: | ---: | ---: | ---: |
| smoke | 1 | 0 | 0 | 0 |
| content-read | 2 | 0 | 0 | 0 |
| form-submit | 2 | 0 | 0 | 0 |
| search-engine | 1 | 0 | 1 | 0 |
| ecommerce | 1 | 0 | 1 | 0 |
| code-host | 1 | 0 | 0 | 0 |
| docs | 2 | 0 | 0 | 0 |
| qa-site | 1 | 0 | 0 | 0 |
| social | 0 | 0 | 1 | 0 |
| news | 2 | 0 | 0 | 0 |
| spa | 2 | 0 | 0 | 0 |
| media | 0 | 0 | 1 | 0 |
| local | 0 | 0 | 1 | 0 |

### Root-cause distribution (failed/partial steps)

| root cause | count |
| --- | ---: |
| anti-bot-block | 3 |
| anti-bot-soft-gate | 2 |
| extraction-shape | 1 |
| value-mismatch | 3 |
| harness-error | 1 |

## Scenarios

### 01-example-com-baseline — PASS (160 ms)

- **Title**: example.com loads with title and link
- **Category**: smoke
- **Start URL**: https://example.com
- **Final URL**: https://example.com/
- **Description**: The simplest possible probe — confirms the engine still serves trivial pages quickly.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://example.com) | PASS | 143 |  | finalUrl=https://example.com/ title=Example Domain textLength=125 linkCount=1 controlCount=1 agentNextAction=continue |
| title.read | PASS | 14 |  | preview=Example Domain |
| title-equals-Example-Domain | PASS | 14 |  |  |
| iana-link.locate | PASS | 1 |  | preview=true |
| iana-link-present | PASS | 1 |  |  |

### 02-wikipedia-article-read — PASS (320 ms)

- **Title**: Wikipedia: read JavaScript article body
- **Category**: content-read
- **Start URL**: https://en.wikipedia.org/wiki/JavaScript
- **Final URL**: https://en.wikipedia.org/wiki/JavaScript
- **Description**: Open a long Wikipedia article and pull the lead paragraph plus first three section headings.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://en.wikipedia.org/wiki/JavaScript) | PASS | 309 |  | finalUrl=https://en.wikipedia.org/wiki/JavaScript title=JavaScript - Wikipedia textLength=66196 linkCount=1760 controlCount=1798 agentNextAction=continue |
| lead-paragraph.read | PASS | 3 |  | preview=JavaScript (JS)[a] is a programming language and core techno… |
| lead-paragraph-mentions-javascript | PASS | 0 |  |  |
| section-headings.read | PASS | 2 |  | preview=["History","Trademark","Website client-side usage"] |
| section-headings-present | PASS | 2 |  |  |

### 03-wikipedia-search-flow — PASS (391 ms)

- **Title**: Wikipedia: fill search box, submit, land on article
- **Category**: form-submit
- **Start URL**: https://en.wikipedia.org/wiki/Main_Page
- **Final URL**: https://en.wikipedia.org/wiki/Main_Page
- **Description**: Fill the article search input, submit the form, and verify the next page is a topic article.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://en.wikipedia.org/wiki/Main_Page) | PASS | 125 |  | finalUrl=https://en.wikipedia.org/wiki/Main_Page title=Wikipedia, the free encyclopedia textLength=11983 linkCount=646 controlCount=672 agentNextAction=continue |
| search.fill.locate | PASS | 2 |  | preview=#searchInput |
| search.fill.click | PASS | 2 |  |  |
| search.fill.fill | PASS | 1 |  |  |
| search.fill.readback | PASS | 1 |  | preview=Anthropic |
| search.fill | PASS | 0 |  | selector=#searchInput |
| search.submit | PASS | 257 |  |  |
| search-navigated-away | PASS | 0 |  |  |

### 04-duckduckgo-search — PASS (1152 ms)

- **Title**: DuckDuckGo: search query, parse top result link
- **Category**: search-engine
- **Start URL**: https://html.duckduckgo.com/html/?q=anthropic+claude
- **Final URL**: https://html.duckduckgo.com/html/?q=anthropic+claude
- **Description**: Submit a search via the noscript HTML endpoint and confirm the top result link host.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://html.duckduckgo.com/html/?q=anthropic+claude) | PASS | 1111 |  | finalUrl=https://html.duckduckgo.com/html/?q=anthropic+claude title=anthropic claude at DuckDuckGo textLength=4167 linkCount=45 controlCount=60 agentNextAction=continue |
| top-result.read | PASS | 39 |  | preview={"href":"https://duckduckgo.com/l/?uddg=https%3A%2F%2Fclaude… |
| top-result-has-href | PASS | 0 |  |  |
| top-result-mentions-anthropic | PASS | 0 |  |  |

### 05-hacker-news-read-and-comment-link — PASS (231 ms)

- **Title**: Hacker News: top story title plus its comments link
- **Category**: content-read
- **Start URL**: https://news.ycombinator.com/news
- **Final URL**: https://news.ycombinator.com/news
- **Description**: Read the front page, take the first story, and confirm the matching `item?id=` comments link exists.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://news.ycombinator.com/news) | PASS | 228 |  | finalUrl=https://news.ycombinator.com/news title=Hacker News textLength=3705 linkCount=225 controlCount=226 agentNextAction=continue |
| top-story.read | PASS | 1 |  | preview={"title":"Remind HN: Today is Mother's Day, call your moms",… |
| top-story-has-title | PASS | 0 |  |  |
| top-story-has-comments-link | PASS | 0 |  |  |

### 06-amazon-search — PASS (35155 ms)

- **Title**: Amazon: search results show prices and product titles
- **Category**: ecommerce
- **Start URL**: https://www.amazon.com/s?k=wireless+mouse
- **Final URL**: https://www.amazon.com/s?k=wireless+mouse
- **Description**: Submit /s?k=wireless+mouse, count product cards, and read the first three titles.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.amazon.com/s?k=wireless+mouse) | PASS | 35132 |  | finalUrl=https://www.amazon.com/s?k=wireless+mouse title=Amazon.com : wireless mouse textLength=53145 linkCount=698 controlCount=1330 agentNextAction=continue |
| product-cards.read | PASS | 11 |  | preview=[{"title":"Amazon Basics 2.4 GHz Wireless Optical Computer M… |
| product-cards-have-titles | PASS | 0 |  |  |

### 07-ebay-search — FAIL (888 ms)

- **Title**: eBay: search headphones and read 5 listing titles
- **Category**: ecommerce
- **Start URL**: https://www.ebay.com/sch/i.html?_nkw=headphones
- **Final URL**: https://www.ebay.com/sch/i.html?_nkw=headphones
- **Description**: eBay /sch and read .s-item titles plus the search filter UI.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.ebay.com/sch/i.html?_nkw=headphones) | FAIL | 885 | anti-bot-block | Anti-bot block detected: challenge:akamai |
| listing-titles.read | PASS | 1 |  | preview=[] |
| listing-count.read | PASS | 1 |  | preview=0 |
| five-listing-titles-present | FAIL | 1 | extraction-shape | cards=0 |

### 08-github-repo-browse — PASS (1233 ms)

- **Title**: GitHub: browse vercel/next.js, count file links
- **Category**: code-host
- **Start URL**: https://github.com/vercel/next.js
- **Final URL**: https://github.com/vercel/next.js
- **Description**: Open the repo home and count the /blob/ and /tree/ file/folder links.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://github.com/vercel/next.js) | PASS | 1200 |  | finalUrl=https://github.com/vercel/next.js title=GitHub - vercel/next.js: The React Framework · GitHub textLength=7266 linkCount=315 controlCount=362 agentNextAction=continue |
| repo-tab.count | PASS | 26 |  | preview=8 |
| repo-tabs-present | PASS | 26 |  |  |
| blob-link.count | PASS | 2 |  | preview=147 |
| blob-tree-links-present | PASS | 2 |  |  |

### 09-mdn-array-map — PASS (258 ms)

- **Title**: MDN: Array.prototype.map page has examples
- **Category**: docs
- **Start URL**: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map
- **Final URL**: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map
- **Description**: Open the MDN Array map reference and read the syntax block plus an example pre.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map) | PASS | 254 |  | finalUrl=https://developer.mozilla.org/en-US/docs/Web/JavaScript/Refe… title=Array.prototype.map() - JavaScript \| MDN textLength=11907 linkCount=271 controlCount=296 agentNextAction=continue |
| syntax-section.read | PASS | 1 |  | preview=true |
| syntax-section-present | PASS | 1 |  |  |
| code-blocks.count | PASS | 1 |  | preview=18 |
| code-examples-present | PASS | 1 |  |  |

### 10-stackoverflow-question-list — PASS (20932 ms)

- **Title**: Stack Overflow: top question list visible
- **Category**: qa-site
- **Start URL**: https://stackoverflow.com/questions
- **Final URL**: https://stackoverflow.com/questions
- **Description**: Open the questions index and confirm the question summary list is present.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://stackoverflow.com/questions) | PASS | 20908 |  | finalUrl=https://stackoverflow.com/questions title=Newest Questions - Stack Overflow textLength=10300 linkCount=226 controlCount=271 agentNextAction=continue |
| question-summaries.count | PASS | 21 |  | preview=15 |
| question-summaries-present | PASS | 21 |  |  |

### 11-reddit-subreddit — FAIL (2333 ms)

- **Title**: Reddit: open r/programming and read post titles
- **Category**: social
- **Start URL**: https://www.reddit.com/r/programming/
- **Final URL**: https://www.reddit.com/r/programming/?solution=702342e19e4803ab702342e19e4803ab&js_challenge=1&token=bbbe4bf1c9a2b5160829c4be34da586126c59d9fc1667e7384fad21a7b1424c1&jsc_orig_r=
- **Description**: Reddit fronted by anti-bot. Strict expectation: usable subreddit content. Used to surface the JS challenge gate when fingerprinting trips.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.reddit.com/r/programming/) | FAIL | 2330 | anti-bot-soft-gate | Anti-bot block detected: challenge:reddit-js-challenge |
| subreddit-not-on-challenge-gate | FAIL | 0 | anti-bot-soft-gate | url=https://www.reddit.com/r/programming/?solution=702342e19e4803ab702342e19e4803ab&js_challenge=1&token=bbbe4bf1c9a2b5160829c4be34da586126c59d9fc1667e7384fad21a7b1424c1&jsc_orig_r= |
| post-titles.count | PASS | 1 |  | preview=6 |
| post-titles-present | PASS | 1 |  |  |

### 12-bbc-news-headlines — PASS (36206 ms)

- **Title**: BBC News: read 10 headlines from the front page
- **Category**: news
- **Start URL**: https://www.bbc.com/news
- **Final URL**: https://www.bbc.com/news
- **Description**: BBC home page — count and read headlines using a card-based selector that survives the modern wrap-in-anchor layout.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.bbc.com/news) | PASS | 36199 |  | finalUrl=https://www.bbc.com/news title=BBC News - Breaking news, video and the latest top stories f… textLength=21785 linkCount=165 controlCount=191 agentNextAction=continue |
| headlines.read | PASS | 3 |  | preview=["Countries airlift nationals evacuated from virus-hit cruis… |
| ten-headlines-readable | PASS | 3 |  |  |

### 13-vercel-docs-spa-nav — PASS (2200 ms)

- **Title**: Vercel docs: navigate to nested page
- **Category**: spa
- **Start URL**: https://vercel.com/docs
- **Final URL**: https://vercel.com/docs/getting-started-with-vercel
- **Description**: Open /docs, click into a known sub-page, verify URL and content moved.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://vercel.com/docs) | PASS | 1109 |  | finalUrl=https://vercel.com/docs title=Vercel Documentation textLength=8853 linkCount=231 controlCount=278 agentNextAction=continue |
| nav-anchor.read | PASS | 3 |  | preview=/docs/getting-started-with-vercel |
| navigate(https://vercel.com/docs/getting-started-with-vercel) | PASS | 1078 |  | finalUrl=https://vercel.com/docs/getting-started-with-vercel title=Getting started with Vercel textLength=8462 linkCount=206 controlCount=271 agentNextAction=continue |
| docs-nav-anchor-found | PASS | 1085 |  |  |

### 14-httpbin-form-submit — PASS (543 ms)

- **Title**: httpbin: GET /forms/post — fill and submit
- **Category**: form-submit
- **Start URL**: https://httpbin.org/forms/post
- **Final URL**: https://httpbin.org/forms/post
- **Description**: Classic form submission test. Fill custname/custtel/email, click submit, verify response.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://httpbin.org/forms/post) | PASS | 400 |  | finalUrl=https://httpbin.org/forms/post title= textLength=181 linkCount=0 controlCount=25 agentNextAction=continue |
| custname.locate | PASS | 14 |  | preview=input[name='custname'] |
| custname.click | PASS | 2 |  |  |
| custname.fill | PASS | 1 |  |  |
| custname.readback | PASS | 1 |  | preview=Steer Browser |
| custname | PASS | 0 |  | selector=input[name='custname'] |
| custtel.locate | PASS | 1 |  | preview=input[name='custtel'] |
| custtel.click | PASS | 1 |  |  |
| custtel.fill | PASS | 1 |  |  |
| custtel.readback | PASS | 1 |  | preview=5551234 |
| custtel | PASS | 0 |  | selector=input[name='custtel'] |
| custemail.locate | PASS | 1 |  | preview=input[name='custemail'] |
| custemail.click | PASS | 1 |  |  |
| custemail.fill | PASS | 1 |  |  |
| custemail.readback | PASS | 1 |  | preview=agent@example.com |
| custemail | PASS | 0 |  | selector=input[name='custemail'] |
| submit | PASS | 105 |  |  |
| submitted-to-post-endpoint | PASS | 0 |  |  |
| response-body.read | PASS | 13 |  | preview={
  "args": {}, 
  "data": "", 
  "files": {}, 
  "form": {
… |
| response-shows-form-fields | PASS | 13 |  |  |

### 15-linear-features-spa — PASS (1307 ms)

- **Title**: Linear: features page → /plan client-side route
- **Category**: spa
- **Start URL**: https://linear.app/features
- **Final URL**: https://linear.app/plan
- **Description**: Linear is a SPA. From /features, click an in-page link to /plan and verify URL changes.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://linear.app/features) | PASS | 814 |  | finalUrl=https://linear.app/features title=Features – Linear textLength=1143 linkCount=62 controlCount=73 agentNextAction=continue |
| plan-link.read | PASS | 2 |  | preview=/plan |
| navigate(https://linear.app/plan) | PASS | 481 |  | finalUrl=https://linear.app/plan title=Linear Plan – Define the product direction textLength=5101 linkCount=64 controlCount=79 agentNextAction=continue |
| navigated-to-feature-subpage | PASS | 0 |  |  |

### 16-twitch-directory — FAIL (101314 ms)

- **Title**: Twitch: top games directory has thumbnails
- **Category**: media
- **Start URL**: https://www.twitch.tv/directory
- **Final URL**: https://www.twitch.tv/directory
- **Description**: Twitch is a heavy React SPA. Open /directory and check that the games grid hydrated.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.twitch.tv/directory) | PASS | 68786 |  | finalUrl=https://www.twitch.tv/directory title=Twitch textLength=0 linkCount=0 controlCount=0 agentNextAction=continue |
| directory.read | FAIL | 8019 | harness-error | runtime command timed out or failed: timed out waiting on channel |
| game-cards-or-login-wall | FAIL | 8019 | value-mismatch | expectation false |

### 17-yelp-search — FAIL (239 ms)

- **Title**: Yelp: NYC pizza search returns business cards
- **Category**: local
- **Start URL**: https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY
- **Final URL**: https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY
- **Description**: Yelp can serve a slimmed page server-side; the test is biz cards or links.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.yelp.com/search?find_desc=pizza&find_loc=New+York%2C+NY) | FAIL | 237 | anti-bot-block | Anti-bot block detected: challenge:datadome |
| biz-card.count | PASS | 1 |  | preview=0 |
| biz-cards-or-detail-links-present | FAIL | 1 | value-mismatch | expectation false |

### 18-google-search — FAIL (2316 ms)

- **Title**: Google: search and read result titles
- **Category**: search-engine
- **Start URL**: https://www.google.com/search?q=anthropic+claude&hl=en
- **Final URL**: https://www.google.com/sorry/index?continue=https://www.google.com/search%3Fq%3Danthropic%2Bclaude%26hl%3Den%26sei%3DeMEAap2WHr3gkPIPzO-64Qk&hl=en&q=EhAmAIgCJxWaABlefqsuvOKkGPqCg9AGIjArs7Pc0hSG_wjYNbqxMNHnQ14DFJuJ66dDoPiGTYuYLkmICIQ9ZRBlGg-OXXXxDFcyAVJaAUM
- **Description**: Google often degrades to noscript; we just expect query-shaped result links.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.google.com/search?q=anthropic+claude&hl=en) | FAIL | 2313 | anti-bot-block | Anti-bot block detected: challenge:recaptcha |
| result-anchors.count | PASS | 1 |  | preview=0 |
| search-result-anchors-present | FAIL | 1 | value-mismatch | expectation false |

### 19-nytimes-home — PASS (3927 ms)

- **Title**: NYT: home page shows headlines and section nav
- **Category**: news
- **Start URL**: https://www.nytimes.com/
- **Final URL**: https://www.nytimes.com/
- **Description**: The NYT home renders server-side; we count headlines and section anchors.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://www.nytimes.com/) | PASS | 3918 |  | finalUrl=https://www.nytimes.com/ title=The New York Times - Breaking News, US News, World News and … textLength=11769 linkCount=131 controlCount=172 agentNextAction=continue |
| nyt.read | PASS | 3 |  | preview={"headlines":11,"sections":10} |
| headlines-and-section-nav | PASS | 3 |  |  |

### 20-tailwind-docs-search — PASS (367 ms)

- **Title**: Tailwind docs: install page and side nav
- **Category**: docs
- **Start URL**: https://tailwindcss.com/docs/installation
- **Final URL**: https://tailwindcss.com/docs/installation/using-vite
- **Description**: Tailwind v4 docs — confirm sidebar and an installation code block.

| step | status | ms | root cause | message |
| --- | --- | ---: | --- | --- |
| navigate(https://tailwindcss.com/docs/installation) | PASS | 362 |  | finalUrl=https://tailwindcss.com/docs/installation/using-vite title=Installing Tailwind CSS with Vite - Tailwind CSS textLength=5125 linkCount=247 controlCount=258 agentNextAction=continue |
| sidebar.read | PASS | 2 |  | preview=true |
| sidebar-present | PASS | 2 |  |  |
| code-block.count | PASS | 1 |  | preview=19 |
| code-block-present | PASS | 1 |  |  |
