use std::time::Instant;

use serde_json::{json, Value};
use steer_engine::EngineSession;

fn main() {
    let args = Args::parse();
    let html = build_search_results_html(args.products);
    let mut samples = Vec::new();
    let mut last_summary = json!({});

    for iteration in 0..args.iterations {
        let mut session = EngineSession::new(format!("bench-agent-loop-{iteration}"));
        let url = "https://example.test/s?k=laptop";

        let load_started = Instant::now();
        let initial = session.load_html(url, html.clone());
        let cold_load_observe_us = load_started.elapsed().as_micros() as u64;

        let state_started = Instant::now();
        let agent_state = session.agent_state(false, Some(24));
        let agent_state_us = state_started.elapsed().as_micros() as u64;

        let next_started = Instant::now();
        let agent_next = session.agent_next_step();
        let agent_next_us = next_started.elapsed().as_micros() as u64;

        let session_state_started = Instant::now();
        let session_state = session.session_state();
        let session_state_us = session_state_started.elapsed().as_micros() as u64;

        let eval_started = Instant::now();
        let result_count = session
            .evaluate_strict(
                r#"document.querySelectorAll('[data-component-type="s-search-result"]').length"#,
                false,
            )
            .unwrap_or_else(|error| json!({ "error": error.to_string() }));
        let evaluate_us = eval_started.elapsed().as_micros() as u64;

        let act_started = Instant::now();
        let action_dispatched = session.act_without_observation(&json!({
            "type": "fill",
            "selector": "#twotabsearchtextbox",
            "value": "laptop bag",
            "force": true,
        }));
        let act_no_observe_us = act_started.elapsed().as_micros() as u64;

        let observe_started = Instant::now();
        let observed = session.observe();
        let observe_us = observe_started.elapsed().as_micros() as u64;

        last_summary = json!({
            "title": observed.title,
            "initialInteractables": initial.interactables.len(),
            "finalInteractables": observed.interactables.len(),
            "markdownBytes": observed.markdown.len(),
            "agentStateControls": agent_state["controls"].as_array().map(Vec::len).unwrap_or_default(),
            "agentNextAction": agent_next.get("action").cloned().unwrap_or(Value::Null),
            "sessionStateAgentNextAction": session_state.agent_next.get("action").cloned().unwrap_or(Value::Null),
            "resultCount": result_count,
            "actionDispatched": action_dispatched,
        });
        samples.push(json!({
            "coldLoadObserveUs": cold_load_observe_us,
            "agentStateUs": agent_state_us,
            "agentNextUs": agent_next_us,
            "sessionStateUs": session_state_us,
            "evaluateUs": evaluate_us,
            "actNoObserveUs": act_no_observe_us,
            "observeUs": observe_us,
        }));
    }

    let report = json!({
        "benchmark": "native-agent-loop",
        "products": args.products,
        "iterations": args.iterations,
        "htmlBytes": html.len(),
        "summary": {
            "coldLoadObserveUs": stats(&samples, "coldLoadObserveUs"),
            "agentStateUs": stats(&samples, "agentStateUs"),
            "agentNextUs": stats(&samples, "agentNextUs"),
            "sessionStateUs": stats(&samples, "sessionStateUs"),
            "evaluateUs": stats(&samples, "evaluateUs"),
            "actNoObserveUs": stats(&samples, "actNoObserveUs"),
            "observeUs": stats(&samples, "observeUs"),
        },
        "lastRun": last_summary,
        "samples": samples,
    });

    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}

#[derive(Debug)]
struct Args {
    products: usize,
    iterations: usize,
}

impl Args {
    fn parse() -> Self {
        let mut products = 120;
        let mut iterations = 5;
        let mut args = std::env::args().skip(1).peekable();

        while let Some(arg) = args.next() {
            if let Some(value) = arg.strip_prefix("--products=") {
                products = parse_usize(value, products);
            } else if arg == "--products" {
                if let Some(value) = args.next() {
                    products = parse_usize(&value, products);
                }
            } else if let Some(value) = arg.strip_prefix("--iterations=") {
                iterations = parse_usize(value, iterations);
            } else if arg == "--iterations" {
                if let Some(value) = args.next() {
                    iterations = parse_usize(&value, iterations);
                }
            } else if arg == "--help" || arg == "-h" {
                print_help_and_exit();
            }
        }

        Self {
            products: products.clamp(1, 5_000),
            iterations: iterations.clamp(1, 100),
        }
    }
}

fn print_help_and_exit() -> ! {
    println!(
        "Usage: cargo run --release -p steer-engine --example agent_loop_bench -- [--products N] [--iterations N]"
    );
    std::process::exit(0);
}

fn parse_usize(value: &str, fallback: usize) -> usize {
    value.parse::<usize>().unwrap_or(fallback)
}

fn stats(samples: &[Value], key: &str) -> Value {
    let mut values = samples
        .iter()
        .filter_map(|sample| sample[key].as_u64())
        .collect::<Vec<_>>();
    values.sort_unstable();
    if values.is_empty() {
        return json!({ "min": 0, "p50": 0, "p95": 0, "max": 0, "avg": 0.0 });
    }
    let sum = values.iter().sum::<u64>();
    json!({
        "min": values[0],
        "p50": percentile(&values, 0.50),
        "p95": percentile(&values, 0.95),
        "max": values[values.len() - 1],
        "avg": sum as f64 / values.len() as f64,
    })
}

fn percentile(values: &[u64], percentile: f64) -> u64 {
    let index = ((values.len().saturating_sub(1)) as f64 * percentile).round() as usize;
    values[index.min(values.len() - 1)]
}

fn build_search_results_html(products: usize) -> String {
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
