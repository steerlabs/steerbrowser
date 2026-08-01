use std::collections::HashMap;

use criterion::{black_box, criterion_group, criterion_main, BatchSize, Criterion};
use serde_json::json;
use steer_css::{collect_author_rules, resolve_computed_style_with_cache, StyleParseOptions};
use steer_dom::{DocumentArena, NodeId};
use steer_engine::EngineSession;
use steer_layout::{create_layout_snapshot_with_rules, LayoutOptions};
use steer_paint::create_paint_tree;
use steer_render::{rasterize, RenderOptions};

fn parse_html_200kb(c: &mut Criterion) {
    let html = heavy_html_document(200_000);
    c.bench_function("dom_parse_200kb_html", |b| {
        b.iter(|| {
            let document = DocumentArena::parse(black_box(html.as_str()))
                .expect("benchmark HTML should parse");
            black_box(document.len());
        })
    });
}

fn cascade_css_100_nodes(c: &mut Criterion) {
    let html = styled_fixture_document(100);
    let document = DocumentArena::parse(html.as_str()).expect("fixture HTML should parse");
    let author_rules = collect_author_rules(&document, StyleParseOptions::default());
    let nodes = (0..document.len() as u32)
        .map(NodeId)
        .filter(|node| document.node(*node).is_element())
        .collect::<Vec<_>>();

    c.bench_function("css_cascade_100_nodes", |b| {
        b.iter(|| {
            let mut cache = HashMap::new();
            let computed = nodes
                .iter()
                .map(|node| {
                    resolve_computed_style_with_cache(
                        &document,
                        *node,
                        black_box(&author_rules),
                        &mut cache,
                    )
                })
                .collect::<Vec<_>>();
            black_box(computed);
        })
    });
}

fn layout_500_nodes(c: &mut Criterion) {
    let html = styled_fixture_document(500);
    let document = DocumentArena::parse(html.as_str()).expect("fixture HTML should parse");
    let author_rules = collect_author_rules(&document, StyleParseOptions::default());
    let options = LayoutOptions {
        viewport_width: 1280,
        viewport_height: 720,
        ..LayoutOptions::default()
    };

    c.bench_function("layout_500_nodes", |b| {
        b.iter(|| {
            let layout = create_layout_snapshot_with_rules(
                &document,
                "https://bench.steerbrowser.local/",
                black_box(options.clone()),
                black_box(&author_rules),
            );
            black_box(layout.content_size);
        })
    });
}

fn render_png(c: &mut Criterion) {
    let html = render_fixture_document();
    c.bench_function("render_png_pipeline", |b| {
        b.iter(|| {
            let document =
                DocumentArena::parse(black_box(html.as_str())).expect("fixture HTML should parse");
            let author_rules = collect_author_rules(&document, StyleParseOptions::default());
            let layout = create_layout_snapshot_with_rules(
                &document,
                "https://bench.steerbrowser.local/",
                LayoutOptions {
                    viewport_width: 1280,
                    viewport_height: 720,
                    ..LayoutOptions::default()
                },
                &author_rules,
            );
            let paint = create_paint_tree(&document, &layout, &author_rules);
            let rendered = rasterize(&layout, &paint, RenderOptions::default())
                .expect("rendering should succeed");
            black_box(rendered.png.len());
        })
    });
}

fn agent_loop_semantic_probes(c: &mut Criterion) {
    let html = agent_search_results_document(120);

    c.bench_function("agent_state_120_products_limit_24", |b| {
        let mut session = fresh_agent_session(&html);
        b.iter(|| {
            black_box(session.agent_state(false, Some(24)));
        })
    });

    c.bench_function("agent_next_step_120_products", |b| {
        let session = fresh_agent_session(&html);
        b.iter(|| {
            black_box(session.agent_next_step());
        })
    });

    c.bench_function("agent_eval_result_count_120_products", |b| {
        let mut session = fresh_agent_session(&html);
        b.iter(|| {
            black_box(
                session
                    .evaluate_strict(
                        r#"document.querySelectorAll('[data-component-type="s-search-result"]').length"#,
                        false,
                    )
                    .expect("agent eval should return a count"),
            );
        })
    });

    c.bench_function("agent_act_fill_without_observation", |b| {
        let mut session = fresh_agent_session(&html);
        b.iter(|| {
            black_box(session.act_without_observation(&json!({
                "type": "fill",
                "selector": "#twotabsearchtextbox",
                "value": "laptop bag",
                "force": true,
            })));
        })
    });

    c.bench_function("agent_observe_120_products", |b| {
        let mut session = fresh_agent_session(&html);
        b.iter(|| {
            black_box(session.observe());
        })
    });
}

