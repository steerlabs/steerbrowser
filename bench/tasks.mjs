// Real-world benchmark tasks.
//
// Each task is a page an agent would realistically fetch for research or a
// task. Accuracy is scored against a real headless-Chromium render of the
// same URL (the "ground truth" — what a human sees), so most tasks don't
// need hand-authored expectations; `facts` is an optional list of stable
// substrings that MUST appear in a correct render (used for a strict
// fact-recall score on top of text-similarity).
//
// Categories span the spectrum agents hit: static pages, JS-heavy SPAs,
// docs, news, e-commerce, search, social, code hosts, reference specs,
// international/non-Latin, and raw data endpoints — so the benchmark
// exercises both "easy GET-able" and "needs a real browser" pages.

export const TASKS = [
  // --- static / simple ---
  { id: "example", url: "https://example.com", category: "static", facts: ["Example Domain", "illustrative examples"] },
  { id: "iana", url: "https://www.iana.org/help/example-domains", category: "static" },
  { id: "rfc-editor", url: "https://www.rfc-editor.org/rfc/rfc9110.html", category: "reference", facts: ["HTTP Semantics"] },

  // --- reference / docs (mostly SSR, some hydrate) ---
  { id: "wikipedia-llm", url: "https://en.wikipedia.org/wiki/Large_language_model", category: "reference", facts: ["large language model", "neural network"] },
  { id: "wikipedia-http", url: "https://en.wikipedia.org/wiki/HTTP", category: "reference", facts: ["Hypertext Transfer Protocol"] },
  { id: "mdn-array-map", url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map", category: "docs", facts: ["creates a new array", "map()"] },
  { id: "mdn-http-methods", url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods", category: "docs", facts: ["GET", "POST"] },
  { id: "python-asyncio", url: "https://docs.python.org/3/library/asyncio-task.html", category: "docs", facts: ["Coroutines", "asyncio"] },
  { id: "python-home", url: "https://www.python.org/", category: "docs", facts: ["Python"] },
  { id: "rust-book-ownership", url: "https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html", category: "docs", facts: ["Ownership", "memory"] },
  { id: "go-nethttp", url: "https://pkg.go.dev/net/http", category: "docs", facts: ["net/http", "package"] },
  { id: "node-docs", url: "https://nodejs.org/en/docs", category: "docs" },
  { id: "django-tutorial", url: "https://docs.djangoproject.com/en/stable/intro/tutorial01/", category: "docs", facts: ["Django"] },
  { id: "kubernetes-concepts", url: "https://kubernetes.io/docs/concepts/", category: "docs", facts: ["Kubernetes"] },
  { id: "tailwind-flex", url: "https://tailwindcss.com/docs/flex", category: "docs", facts: ["flex"] },

  // --- JS-heavy SPAs (the case GET fails and steer/chromium should win) ---
  { id: "react-dev", url: "https://react.dev/", category: "spa", facts: ["React"] },
  { id: "react-usestate", url: "https://react.dev/reference/react/useState", category: "spa", facts: ["useState"] },
  { id: "nextjs-docs", url: "https://nextjs.org/docs", category: "spa", facts: ["Next.js"] },
  { id: "vercel-docs", url: "https://vercel.com/docs", category: "spa", facts: ["Vercel"] },
  { id: "quotes-js", url: "https://quotes.toscrape.com/js/", category: "spa", facts: ["Albert Einstein"] },
  { id: "caniuse", url: "https://caniuse.com/", category: "spa" },
  { id: "crates-tokio", url: "https://crates.io/crates/tokio", category: "spa", facts: ["tokio"] },

  // --- news (SSR + heavy hydration/ads) ---
  { id: "bbc-news", url: "https://www.bbc.com/news", category: "news" },
  { id: "nytimes", url: "https://www.nytimes.com/", category: "news" },
  { id: "guardian", url: "https://www.theguardian.com/international", category: "news" },
  { id: "apnews", url: "https://apnews.com/", category: "news" },
  { id: "cnn", url: "https://www.cnn.com/", category: "news" },
  { id: "arstechnica", url: "https://arstechnica.com/", category: "news" },
  { id: "techcrunch", url: "https://techcrunch.com/", category: "news" },
  { id: "verge", url: "https://www.theverge.com/", category: "news" },
  { id: "hackernews", url: "https://news.ycombinator.com/", category: "news", facts: ["Hacker News"] },
  { id: "lobsters", url: "https://lobste.rs/", category: "news" },

  // --- e-commerce / listings ---
  { id: "amazon-search", url: "https://www.amazon.com/s?k=usb+c+cable", category: "ecommerce" },
  { id: "ebay-search", url: "https://www.ebay.com/sch/i.html?_nkw=laptop", category: "ecommerce" },
  { id: "books-toscrape", url: "https://books.toscrape.com/", category: "ecommerce", facts: ["A Light in the Attic"] },

  // --- code hosts ---
  { id: "github-repo", url: "https://github.com/vercel/next.js", category: "code-host", facts: ["next.js"] },
  { id: "github-issues", url: "https://github.com/vercel/next.js/issues", category: "code-host" },
  { id: "stackoverflow", url: "https://stackoverflow.com/questions", category: "code-host", facts: ["Stack Overflow"] },
  { id: "pypi-requests", url: "https://pypi.org/project/requests/", category: "code-host", facts: ["requests"] },
  { id: "npm-react", url: "https://www.npmjs.com/package/react", category: "code-host", facts: ["react"] },

  // --- reference / marketing / infra ---
  { id: "stripe", url: "https://stripe.com/", category: "marketing", facts: ["Stripe"] },
  { id: "cloudflare", url: "https://www.cloudflare.com/", category: "marketing", facts: ["Cloudflare"] },
  { id: "cf-blog", url: "https://blog.cloudflare.com/", category: "blog", facts: ["Cloudflare"] },
  { id: "aws", url: "https://aws.amazon.com/", category: "marketing", facts: ["AWS"] },
  { id: "openai", url: "https://openai.com/", category: "marketing", facts: ["OpenAI"] },

  // --- heavy / large docs ---
  { id: "whatwg-html", url: "https://html.spec.whatwg.org/", category: "heavy", facts: ["HTML Standard"] },

  // --- international / non-Latin ---
  { id: "lemonde", url: "https://www.lemonde.fr/", category: "intl" },
  { id: "yahoo-jp", url: "https://www.yahoo.co.jp/", category: "intl" },
  { id: "wikipedia-ja", url: "https://ja.wikipedia.org/wiki/人工知能", category: "intl", facts: ["人工知能"] },
  { id: "spiegel", url: "https://www.spiegel.de/", category: "intl" },

  // --- content / media ---
  { id: "imdb-title", url: "https://www.imdb.com/title/tt0111161/", category: "content", facts: ["Shawshank"] },
  { id: "rottentomatoes", url: "https://www.rottentomatoes.com/", category: "content" },
  { id: "wikipedia-turing", url: "https://en.wikipedia.org/wiki/Alan_Turing", category: "reference", facts: ["Alan Turing", "computer scientist"] },

  // --- raw data endpoints (GET should do great here; parity check) ---
  { id: "json-todos", url: "https://jsonplaceholder.typicode.com/todos/1", category: "data", facts: ["delectus aut autem"] },
  { id: "json-users", url: "https://jsonplaceholder.typicode.com/users", category: "data", facts: ["Leanne Graham"] },
];
