use steer_dom::DocumentArena;

const REACTDEV: &str = include_str!("fixtures/reactdev.html");

#[test]
fn parse_is_deterministic_on_large_ssr_page() {
    let mut counts = Vec::new();
    for i in 0..50 {
        let dom = DocumentArena::parse(REACTDEV).expect("parse ok");
        let next = dom.query_selector(dom.document(), "#__next");
        let next_children = next
            .map(|n| dom.element_children(n).len())
            .unwrap_or(usize::MAX);
        let links = dom.query_selector_all(dom.document(), "a[href]").len();
        let nodes = dom.len();
        if links == 0 || next_children == 0 {
            eprintln!("iter {i}: EMPTY links={links} next_children={next_children} nodes={nodes}");
        }
        counts.push((links, next_children, nodes));
    }
    let first = counts[0];
    let all_same = counts.iter().all(|c| *c == first);
    eprintln!(
        "first parse: links={} next_children={} nodes={}",
        first.0, first.1, first.2
    );
    assert!(all_same, "parse non-deterministic: {counts:?}");
    assert!(first.0 > 50, "expected many links, got {}", first.0);
}
