//! Job links pasted on the Queue page that aren't on the board: kept as
//! given, named from the posting's public API on Greenhouse, Lever and
//! Ashby (the same data their own careers pages show), else from the link.
//! Nothing about the user is sent anywhere.

use std::sync::LazyLock;
use std::time::Duration;

use serde_json::Value;

use crate::error::{ApiError, ApiResult};

/// A pasted link as stored: https, no credentials or spaces, at most 2,000
/// characters.
pub fn clean_link(raw: &str) -> ApiResult<String> {
    let url = raw.trim();
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| ApiError::bad("Paste the job’s link, starting with https://."))?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if url.chars().count() > 2000
        || host.is_empty()
        || host.contains(['@', ' '])
        || !host.contains('.')
        || url.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(ApiError::bad("That doesn’t look like a job link."));
    }
    Ok(url.to_owned())
}

fn host_and_path(url: &str) -> Option<(String, Vec<&str>, &str)> {
    let rest = url.strip_prefix("https://")?;
    let (before_query, query) = rest.split_once('?').unwrap_or((rest, ""));
    let before_query = before_query.split('#').next().unwrap_or("");
    let mut parts = before_query.split('/');
    let host = parts.next()?.to_ascii_lowercase();
    if host.contains(['@', ':']) {
        return None;
    }
    Some((host, parts.filter(|p| !p.is_empty()).collect(), query))
}

fn slug_ok(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('.')
        && s.len() <= 100
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn ends_with_host(host: &str, base: &str) -> bool {
    host == base || host.ends_with(&format!(".{base}"))
}

/// Where a posting's public data is, for a Greenhouse, Lever or Ashby job
/// link: (API address, job id). `None` for anything else.
pub fn posting_api(url: &str) -> Option<(String, String)> {
    let (host, path, query) = host_and_path(url)?;
    if ends_with_host(&host, "greenhouse.io") {
        // /{board}/jobs/{id}, or /embed/job_app?for={board}&token={id}.
        let (board, id) = match path.as_slice() {
            [board, "jobs", id, ..] => ((*board).to_owned(), (*id).to_owned()),
            ["embed", "job_app", ..] => {
                let get = |k: &str| {
                    query
                        .split('&')
                        .find_map(|kv| kv.strip_prefix(&format!("{k}=")).map(str::to_owned))
                };
                (get("for")?, get("token")?)
            }
            _ => return None,
        };
        let id_ok = !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit());
        return (slug_ok(&board) && id_ok).then(|| {
            (
                format!("https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}"),
                id,
            )
        });
    }
    let (company, id) = match path.as_slice() {
        [company, id, ..] if slug_ok(company) && slug_ok(id) => (*company, *id),
        _ => return None,
    };
    if host == "jobs.lever.co" {
        return Some((
            format!("https://api.lever.co/v0/postings/{company}/{id}"),
            id.to_owned(),
        ));
    }
    if host == "jobs.eu.lever.co" {
        return Some((
            format!("https://api.eu.lever.co/v0/postings/{company}/{id}"),
            id.to_owned(),
        ));
    }
    if host == "jobs.ashbyhq.com" {
        return Some((
            format!("https://api.ashbyhq.com/posting-api/job-board/{company}"),
            id.to_owned(),
        ));
    }
    None
}

/// (company, title) from a posting API's answer: Greenhouse's job, Lever's
/// posting, or the Ashby board's job with this id.
pub fn names_from(api: &str, json: &Value, id: &str) -> (Option<String>, Option<String>) {
    let text = |v: &Value| {
        v.as_str()
            .map(accounts::clean_line)
            .filter(|s| !s.is_empty())
            .map(|s| accounts::truncate_chars(&s, 200).to_owned())
    };
    if api.contains("greenhouse.io") {
        return (text(&json["company_name"]), text(&json["title"]));
    }
    if api.contains("lever.co") {
        return (None, text(&json["text"]));
    }
    let job = json["jobs"]
        .as_array()
        .and_then(|jobs| jobs.iter().find(|j| j["id"].as_str() == Some(id)));
    (None, job.and_then(|j| text(&j["title"])))
}

