use serde_json::json;
use steer_engine::EngineSession;
use steer_fingerprint::chrome_macos_profile;

#[test]
fn navigation_does_not_leak_page_globals_or_prototype_mutations() {
    let mut session = EngineSession::new("runtime-isolation-prototypes".to_string());
    session.load_html(
        "https://example.test/first",
        r#"<!doctype html>
           <title>First</title>
           <script>
             window.__steerPageLeak = "first";
             Array.prototype.__steerArrayLeak = "first";
             Object.prototype.__steerObjectLeak = "first";
             EventTarget.prototype.__steerEventLeak = "first";
           </script>"#,
    );

    assert_eq!(
        session.evaluate(
            r#"({
              global: window.__steerPageLeak,
              array: [].__steerArrayLeak,
              object: ({}).__steerObjectLeak,
              event: document.__steerEventLeak,
            })"#,
        ),
        json!({
            "global": "first",
            "array": "first",
            "object": "first",
            "event": "first",
        })
    );

    session.load_html(
        "https://example.test/second",
        "<!doctype html><title>Second</title><main>clean page</main>",
    );

    assert_eq!(
        session.evaluate(
            r#"({
              global: typeof window.__steerPageLeak,
              array: typeof [].__steerArrayLeak,
              object: typeof ({}).__steerObjectLeak,
              event: typeof document.__steerEventLeak,
            })"#,
        ),
        json!({
            "global": "undefined",
            "array": "undefined",
            "object": "undefined",
            "event": "undefined",
        }),
        "a navigation must receive a pristine page realm even when the prior page poisoned globals and shared prototypes",
    );
}

#[test]
fn navigation_restores_fingerprint_descriptors_after_page_tampering() {
    let mut session = EngineSession::new("runtime-isolation-fingerprint".to_string());
    session.load_html(
        "https://example.test/first",
        r#"<!doctype html>
           <title>First</title>
           <script>
             Object.defineProperty(Navigator.prototype, "userAgent", {
               configurable: true,
               get: () => "tampered-agent",
             });
             Object.defineProperty(Navigator.prototype, "webdriver", {
               configurable: true,
               get: () => true,
             });
             Object.defineProperty(Screen.prototype, "width", {
               configurable: true,
               get: () => 1,
             });
           </script>"#,
    );

    assert_eq!(
        session.evaluate(
            r#"({
              userAgent: navigator.userAgent,
              webdriver: navigator.webdriver,
              screenWidth: screen.width,
            })"#,
        ),
        json!({
            "userAgent": "tampered-agent",
            "webdriver": true,
            "screenWidth": 1,
        })
    );

    session.load_html(
        "https://example.test/second",
        "<!doctype html><title>Second</title><main>clean page</main>",
    );

    let profile = chrome_macos_profile();
    assert_eq!(
        session.evaluate(
            r#"({
              userAgent: navigator.userAgent,
              webdriver: navigator.webdriver,
              screenWidth: screen.width,
            })"#,
        ),
        json!({
            "userAgent": profile.user_agent,
            "webdriver": false,
            "screenWidth": profile.screen.width,
        }),
        "fingerprint-facing descriptors must be reinstalled from the selected profile for every page realm",
    );
}