fn engine_session_cold_start(c: &mut Criterion) {
    c.bench_function("engine_session_new_lazy_about_blank", |b| {
        b.iter(|| {
            black_box(EngineSession::new(black_box(
                "bench-lazy-about-blank".to_string(),
            )));
        })
    });

    c.bench_function("engine_session_first_about_blank_eval", |b| {
        b.iter_batched(
            || EngineSession::new("bench-first-eval".to_string()),
            |mut session| {
                black_box(session.evaluate_strict("location.href", false))
                    .expect("first about:blank evaluate should initialize V8");
            },
            BatchSize::SmallInput,
        )
    });

    c.bench_function("engine_session_warm_about_blank_eval", |b| {
        let mut session = EngineSession::new("bench-warm-eval".to_string());
        session
            .evaluate_strict("location.href", false)
            .expect("benchmark warmup should initialize V8");
        b.iter(|| {
            black_box(session.evaluate_strict("location.href", false))
                .expect("warm about:blank evaluate should succeed");
        })
    });
}

fn author_rules_index_reuse(c: &mut Criterion) {
    let html = rule_heavy_document(500, 1_000);
    let session = fresh_agent_session(&html);
    // Prime the lazy index outside the measured loop. With
    // STEER_DISABLE_AUTHOR_RULES_INDEX_CACHE=1 this still exercises the old
    // behavior because every snapshot rebuilds and discards the index.
    black_box(session.dom_snapshot_nodes());
    c.bench_function("engine_dom_snapshot_500_nodes_1000_rules", |b| {
        b.iter(|| black_box(session.dom_snapshot_nodes()))
    });
}

fn heavy_html_document(target_bytes: usize) -> String {
    let mut html =
        String::from("<!doctype html><html><head><title>Bench</title></head><body><main>");
    let block = "<section class=\"story\"><h2>SteerBrowser native benchmark story headline</h2><p>The quick brown fox jumps over the lazy dog while exercising layout, cascade, and extraction code paths.</p><ul><li>alpha</li><li>beta</li><li>gamma</li><li>delta</li></ul></section>";
    while html.len() < target_bytes {
        html.push_str(block);
    }
    html.push_str("</main></body></html>");
    html
}

fn styled_fixture_document(nodes: usize) -> String {
    let mut html = String::from(
        "<!doctype html><html><head><style>body{margin:0;font-family:'Liberation Sans',sans-serif;background:#f5f7fb;}\
         .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:16px;}\
         .card{background:#ffffff;border:1px solid #d6dbe7;border-radius:10px;padding:12px;box-shadow:0 1px 2px rgba(12,18,28,.08);}\
         .card:nth-child(2n){background:#eef4ff;}\
         .card:nth-child(3n){color:#13315c;}\
         .title{display:block;font-size:18px;font-weight:700;margin-bottom:6px;}\
         .price{display:block;color:#0d9488;font-weight:600;margin-top:8px;}\
         button{display:inline-block;padding:6px 10px;border:1px solid #1d4ed8;background:#2563eb;color:#fff;border-radius:999px;}\
         </style></head><body><div class=\"grid\">",
    );
    for index in 0..nodes {
        html.push_str(&format!(
            "<article class=\"card item-{index}\"><span class=\"title\">Native card {index}</span><p>Benchmark content for item {index} with layout and cascade pressure.</p><button>Add</button><span class=\"price\">${}</span></article>",
            100 + index
        ));
    }
    html.push_str("</div></body></html>");
    html
}

fn rule_heavy_document(nodes: usize, rules: usize) -> String {
    let mut html = String::from("<!doctype html><html><head><style>");
    for index in 0..rules {
        html.push_str(&format!(
            ".item-{index} > .label[data-kind='item']{{color:rgb({},{},{});}}",
            index % 255,
            (index * 3) % 255,
            (index * 7) % 255,
        ));
    }
    html.push_str("</style></head><body><main>");
    for index in 0..nodes {
        html.push_str(&format!(
            "<article class='item-{index}'><span class='label' data-kind='item'>Item {index}</span></article>"
        ));
    }
    html.push_str("</main></body></html>");
    html
}

