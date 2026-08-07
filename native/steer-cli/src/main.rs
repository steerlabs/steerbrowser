//! `steer` — a native browser for AI agents, as a single binary.
//!
//! Two roles in one executable:
//!   * `steer fetch` runs as a direct one-shot process.
//!   * `steer serve` explicitly runs the persistent HTTP API used by
//!     stateful sessions and remote clients.
//!
//! Output goes to stdout as plain text an agent can read or pipe straight
//! into grep/jq — no framework to learn.

use anyhow::{anyhow, Result};
use clap::{CommandFactory, Parser, Subcommand};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

use steer_server::{serve, AppState};

mod client;

#[derive(Debug, Parser)]
#[command(
    name = "steer",
    version,
    about = "Native browser for AI agents: fetch and interact with the live web",
    long_about = "Native browser for AI agents.\n\n\
        Common commands:\n  \
        steer fetch <url>        Render a page (JS + dynamic), print full outerHTML\n  \
        steer open <url>         Start an interactive session, print a page summary\n  \
        steer click <id> <sel>   Click an element in a session\n  \
        steer fill <id> <sel> <v> Fill an input in a session\n\n\
        fetch runs directly. Start `steer serve` for persistent sessions.",
    disable_help_subcommand = true
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,

    /// Run client commands in SteerBrowser Cloud.
    #[arg(long, global = true, conflicts_with = "local")]
    cloud: bool,
    /// Force client commands to run locally.
    #[arg(long, global = true, conflicts_with = "cloud")]
    local: bool,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Run the persistent engine server (HTTP/SABP/CDP APIs).
    Serve {
        /// Host to bind. Defaults to loopback for a safe local server.
        #[arg(long, env = "STEER_NATIVE_HOST", default_value = "127.0.0.1")]
        host: String,
        /// Port to bind.
        #[arg(long, env = "STEER_NATIVE_PORT", default_value_t = 8788)]
        port: u16,
    },

    /// Render a URL (runs JavaScript + dynamic content) and print it.
    /// Prints the full rendered DOM (outerHTML) by default — the whole
    /// page, unfiltered, for the agent to extract from. Use `--format
    /// markdown` for a curated reader view, `text` for flattened innerText.
    Fetch {
        url: String,
        /// html (default, full rendered DOM), markdown, text, or json.
        #[arg(
            long,
            default_value = "html",
            value_parser = ["html", "markdown", "md", "text", "txt", "json"]
        )]
        format: String,
        /// Truncate output to at most N characters (0 = no limit).
        #[arg(long, default_value_t = 0)]
        max_chars: usize,
        /// Navigation timeout in milliseconds.
        #[arg(long, default_value_t = 45_000)]
        timeout: u64,
        /// Wait before capture: load | domcontentloaded | networkidle.
        #[arg(
            long,
            value_parser = ["load", "domcontentloaded", "networkidle"]
        )]
        wait_until: Option<String>,
        /// Wait for a CSS selector (or a number of milliseconds) before capture.
        #[arg(long)]
        wait_for: Option<String>,
        /// Region hint for locale/timezone + Accept-Language, e.g. US, JP, DE.
        #[arg(long)]
        region: Option<String>,
        /// Route this request through an HTTP/HTTPS proxy URL.
        #[arg(long)]
        proxy: Option<String>,
    },

    /// Open an interactive session and print a summary of the landed page.
    Open {
        url: String,
        #[arg(long, default_value_t = 45_000)]
        timeout: u64,
    },

    /// Navigate an existing session to a new URL.
    Goto {
        session: String,
        url: String,
        #[arg(long, default_value_t = 45_000)]
        timeout: u64,
    },

    /// Click an element (CSS selector) in a session.
    Click {
        session: String,
        selector: String,
        #[arg(long, default_value_t = 30_000)]
        timeout: u64,
    },

    /// Fill an input (CSS selector) with a value in a session.
    Fill {
        session: String,
        selector: String,
        value: String,
        #[arg(long, default_value_t = 30_000)]
        timeout: u64,
    },

    /// Evaluate a JavaScript expression in a session and print the value.
    Eval {
        session: String,
        expression: String,
        #[arg(long, default_value_t = 30_000)]
        timeout: u64,
    },

    /// Re-read the current page of a session as markdown.
    Read {
        session: String,
        #[arg(long, default_value_t = 0)]
        max_chars: usize,
        #[arg(long, default_value_t = 30_000)]
        timeout: u64,
    },

    /// Close an interactive session and free its memory.
    Close { session: String },

    /// Report whether an explicit engine server is up and its session metrics.
    Status,
}

