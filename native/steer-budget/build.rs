use std::path::PathBuf;
use std::process::Command;

fn node_include_dir() -> PathBuf {
    if let Some(path) = std::env::var_os("NODE_INCLUDE_DIR") {
        return PathBuf::from(path);
    }

    let output = Command::new("node")
        .args([
            "-p",
            "require('node:path').resolve(process.execPath, '../../include/node')",
        ])
        .output()
        .expect("node must be available to build steer-budget");
    if !output.status.success() {
        panic!("failed to locate Node include directory");
    }
    PathBuf::from(String::from_utf8_lossy(&output.stdout).trim())
}

fn main() {
    if std::env::var_os("CARGO_FEATURE_NODE_ADDON").is_some() {
        napi_build::setup();
    }

    let include_dir = node_include_dir();
    cc::Build::new()
        .cpp(true)
        .file("src/v8_bridge.cc")
        .include(include_dir)
        .flag_if_supported("-std=c++20")
        .compile("steer_budget_v8_bridge");
}
