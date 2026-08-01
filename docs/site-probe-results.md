# Live Site Interaction Probe Results

Generated: 2026-04-19
Profile: mac-chrome-146-m3-retina

This report records what happens when SteerBrowser loads each site and attempts
a representative AI-agent interaction. Read-only: no logins, no mutating submits.

## Summary

| Site | HTTP | Bytes | Challenge | Reach | Interaction | Total |
|------|------|-------|-----------|-------|-------------|-------|
| Yelp | 403 | 825B | datadome | 🛡️ 403 | n/a | 8597ms |
| Zillow | 200 | 438767B | none | ✅ reached | ✅ verified | 919ms |
| Ticketmaster | 200 | 528464B | none | ✅ reached | ✅ verified | 542ms |
| Nike | 200 | 805179B | none | ✅ reached | ✅ verified | 1577ms |
| Best Buy | 200 | 460077B | none | ✅ reached | ⚠️ partial | 1855ms |
| Home Depot | 200 | 2619B | akamai | 🛡️ akamai | ✗ failed | 511ms |
| Reddit (/r/programming) | 200 | 561966B | none | ✅ reached | ✅ verified | 1424ms |
| LinkedIn | 200 | 141316B | none | ✅ reached | ✅ verified | 669ms |
| Airbnb | 200 | 596636B | none | ✅ reached | ✅ verified | 724ms |
| Etsy | 200 | 239813B | none | ✅ reached | ✅ verified | 2452ms |
| Costco | 200 | 3722856B | none | ✅ reached | ✗ failed | 948ms |
| Walmart | 200 | 381896B | none | ✅ reached | ✅ verified | 13912ms |
| Instagram (explore) | 200 | 685415B | none | ✅ reached | ✅ verified | 1167ms |
| X/Twitter (explore) | 200 | 249608B | none | ✅ reached | ✅ verified | 2679ms |
| GitHub | 200 | 564456B | none | ✅ reached | ⚠️ partial | 897ms |
| Google (pizza) | 200 | 89779B | none | ✅ reached | ✅ verified | 1696ms |
| Amazon | 202 | 2007B | aws-waf | 🛡️ 202 | n/a | 191ms |

Legend: **Reach** = can we get past the network/WAF layer; **Interaction** = could we run the planned interaction against the loaded DOM.

## Per-site detail

### Yelp

- URL: https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco
- Final URL: https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco
- HTTP status: 403 · body: 825B · cookies: 1 · challenge: datadome

Steps:
  - ✗ **fetch** (8597ms) — live-session-fetch · 403 · 825B · source=initial-fetch · initial=datadome · final=datadome · solved=false
  - ✗ **load** (0ms) — skipped — no usable HTML
- Total time: **8597ms**

### Zillow

- URL: https://www.zillow.com/
- Final URL: https://www.zillow.com/
- HTTP status: 200 · body: 438767B · cookies: 2 · challenge: none
- Title: "Zillow: Real Estate, Apartments, Mortgages & Home Values"
- Static extraction: links=262 forms=1 interactables=284

Steps:
  - ✓ **fetch** (473ms) — 200 · 438767B · challenge=none
  - ✓ **load** (385ms) — title="Zillow: Real Estate, Apartments, Mortgages & Home Values" links=262 forms=1 inter=284
  - ✓ **locate search input** (23ms) — locate search input: search input=1
- Total time: **919ms**

### Ticketmaster

- URL: https://www.ticketmaster.com/
- Final URL: https://www.ticketmaster.com/
- HTTP status: 200 · body: 528464B · cookies: 2 · challenge: none
- Title: "Ticketmaster: Buy Verified Tickets for Concerts, Sports, Theater and Events"
- Static extraction: links=128 forms=1 interactables=130

Steps:
  - ✓ **fetch** (349ms) — 200 · 528464B · challenge=none
  - ✓ **load** (115ms) — title="Ticketmaster: Buy Verified Tickets for Concerts, Sports, The" links=128 forms=1 inter=130
  - ✓ **locate search box** (40ms) — locate search box: search=1, links=136
- Total time: **542ms**

### Nike

- URL: https://www.nike.com/
- Final URL: https://www.nike.com/
- HTTP status: 200 · body: 805179B · cookies: 7 · challenge: none
- Title: "Nike. Just Do It"
- Static extraction: links=431 forms=1 interactables=102