fn print_snapshot(snap: &client::Snapshot) {
    println!("session {}", snap.session_id);
    println!("url     {}", snap.url);
    if !snap.title.is_empty() {
        println!("title   {}", snap.title);
    }
    println!(
        "links   {}   interactables {}",
        snap.links, snap.interactables
    );
    if let Some(challenge) = &snap.challenge {
        println!("challenge {challenge}");
    }
    if let Some(action) = &snap.agent_next {
        println!("agentNext {action}");
    }
}

fn truncate(text: &str, max_chars: usize) -> String {
    if max_chars == 0 || text.chars().count() <= max_chars {
        return text.to_string();
    }
    let truncated: String = text.chars().take(max_chars).collect();
    format!("{truncated}\n\n[...truncated to {max_chars} chars]")
}

async fn run_serve(host: &str, port: u16) -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();
    let listener = TcpListener::bind((host, port)).await?;
    if std::env::var("STEER_NATIVE_PRINT_ADDR").ok().as_deref() == Some("1") {
        if let Ok(address) = listener.local_addr() {
            println!("STEER_NATIVE_LISTEN={address}");
        }
    }
    serve(listener, AppState::default()).await
}

async fn run_client(command: Command, target: client::ExecutionTarget) -> Result<()> {
    match command {
        Command::Fetch {
            url,
            format,
            max_chars,
            timeout,
            wait_until,
            wait_for,
            region,
            proxy,
        } => {
            let opts = client::FetchOpts {
                wait_until,
                wait_for,
                region,
                proxy,
            };
            let result = if target.is_local() {
                client::fetch_direct(&url, &format, timeout, opts).await?
            } else {
                let remote = client::remote_client(&target)?;
                client::fetch_remote(&remote, &url, &format, timeout, opts).await?
            };
            if let Some(challenge) = &result.challenge {
                eprintln!(
                    "[steer] {url} surfaced an anti-bot challenge ({challenge}); returning what rendered"
                );
            }
            match format.as_str() {
                "json" => println!("{}", result.content),
                _ => {
                    // Context goes to stderr so stdout stays pure page
                    // content the agent can pipe straight into a file/grep.
                    let title = if result.title.is_empty() {
                        result.final_url.clone()
                    } else {
                        result.title.clone()
                    };
                    eprintln!(
                        "[steer] {title} — {} (HTTP {})",
                        result.final_url, result.status
                    );
                    println!("{}", truncate(&result.content, max_chars));
                }
            }
        }
        Command::Open { url, timeout } => {
            let remote = client::session_client(&target).await?;
            let snap = client::open(&remote, &url, timeout).await?;
            print_snapshot(&snap);
        }
        Command::Goto {
            session,
            url,
            timeout,
        } => {
            let remote = client::session_client(&target).await?;
            let snap = client::navigate(&remote, &session, &url, timeout).await?;
            print_snapshot(&snap);
        }
        Command::Click {
            session,
            selector,
            timeout,
        } => {
            let remote = client::session_client(&target).await?;
            let action =
                json!({ "type": "click", "selector": selector, "includeObservation": true });
            let snap = client::interact(&remote, &session, action, timeout).await?;
            print_snapshot(&snap);
        }
        Command::Fill {
            session,
            selector,
            value,
            timeout,
        } => {
            let remote = client::session_client(&target).await?;
            let action = json!({ "type": "fill", "selector": selector, "value": value, "includeObservation": true });
            let snap = client::interact(&remote, &session, action, timeout).await?;
            print_snapshot(&snap);
        }
        Command::Eval {
            session,
            expression,
            timeout,
        } => {
            let remote = client::session_client(&target).await?;
            let value = client::evaluate(&remote, &session, &expression, timeout).await?;
            match value {
                Value::String(text) => println!("{text}"),
                other => println!("{}", serde_json::to_string_pretty(&other)?),
            }
        }
        Command::Read {
            session,
            max_chars,
            timeout,
        } => {
            let remote = client::session_client(&target).await?;
            let markdown = client::read(&remote, &session, timeout).await?;
            println!("{}", truncate(&markdown, max_chars));
        }
        Command::Close { session } => {
            let remote = client::session_client(&target).await?;
            client::close(&remote, &session).await?;
            println!("closed {session}");
        }
        Command::Status => {
            let status = client::status(&target).await?;
            println!("{}", serde_json::to_string_pretty(&status)?);
        }
        Command::Serve { .. } => unreachable!("serve handled before client dispatch"),
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        None => {
            Cli::command().print_help()?;
            println!();
            Ok(())
        }
        Some(Command::Serve { .. }) if cli.cloud => Err(anyhow!(
            "`steer serve` always starts a local server; remove --cloud"
        )),
        Some(Command::Serve { host, port }) => run_serve(&host, port).await,
        Some(command) => {
            let target = client::resolve_target_from_env(cli.cloud, cli.local)?;
            run_client(command, target).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Cli, Command};
    use clap::Parser;

    #[test]
    fn no_arguments_selects_help_instead_of_server() {
        let cli = Cli::try_parse_from(["steer"]).expect("parse no-argument invocation");
        assert!(cli.command.is_none());
    }

    #[test]
    fn server_lifecycle_is_an_explicit_subcommand() {
        let cli = Cli::try_parse_from(["steer", "serve"]).expect("parse explicit server");
        assert!(matches!(
            cli.command,
            Some(Command::Serve {
                ref host,
                port: 8788
            }) if host == "127.0.0.1"
        ));
        assert!(!cli.cloud);
        assert!(!cli.local);
    }

    #[test]
    fn fetch_retains_agent_output_flags() {
        let cli = Cli::try_parse_from([
            "steer",
            "fetch",
            "https://example.com",
            "--format",
            "markdown",
            "--max-chars",
            "1000",
            "--wait-for",
            "#ready",
            "--region",
            "US",
        ])
        .expect("parse fetch");
        assert!(matches!(
            cli.command,
            Some(Command::Fetch {
                format,
                max_chars: 1000,
                wait_for: Some(wait_for),
                region: Some(region),
                ..
            }) if format == "markdown" && wait_for == "#ready" && region == "US"
        ));
    }

    #[test]
    fn fetch_rejects_unsupported_output_and_wait_modes() {
        let format =
            Cli::try_parse_from(["steer", "fetch", "https://example.com", "--format", "links"])
                .expect_err("unsupported output must fail at argument parsing")
                .to_string();
        assert!(format.contains("invalid value 'links'"));

        let wait = Cli::try_parse_from([
            "steer",
            "fetch",
            "https://example.com",
            "--wait-until",
            "idle",
        ])
        .expect_err("unsupported wait mode must fail at argument parsing")
        .to_string();
        assert!(wait.contains("invalid value 'idle'"));
    }

    #[test]
    fn target_flags_are_global_and_parse_after_the_subcommand() {
        let cloud = Cli::try_parse_from(["steer", "fetch", "https://example.com", "--cloud"])
            .expect("parse cloud fetch");
        assert!(cloud.cloud);
        assert!(!cloud.local);

        let local = Cli::try_parse_from(["steer", "open", "https://example.com", "--local"])
            .expect("parse local open");
        assert!(local.local);
        assert!(!local.cloud);
    }

    #[test]
    fn target_flags_are_mutually_exclusive() {
        let error = Cli::try_parse_from([
            "steer",
            "fetch",
            "https://example.com",
            "--cloud",
            "--local",
        ])
        .expect_err("conflicting targets must fail");
        let rendered = error.to_string();
        assert!(rendered.contains("--cloud"));
        assert!(rendered.contains("--local"));
    }
}
