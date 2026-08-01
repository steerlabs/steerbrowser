//! Explicit host-filesystem boundary for CDP downloads.
//!
//! Steer Browser's runtime stays in memory by default. The sole exception is
//! an explicit `Browser.setDownloadBehavior` request with a caller-provided
//! download directory. Keeping that opt-in write path in this small adapter
//! makes the side effect auditable and keeps protocol/state orchestration free
//! of ambient filesystem access.

use std::io::Write;
use std::path::{Path, PathBuf};

pub(crate) fn persist_download(
    download_root: &Path,
    guid: &str,
    suggested_filename: &str,
    use_guid: bool,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    std::fs::create_dir_all(download_root)
        .map_err(|error| format!("could not create download directory: {error}"))?;
    let root = std::fs::canonicalize(download_root)
        .map_err(|error| format!("could not resolve download directory: {error}"))?;
    if !root.is_dir() {
        return Err("download path is not a directory".to_string());
    }

    let temp_path = root.join(format!(".steer-{guid}.part"));
    let mut temp = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .map_err(|error| format!("could not create temporary download: {error}"))?;
    let write_result = (|| {
        temp.write_all(bytes)
            .map_err(|error| format!("could not write download: {error}"))?;
        temp.sync_all()
            .map_err(|error| format!("could not flush download: {error}"))
    })();
    drop(temp);
    if let Err(error) = write_result {
        let _ = std::fs::remove_file(&temp_path);
        return Err(error);
    }

    let base_filename = if use_guid {
        guid.to_string()
    } else {
        sanitize_download_filename(suggested_filename.to_string())
    };
    let mut published = None;
    let attempts = if use_guid { 1 } else { 1_000 };
    for index in 0..attempts {
        let filename = if index == 0 {
            base_filename.clone()
        } else {
            numbered_download_filename(&base_filename, index)
        };
        let candidate = root.join(filename);
        match std::fs::symlink_metadata(&candidate) {
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                let _ = std::fs::remove_file(&temp_path);
                return Err(format!("could not inspect download destination: {error}"));
            }
        }
        match std::fs::hard_link(&temp_path, &candidate) {
            Ok(()) => {
                published = Some(candidate);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                let _ = std::fs::remove_file(&temp_path);
                return Err(format!("could not publish download atomically: {error}"));
            }
        }
    }
    let _ = std::fs::remove_file(&temp_path);
    published.ok_or_else(|| "could not allocate a unique download filename".to_string())
}

pub(crate) fn sanitize_download_filename(filename: String) -> String {
    let filename = filename
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '\0' => '_',
            ch if ch.is_control() => '_',
            _ => ch,
        })
        .collect::<String>()
        .trim()
        .trim_matches('.')
        .to_string();
    let filename = if filename.is_empty() || matches!(filename.as_str(), "." | "..") {
        "download".to_string()
    } else {
        filename
    };
    truncate_filename(filename, 240)
}

fn truncate_filename(filename: String, max_bytes: usize) -> String {
    if filename.len() <= max_bytes {
        return filename;
    }
    let extension = Path::new(&filename)
        .extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| extension.len() <= 24)
        .map(|extension| format!(".{extension}"))
        .unwrap_or_default();
    let stem_budget = max_bytes.saturating_sub(extension.len()).max(1);
    let mut boundary = stem_budget.min(filename.len());
    while !filename.is_char_boundary(boundary) {
        boundary -= 1;
    }
    format!("{}{}", &filename[..boundary], extension)
}

fn numbered_download_filename(filename: &str, index: usize) -> String {
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("download");
    match path.extension().and_then(|extension| extension.to_str()) {
        Some(extension) => format!("{stem} ({index}).{extension}"),
        None => format!("{stem} ({index})"),
    }
}
