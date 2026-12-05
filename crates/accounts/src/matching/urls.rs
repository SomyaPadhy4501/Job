//! The apply links a page's address may be stored under, so the extension's
//! page (often the application form, not the posting) finds its job on the
//! board.

use url::Url;

/// Query parameters that only say where a click came from. Same list as
/// the collector's `TRACKING_PARAM` (src/services/normalize.js), which strips
/// them from every stored `apply_url`, so a page's address minus these is the
/// stored link.
fn is_tracking(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.starts_with("utm_")
        || matches!(
            k.as_str(),
            "gh_src"
                | "_gl"
                | "_ga"
                | "fbclid"
                | "gclid"
                | "mc_cid"
                | "mc_eid"
                | "trk"
                | "ref"
                | "referer"
                | "referrer"
                | "lever-source"
                | "lever-origin"
        )
}

/// Parameters that name the posting on a company's own site (an embedded
/// Greenhouse or Ashby board) or on a Greenhouse embed.
fn is_identity(key: &str) -> bool {
    matches!(
        key,
        "gh_jid"
            | "ashby_jid"
            | "jobId"
            | "job_id"
            | "jobid"
            | "jid"
            | "reqId"
            | "requisitionId"
            | "for"
            | "token"
    )
}

fn with_query(url: &Url, keep: impl Fn(&str) -> bool) -> Url {
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| keep(k))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let mut u = url.clone();
    if pairs.is_empty() {
        u.set_query(None);
    } else {
        u.query_pairs_mut().clear().extend_pairs(pairs);
    }
    u
}

const GREENHOUSE: [&str; 2] = ["boards.greenhouse.io", "job-boards.greenhouse.io"];
const GREENHOUSE_EU: [&str; 2] = ["boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"];