fn render_fixture_document() -> String {
    let mut html = String::from(
        "<!doctype html><html><head><style>body{margin:0;background:#f8fafc;color:#0f172a;font-family:'Liberation Sans',sans-serif;}\
         header{height:88px;background:linear-gradient(90deg,#0f172a,#1d4ed8);color:#fff;padding:20px 28px;}\
         main{padding:24px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px;}\
         .panel{background:#fff;border:1px solid #dbe3f0;border-radius:14px;padding:18px;min-height:140px;}\
         .metric{font-size:28px;font-weight:700;color:#1d4ed8;}\
         .label{display:block;margin-top:6px;color:#475569;}\
         .cta{margin-top:12px;display:inline-block;padding:8px 14px;border-radius:999px;background:#0f766e;color:#fff;border:1px solid #115e59;}\
         </style></head><body><header><h1>SteerBrowser Native Benchmark Dashboard</h1><p>Persistent runtime, layout, paint, and rasterization all active.</p></header><main>",
    );
    for index in 0..18 {
        html.push_str(&format!(
            "<section class=\"panel\"><div class=\"metric\">{}</div><span class=\"label\">Subsystem {index}</span><p>Rendering panel {index} with repeated text to exercise glyph rasterization and background fills.</p><button class=\"cta\">Inspect</button></section>",
            1000 + index * 7
        ));
    }
    html.push_str("</main></body></html>");
    html
}

fn fresh_agent_session(html: &str) -> EngineSession {
    let mut session = EngineSession::new("bench-agent-loop".to_string());
    session.load_html("https://example.test/s?k=laptop", html);
    session
}

fn agent_search_results_document(products: usize) -> String {
    let mut product_cards = String::new();
    for index in 0..products {
        product_cards.push_str(&format!(
            r#"
<article class="s-search-result-item" data-asin="ASIN{index:06}" data-component-type="s-search-result">
  <a class="s-product-image-link" href="/dp/ASIN{index:06}">
    <img class="s-image" src="/images/laptop-{index}.jpg" alt="Laptop model {index}">
  </a>
  <h2 class="s-product-title">
    <a class="s-product-title-link" href="/dp/ASIN{index:06}">Laptop Model {index} Premium 16GB RAM</a>
  </h2>
  <p class="s-product-price">${price}.99</p>
  <p class="s-product-rating">{rating} out of 5 stars, {reviews} reviews</p>
  <button class="s-add-to-cart" data-asin="ASIN{index:06}">Add to Cart</button>
  <button class="s-wishlist" data-asin="ASIN{index:06}">Save</button>
</article>
"#,
            price = 700 + (index % 900),
            rating = 3 + (index % 20) / 10,
            reviews = (index + 1) * 17,
        ));
    }

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Agent Bench Search Results</title>
  <style>
    body {{ font-family: Arial, sans-serif; margin: 0; }}
    header {{ display: flex; gap: 12px; padding: 12px; background: #232f3e; color: white; }}
    main {{ display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; padding: 16px; }}
    article {{ border: 1px solid #ddd; padding: 12px; }}
    h2 {{ font-size: 14px; line-height: 1.25; }}
    button {{ margin-right: 4px; }}
  </style>
</head>
<body>
  <header>
    <a href="/" aria-label="Home">steer shop</a>
    <form id="search-form" action="/s" method="get">
      <label for="twotabsearchtextbox">Search</label>
      <input id="twotabsearchtextbox" name="field-keywords" value="laptop">
      <button id="nav-search-submit" type="submit">Search</button>
    </form>
    <a id="nav-cart" href="/cart">Cart</a>
  </header>
  <nav>{nav}</nav>
  <main id="search-results">{product_cards}</main>
</body>
</html>"#,
        nav = (0..32)
            .map(|index| format!(r#"<a href="/dept/{index}">Department {index}</a>"#))
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

criterion_group!(
    benches,
    parse_html_200kb,
    cascade_css_100_nodes,
    layout_500_nodes,
    render_png,
    agent_loop_semantic_probes,
    engine_session_cold_start,
    author_rules_index_reuse
);
criterion_main!(benches);