Steps:
  - ✓ **fetch** (1142ms) — 200 · 805179B · challenge=none
  - ✓ **load** (305ms) — title="Nike. Just Do It" links=431 forms=1 inter=102
  - ✓ **locate category links** (63ms) — locate category links: men link=32, women link=45, nav=246
- Total time: **1577ms**

### Best Buy

- URL: https://www.bestbuy.com/
- Final URL: https://www.bestbuy.com/
- HTTP status: 200 · body: 460077B · cookies: 10 · challenge: none
- Title: "Best Buy | Official Online Store | Shop Now & Save"
- Static extraction: links=93 forms=1 interactables=79

Steps:
  - ✓ **fetch** (1528ms) — 200 · 460077B · challenge=none
  - ✓ **load** (240ms) — title="Best Buy | Official Online Store | Shop Now & Save" links=93 forms=1 inter=79
  - ✓ **locate search + nav** (41ms) — locate search + nav: search=0, nav=13
  - ✗ **fill search** (15ms) — fill search: selector "input#gh-search-input, input[type='search']" not found
- Total time: **1855ms**

### Home Depot

- URL: https://www.homedepot.com/
- Final URL: https://www.homedepot.com/
- HTTP status: 200 · body: 2619B · cookies: 11 · challenge: akamai
- Title: "Powered and protected by Privacy"
- Static extraction: links=1 forms=0 interactables=2

Steps:
  - ✗ **fetch** (456ms) — 200 · 2619B · challenge=akamai
  - ✓ **load** (44ms) — title="Powered and protected by Privacy" links=1 forms=0 inter=2
  - ✗ **locate search** (2ms) — locate search: search=0
  - ✗ **fill search** (2ms) — fill search: selector "input#headerSearch, input[type='search'], input[name='headerSearch']" not found
- Total time: **511ms**

### Reddit (/r/programming)

- URL: https://www.reddit.com/r/programming
- Final URL: https://www.reddit.com/r/programming/
- HTTP status: 200 · body: 561966B · cookies: 6 · challenge: none
- Title: "Reddit - The heart of the internet"
- Static extraction: links=60 forms=1 interactables=80

Steps:
  - ✓ **fetch** (1025ms) — 200 · 561966B · challenge=none
  - ✓ **load** (320ms) — title="Reddit - The heart of the internet" links=60 forms=1 inter=80
  - ✓ **locate post elements** (34ms) — locate post elements: post titles=3, links=9
- Total time: **1424ms**

### LinkedIn

- URL: https://www.linkedin.com/
- Final URL: https://www.linkedin.com/
- HTTP status: 200 · body: 141316B · cookies: 6 · challenge: none
- Title: "LinkedIn: Log In or Sign Up"
- Static extraction: links=158 forms=2 interactables=204

Steps:
  - ✓ **fetch** (309ms) — 200 · 141316B · challenge=none
  - ✓ **load** (280ms) — title="LinkedIn: Log In or Sign Up" links=158 forms=2 inter=204
  - ✓ **check auth wall shape** (44ms) — check auth wall shape: signin=4, generic links=161
- Total time: **669ms**

### Airbnb

- URL: https://www.airbnb.com/
- Final URL: https://www.airbnb.com/
- HTTP status: 200 · body: 596636B · cookies: 5 · challenge: none
- Title: "Airbnb | Vacation rentals, cabins, beach houses, & more"
- Static extraction: links=9 forms=1 interactables=15

Steps:
  - ✓ **fetch** (611ms) — 200 · 596636B · challenge=none
  - ✓ **load** (72ms) — title="Airbnb | Vacation rentals, cabins, beach houses, & more" links=9 forms=1 inter=15
  - ✓ **locate search** (16ms) — locate search: search input=1, nav=12
- Total time: **724ms**

### Etsy

- URL: https://www.etsy.com/
- Final URL: https://www.etsy.com/
- HTTP status: 200 · body: 239813B · cookies: 7 · challenge: none
- Title: "Etsy - Shop for handmade, vintage, custom, and unique gifts for everyone"
- Static extraction: links=98 forms=3 interactables=123

Steps:
  - ✓ **fetch** (673ms) — 200 · 239813B · challenge=none
  - ✓ **load** (472ms) — title="Etsy - Shop for handmade, vintage, custom, and unique gifts " links=98 forms=3 inter=123
  - ✓ **locate search** (15ms) — locate search: search=1
  - ✓ **fill search** (1252ms) — fill search: fill="handmade bag" readback="handmade bag"
- Total time: **2452ms**