/// Candidates for `jobs.apply_url`, most likely first: the address as is,
/// without its fragment and tracking parameters (identity parameters such as
/// `gh_jid` stay: they name the posting), without its query, and the posting
/// behind an ATS's application page (Lever `/apply`, Ashby `/application`,
/// Workday `/apply/...`, a Greenhouse embed), on either Greenhouse host and
/// with or without `www.`. At most 16.
pub fn apply_url_candidates(page: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |s: String| {
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    };
    let page = page.trim();
    push(page.to_owned());
    let Ok(mut url) = Url::parse(page) else {
        return out;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return out;
    }
    url.set_fragment(None);
    push(url.to_string());
    // `Url` lowercases the host already.
    let host = url.host_str().unwrap_or("").to_owned();
    let path = url.path().trim_end_matches('/').to_owned();

    // Queries to try: tracking stripped, identity only, none.
    let mut queries: Vec<Url> = Vec::new();
    for u in [
        with_query(&url, |k| !is_tracking(k)),
        with_query(&url, is_identity),
        with_query(&url, |_| false),
    ] {
        if !queries.contains(&u) {
            queries.push(u);
        }
    }

    // (path, keep the query?) pairs: the page's own path, and the posting.
    let mut paths: Vec<(String, bool)> = vec![(path.clone(), true)];
    let workday = host.ends_with(".myworkdayjobs.com") || host.ends_with(".myworkdaysite.com");
    let posting = match host.as_str() {
        "jobs.lever.co" | "jobs.eu.lever.co" => path.strip_suffix("/apply").map(str::to_owned),
        "jobs.ashbyhq.com" => path.strip_suffix("/application").map(str::to_owned),
        _ if workday => path.find("/apply").map(|i| path[..i].to_owned()),
        // job-boards.greenhouse.io/embed/job_app?for=acme&token=42
        h if (GREENHOUSE.contains(&h) || GREENHOUSE_EU.contains(&h))
            && path == "/embed/job_app" =>
        {
            let get = |key: &str| {
                url.query_pairs()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.into_owned())
            };
            match (get("for"), get("token")) {
                (Some(board), Some(id)) if !board.is_empty() && !id.is_empty() => {
                    Some(format!("/{board}/jobs/{id}"))
                }
                _ => None,
            }
        }
        _ => None,
    };
    if let Some(p) = posting {
        paths.push((p, false));
    }
    let mut hosts: Vec<String> = vec![host.clone()];
    let pair = if GREENHOUSE.contains(&host.as_str()) {
        Some(GREENHOUSE)
    } else if GREENHOUSE_EU.contains(&host.as_str()) {
        Some(GREENHOUSE_EU)
    } else {
        None
    };
    if let Some(pair) = pair {
        hosts.extend(pair.iter().map(|h| (*h).to_owned()));
    } else if let Some(bare) = host.strip_prefix("www.") {
        hosts.push(bare.to_owned());
    } else if host.matches('.').count() == 1 {
        hosts.push(format!("www.{host}"));
    }
    hosts.dedup();

    for (p, keep_query) in &paths {
        for q in &queries {
            if !keep_query && q.query().is_some() {
                continue;
            }
            for h in &hosts {
                let mut u = q.clone();
                if u.set_host(Some(h)).is_err() {
                    continue;
                }
                u.set_path(p);
                push(u.to_string());
                // Stored with or without the trailing slash.
                if !p.is_empty() {
                    u.set_path(&format!("{p}/"));
                    push(u.to_string());
                }
            }
        }
    }
    out.truncate(16);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn application_pages_point_back_to_the_posting() {
        let c = apply_url_candidates("https://jobs.lever.co/acme/123-abc/apply?lever-source=x");
        assert!(c.contains(&"https://jobs.lever.co/acme/123-abc".to_owned()));
        let c = apply_url_candidates("https://jobs.ashbyhq.com/acme/9f1c/application");
        assert!(c.contains(&"https://jobs.ashbyhq.com/acme/9f1c".to_owned()));
        let c = apply_url_candidates(
            "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/SWE_R123/apply/applyManually",
        );
        assert!(c.contains(
            &"https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Boston/SWE_R123".to_owned()
        ));
        let c = apply_url_candidates("https://boards.greenhouse.io/acme/jobs/42#app");
        assert!(c.contains(&"https://job-boards.greenhouse.io/acme/jobs/42".to_owned()));
        assert_eq!(c[0], "https://boards.greenhouse.io/acme/jobs/42#app");
    }

    #[test]
    fn identity_parameters_stay_and_tracking_goes() {
        let c = apply_url_candidates("https://www.acme.com/careers?gh_jid=123&utm_source=linkedin");
        assert!(c.contains(&"https://www.acme.com/careers?gh_jid=123".to_owned()));
        assert!(c.contains(&"https://acme.com/careers?gh_jid=123".to_owned()));
        let c = apply_url_candidates(
            "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=42&gh_src=x",
        );
        assert!(c.contains(&"https://job-boards.greenhouse.io/acme/jobs/42".to_owned()));
        assert!(c.contains(&"https://boards.greenhouse.io/acme/jobs/42".to_owned()));
        let c = apply_url_candidates("https://job-boards.eu.greenhouse.io/acme/jobs/7");
        assert!(c.contains(&"https://boards.eu.greenhouse.io/acme/jobs/7".to_owned()));
        let c = apply_url_candidates("https://jobs.eu.lever.co/acme/1-a/apply");
        assert!(c.contains(&"https://jobs.eu.lever.co/acme/1-a".to_owned()));
        let c = apply_url_candidates(
            "https://wd1.myworkdaysite.com/en-US/recruiting/acme/ext/job/X/SWE_R1/apply",
        );
        assert!(c.contains(
            &"https://wd1.myworkdaysite.com/en-US/recruiting/acme/ext/job/X/SWE_R1".to_owned()
        ));
        let c = apply_url_candidates("https://ACME.com/jobs/9?ref=x&a=1&b=2&c=3");
        assert!(c.len() <= 16);
        assert!(c.contains(&"https://acme.com/jobs/9?a=1&b=2&c=3".to_owned()));
    }

    #[test]
    fn odd_input() {
        assert_eq!(apply_url_candidates("not a url"), ["not a url"]);
        assert!(apply_url_candidates("").is_empty());
        assert_eq!(apply_url_candidates("mailto:a@b.c"), ["mailto:a@b.c"]);
    }
}
