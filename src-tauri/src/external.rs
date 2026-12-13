//! Only an explicit confirmation in the reader calls this boundary. A Markdown
//! destination never becomes a shell command or a URL inside our privileged view.
use tauri::Url;

fn destination(raw: &str) -> Result<Url, &'static str> {
    const INVALID: &str = "This link cannot be opened safely.";
    if raw
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '\\')
    {
        return Err(INVALID);
    }
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    match url.scheme() {
        "https" | "http"
            if url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
                && raw
                    .get(url.scheme().len()..)
                    .is_some_and(|tail| tail.starts_with("://")) =>
        {
            Ok(url)
        }
        "mailto" if url.query().is_none() && url.fragment().is_none() && url.cannot_be_a_base() => {
            let (local, domain) = url.path().split_once('@').ok_or(INVALID)?;
            if local.is_empty()
                || !local
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
                || !domain
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                || !domain.rsplit_once('.').is_some_and(|(name, suffix)| {
                    !name.is_empty()
                        && suffix.len() >= 2
                        && suffix.bytes().all(|c| c.is_ascii_alphabetic())
                })
            {
                return Err(INVALID);
            }
            Ok(url)
        }
        _ => Err(INVALID),
    }
}

#[tauri::command]
pub async fn open_confirmed_link(href: String) -> Result<(), String> {
    let url = destination(&href)?;
    #[cfg(target_os = "macos")]
    {
        super::on_disk(move || {
            let status = std::process::Command::new("/usr/bin/open")
                .arg(url.as_str())
                .status()
                .map_err(|e| e.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(
                    "macOS couldn’t open the link. Copy the address above to open it manually."
                        .into(),
                )
            }
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = url;
        Err("Copy the address to open it outside Lattice.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::destination;

    #[test]
    fn permits_web_and_plain_email_only() {
        // Validate without launching an external application or sending data.
        for link in [
            "https://example.invalid/a?q=3#b",
            "HTTP://localhost:8080/",
            "mailto:notes+test@example.invalid",
        ] {
            assert!(destination(link).is_ok(), "{link}");
        }
        for link in [
            "javascript:alert(1)",
            "data:text/plain,hello",
            "//example.invalid",
            "-a",
            "file:///tmp/foo",
            "https://a:b@example.invalid",
            "http:example.invalid",
            "https://example.invalid/\n",
            "https://example.invalid\\x",
            "mailto://example.invalid",
            "mailto:no-domain",
            "mailto:test@example.invalid?body=private",
            "mailto:test%0A@example.invalid",
            "mailto:a@example.invalid,b@example.invalid",
            "tauri://localhost",
        ] {
            assert!(destination(link).is_err(), "{link}");
        }
    }
}