### Costco

- URL: https://www.costco.com/
- Final URL: https://www.costco.com/
- HTTP status: 200 · body: 3722856B · cookies: 10 · challenge: none
- Title: "Welcome to Costco Wholesale"
- Static extraction: links=96 forms=2 interactables=133

Steps:
  - ✓ **fetch** (586ms) — 200 · 3722856B · challenge=none
  - ✓ **load** (254ms) — title="Welcome to Costco Wholesale" links=96 forms=2 inter=133
  - ✗ **locate search** (25ms) — locate search: search=0
  - ✗ **fill search** (17ms) — fill search: selector "input#search-field, input[name='keyword']" not found
- Total time: **948ms**

### Walmart

- URL: https://www.walmart.com/
- Final URL: https://www.walmart.com/
- HTTP status: 200 · body: 381896B · cookies: 3 · challenge: none
- Title: "Walmart | Save Money. Live better."
- Static extraction: links=51 forms=1 interactables=76

Steps:
  - ✓ **fetch** (227ms) — 200 · 381896B · challenge=none
  - ✓ **load** (241ms) — title="Walmart | Save Money. Live better." links=51 forms=1 inter=76
  - ✓ **locate search** (13ms) — locate search: search=1
  - ✓ **fill search** (13405ms) — fill search: fill="milk" readback="milk"
- Total time: **13912ms**

### Instagram (explore)

- URL: https://www.instagram.com/
- Final URL: https://www.instagram.com/
- HTTP status: 200 · body: 685415B · cookies: 4 · challenge: none
- Title: "Instagram"
- Static extraction: links=17 forms=1 interactables=23

Steps:
  - ✓ **fetch** (824ms) — 200 · 685415B · challenge=none
  - ✓ **load** (302ms) — title="Instagram" links=17 forms=1 inter=23
  - ✓ **check page shape** (15ms) — check page shape: any link=17, login form=1
- Total time: **1167ms**

### X/Twitter (explore)

- URL: https://x.com/explore
- Final URL: https://x.com/i/flow/login?redirect_after_login=%2Fexplore
- HTTP status: 200 · body: 249608B · cookies: 5 · challenge: none
- Title: "JavaScript is not available."
- Static extraction: links=6 forms=1 interactables=7

Steps:
  - ✓ **fetch** (2614ms) — 200 · 249608B · challenge=none
  - ✓ **load** (49ms) — title="JavaScript is not available." links=6 forms=1 inter=7
  - ✓ **check page shape** (5ms) — check page shape: links=6, divs=10
- Total time: **2679ms**

### GitHub

- URL: https://github.com/
- Final URL: https://github.com/
- HTTP status: 200 · body: 564456B · cookies: 3 · challenge: none
- Title: "GitHub · Change is constant. GitHub keeps you ahead."
- Static extraction: links=132 forms=5 interactables=197

Steps:
  - ✓ **fetch** (350ms) — 200 · 564456B · challenge=none
  - ✓ **load** (382ms) — title="GitHub · Change is constant. GitHub keeps you ahead." links=132 forms=5 inter=197
  - ✓ **locate search + nav** (48ms) — locate search + nav: search=0, nav=120
  - ✗ **fill search** (20ms) — fill search: selector "input[name='q'], input.header-search-input, input[aria-label*='Search' i]" not found
  - ✗ **follow a repo link** (26ms) — follow facebook/react: no href on "a[href*='/facebook/react']"
- Total time: **897ms**

### Google (pizza)

- URL: https://www.google.com/search?q=pizza+near+me
- Final URL: https://www.google.com/search?q=pizza+near+me
- HTTP status: 200 · body: 89779B · cookies: 4 · challenge: none
- Title: "Google Search"
- Static extraction: links=3 forms=0 interactables=3

Steps:
  - ✓ **fetch** (624ms) — 200 · 89779B · challenge=none
  - ✓ **load** (1055ms) — title="Google Search" links=3 forms=0 inter=3
  - ✓ **check results** (6ms) — check results: results=0, links=5
- Total time: **1696ms**

### Amazon

- URL: https://www.amazon.com/
- Final URL: https://www.amazon.com/
- HTTP status: 202 · body: 2007B · cookies: 0 · challenge: aws-waf

Steps:
  - ✗ **fetch** (191ms) — 202 · 2007B · challenge=aws-waf
  - ✗ **load** (0ms) — skipped — no usable HTML
- Total time: **191ms**