/// Names from the link alone: the company's slug on a job board ("acme-labs"
/// as "Acme Labs"), else the site's name.
pub fn guess_names(url: &str) -> (String, String) {
    let Some((host, path, query)) = host_and_path(url) else {
        return ("Company".into(), "Job application".into());
    };
    // Sites that hold many companies' postings: the company is in the path.
    let board = [
        "greenhouse.io",
        "lever.co",
        "ashbyhq.com",
        "apply.workable.com",
        "ats.rippling.com",
        "jobs.gem.com",
        "jobs.smartrecruiters.com",
        "jobs.jobvite.com",
        "app.careerpuck.com",
    ]
    .iter()
    .any(|b| ends_with_host(&host, b));
    let slug = if board {
        match path.as_slice() {
            ["embed", ..] => query
                .split('&')
                .find_map(|kv| kv.strip_prefix("for="))
                .unwrap_or(""),
            // Not a language ("en-US") or the site's own word before it.
            _ => path
                .iter()
                .find(|p| {
                    let b = p.as_bytes();
                    **p != "job-board" && !(b.len() == 5 && b[2] == b'-')
                })
                .copied()
                .unwrap_or(""),
        }
    } else {
        host.trim_start_matches("www.")
            .trim_start_matches("careers.")
            .trim_start_matches("jobs.")
            .split('.')
            .next()
            .unwrap_or("")
    };
    let words: Vec<String> = slug
        .split(['-', '_', '.'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next()
                .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                .unwrap_or_default()
        })
        .collect();
    let company = if words.is_empty() {
        host
    } else {
        words.join(" ")
    };
    (
        accounts::truncate_chars(&company, 200).to_owned(),
        "Job application".into(),
    )
}

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .connect_timeout(Duration::from_secs(3))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Mozilla/5.0 (compatible; JobBoardQueue/1.0)")
        .build()
        .unwrap_or_default()
});
const MAX_BYTES: usize = 3_000_000;

