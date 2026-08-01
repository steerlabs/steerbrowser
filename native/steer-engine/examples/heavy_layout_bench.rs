//! Heavy-CSS layout micro-benchmark. Stresses the per-element
//! cascade and pseudo-element cascade so a regression in layout
//! perf — like the pre-fix 7.5 s python.org rebuild — surfaces
//! before it lands in production.
//!
//! Run: `cargo run --release -p steer-engine --example heavy_layout_bench
//!       -- [--rules 200] [--nodes 700] [--iters 3]`
//!
//! With `STEER_NATIVE_TRACE_LAYOUT=1` the underlying
//! `create_layout_snapshot_with_rules` prints per-step timings.

use std::time::Instant;

use steer_engine::EngineSession;

fn main() {
    let args = Args::parse();
    let html = build_heavy_html(args.rules, args.nodes);
    println!(
        "html bytes={} rules={} nodes={} iters={}",
        html.len(),
        args.rules,
        args.nodes,
        args.iters
    );
    let mut session = EngineSession::new("bench-heavy-layout".to_string());
    let url = "https://example.test/heavy";

    // Cold load: parse + first layout snapshot.
    let started = Instant::now();
    let _initial = session.load_html(url, html.clone());
    println!("cold-load ms={}", started.elapsed().as_millis());

    // Warm observe: layout cache should hit.
    for iteration in 0..args.iters {
        let started = Instant::now();
        let observation = session.observe();
        let observe_ms = started.elapsed().as_millis();

        let visualize_started = Instant::now();
        let _ = session.render_visual();
        let visualize_ms = visualize_started.elapsed().as_millis();

        let act_started = Instant::now();
        let dispatched = session.act_without_observation(&serde_json::json!({
            "type": "click",
            "x": 100,
            "y": 80,
        }));
        let act_ms = act_started.elapsed().as_millis();
        let interactables = observation
            .extraction
            .as_ref()
            .map(|extraction| extraction.interactables.len())
            .unwrap_or_default();
        println!(
            "iter={iteration} observe-ms={observe_ms} visualize-ms={visualize_ms} \
             act-ms={act_ms} dispatched={dispatched} interactables={interactables}"
        );
    }

    // Scroll-driven re-layout: each step changes only `scroll_y`.
    // The layout snapshot cache should miss (new scroll = new key) but
    // the cascade cache should hit on every element. Without the
    // cascade cache, every step would pay the full cascade.
    println!("--- scroll re-layout sequence ---");
    for step in 1..=5 {
        let scroll_y = step * 200;
        let started = Instant::now();
        session.act_without_observation(&serde_json::json!({
            "type": "scroll",
            "x": 0,
            "y": scroll_y,
        }));
        let act_ms = started.elapsed().as_millis();
        let observe_started = Instant::now();
        let _ = session.observe();
        let observe_ms = observe_started.elapsed().as_millis();
        let render_started = Instant::now();
        let _ = session.render_visual();
        let render_ms = render_started.elapsed().as_millis();
        println!("step={step} scroll-y={scroll_y} act-ms={act_ms} observe-ms={observe_ms} render-ms={render_ms}");
    }
}

struct Args {
    rules: usize,
    nodes: usize,
    iters: usize,
}

impl Args {
    fn parse() -> Self {
        let mut rules = 200;
        let mut nodes = 700;
        let mut iters = 3;
        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            if let Some(value) = arg.strip_prefix("--rules=") {
                rules = value.parse().unwrap_or(rules);
            } else if arg == "--rules" {
                rules = args.next().and_then(|v| v.parse().ok()).unwrap_or(rules);
            } else if let Some(value) = arg.strip_prefix("--nodes=") {
                nodes = value.parse().unwrap_or(nodes);
            } else if arg == "--nodes" {
                nodes = args.next().and_then(|v| v.parse().ok()).unwrap_or(nodes);
            } else if let Some(value) = arg.strip_prefix("--iters=") {
                iters = value.parse().unwrap_or(iters);
            } else if arg == "--iters" {
                iters = args.next().and_then(|v| v.parse().ok()).unwrap_or(iters);
            }
        }
        Self {
            rules: rules.clamp(1, 10_000),
            nodes: nodes.clamp(10, 100_000),
            iters: iters.clamp(1, 100),
        }
    }
}

fn build_heavy_html(rules: usize, nodes: usize) -> String {
    let mut css = String::new();
    css.push_str("body{margin:0;font-family:Helvetica,Arial,sans-serif;}\n");
    for index in 0..rules {
        // Mix selector kinds: tag, class, descendant, pseudo.
        let bucket = index % 5;
        match bucket {
            0 => css.push_str(&format!(
                ".class-{index} {{ color: rgb({r},{g},{b}); padding: {p}px; }}\n",
                r = index % 256,
                g = (index * 3) % 256,
                b = (index * 7) % 256,
                p = (index % 16) + 4
            )),
            1 => css.push_str(&format!(
                "section .nested-{index} a {{ text-decoration: underline; margin: {m}px; }}\n",
                m = index % 12
            )),
            2 => css.push_str(&format!(
                "#item-{index} > span {{ font-weight: bold; line-height: 1.5; }}\n"
            )),
            3 => css.push_str(&format!(
                ".grid-cell-{index}::before {{ content: ''; display: block; width: 8px; }}\n"
            )),
            _ => css.push_str(&format!(
                "div.box.kind-{index} p {{ font-size: {s}px; }}\n",
                s = 12 + (index % 6)
            )),
        }
    }

    let mut body = String::new();
    let leaves_per_section = 6;
    let sections = (nodes / (leaves_per_section + 1)).max(1);
    for section in 0..sections {
        let class_index = section % rules.max(1);
        body.push_str(&format!(
            r#"<section id="item-{section}" class="class-{class_index} grid-cell-{class_index}">"#
        ));
        for leaf in 0..leaves_per_section {
            let kind = (section * leaves_per_section + leaf) % rules.max(1);
            body.push_str(&format!(
                "<div class=\"box kind-{kind} nested-{kind}\">\
                  <p>Item {section}/{leaf} <a href=\"/d/{section}/{leaf}\">link</a></p>\
                  <span>tag-{kind}</span>\
                </div>"
            ));
        }
        body.push_str("</section>");
    }

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Heavy Layout Bench</title>
  <style>{css}</style>
</head>
<body>
  <header>
    <a href="/">home</a>
    <input id="search" type="search" name="q" placeholder="search">
  </header>
  <main>{body}</main>
</body>
</html>"#
    )
}