/// (company, title) for a pasted link: the posting's public API when it has
/// one (`look_up`), the link otherwise, or for what the API left out.
pub async fn names_for(url: &str, look_up: bool) -> (String, String) {
    let (mut company, mut title) = guess_names(url);
    let Some((api, id)) = posting_api(url).filter(|_| look_up) else {
        return (company, title);
    };
    let Ok(res) = HTTP.get(&api).send().await else {
        return (company, title);
    };
    if !res.status().is_success() || res.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
        return (company, title);
    }
    let Ok(bytes) = res.bytes().await else {
        return (company, title);
    };
    if bytes.len() > MAX_BYTES {
        return (company, title);
    }
    if let Ok(json) = serde_json::from_slice::<Value>(&bytes) {
        let (c, t) = names_from(&api, &json, &id);
        company = c.unwrap_or(company);
        title = t.unwrap_or(title);
    }
    (company, title)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn links_are_https_job_links_only() {
        assert!(clean_link(" https://job-boards.greenhouse.io/acme/jobs/1 ").is_ok());
        for bad in [
            "http://jobs.lever.co/acme/1",
            "javascript:alert(1)",
            "https://user:pw@evil.example/x",
            "https://localhost/x",
            "https://jobs.example/a b",
            "jobs.lever.co/acme/1",
        ] {
            assert!(clean_link(bad).is_err(), "{bad}");
        }
        assert!(clean_link(&format!("https://a.example/{}", "x".repeat(2000))).is_err());
    }

    #[test]
    fn the_posting_api_for_greenhouse_lever_and_ashby_links() {
        let api = |u: &str| posting_api(u).map(|(a, id)| format!("{a} #{id}"));
        assert_eq!(
            api("https://job-boards.greenhouse.io/flagshippioneeringinc/jobs/8968702002?gh_src=x")
                .as_deref(),
            Some(
                "https://boards-api.greenhouse.io/v1/boards/flagshippioneeringinc/jobs/8968702002 #8968702002"
            )
        );
        assert_eq!(
            api("https://boards.greenhouse.io/embed/job_app?for=acme&token=123").as_deref(),
            Some("https://boards-api.greenhouse.io/v1/boards/acme/jobs/123 #123")
        );
        assert_eq!(
            api("https://jobs.lever.co/zoox/0168ad29-2fd8/apply").as_deref(),
            Some("https://api.lever.co/v0/postings/zoox/0168ad29-2fd8 #0168ad29-2fd8")
        );
        assert_eq!(
            api("https://jobs.eu.lever.co/acme/abc").as_deref(),
            Some("https://api.eu.lever.co/v0/postings/acme/abc #abc")
        );
        assert_eq!(
            api("https://jobs.ashbyhq.com/Clera/450adff0-f3d1/application").as_deref(),
            Some("https://api.ashbyhq.com/posting-api/job-board/Clera #450adff0-f3d1")
        );
        for none in [
            "https://job-boards.greenhouse.io/acme/jobs/12a",
            "https://job-boards.greenhouse.io/../jobs/1",
            "https://jobs.lever.co/acme",
            "https://jobs.lever.co/ac%2Fme/1",
            "https://evil-lever.co/acme/1",
            "https://greenhouse.io.evil.example/acme/jobs/1",
            "https://www.tesla.com/careers/1",
        ] {
            assert_eq!(api(none), None, "{none}");
        }
    }

    #[test]
    fn names_come_from_the_posting_else_the_link() {
        let gh = json!({ "title": "AI Research Scientist", "company_name": "Flagship Pioneering, Inc." });
        assert_eq!(
            names_from(
                "https://boards-api.greenhouse.io/v1/boards/f/jobs/1",
                &gh,
                "1"
            ),
            (
                Some("Flagship Pioneering, Inc.".into()),
                Some("AI Research Scientist".into())
            )
        );
        let lever = json!({ "text": "AI Engineering Intern" });
        assert_eq!(
            names_from("https://api.lever.co/v0/postings/zoox/x", &lever, "x"),
            (None, Some("AI Engineering Intern".into()))
        );
        let ashby = json!({ "jobs": [{ "id": "a", "title": "Other" }, { "id": "b", "title": "Software Engineer" }] });
        assert_eq!(
            names_from(
                "https://api.ashbyhq.com/posting-api/job-board/Clera",
                &ashby,
                "b"
            ),
            (None, Some("Software Engineer".into()))
        );
        assert_eq!(
            names_from("https://api.ashbyhq.com/x", &ashby, "zz"),
            (None, None)
        );
        assert_eq!(
            guess_names("https://job-boards.greenhouse.io/acme-labs/jobs/1"),
            ("Acme Labs".into(), "Job application".into())
        );
        assert_eq!(
            guess_names("https://boards.greenhouse.io/embed/job_app?for=acme&token=1").0,
            "Acme"
        );
        assert_eq!(guess_names("https://careers.tesla.com/job/1").0, "Tesla");
        for (url, company) in [
            ("https://ats.rippling.com/widewail/jobs/24d5", "Widewail"),
            (
                "https://ats.rippling.com/en-US/widewail/jobs/24d5",
                "Widewail",
            ),
            (
                "https://apply.workable.com/acme-labs/j/18DF/apply",
                "Acme Labs",
            ),
            ("https://app.careerpuck.com/job-board/SKIMS/job/6", "SKIMS"),
            ("https://jobs.smartrecruiters.com/Visa/743", "Visa"),
        ] {
            assert_eq!(guess_names(url).0, company, "{url}");
        }
    }
}
