//! What a pasted job link says: company, title and description, so a job that
//! isn't on the board can be scored and tailored to like one that is
//! (`POST /api/me/queue/look`, the Queue page's "Add a job").
//!
//! Read once, when the user pastes the link, and nothing about them is sent:
//! the posting's public API on Greenhouse, Lever, Ashby, Workday and Workable,
//! else the page itself: the job data it publishes for search engines
//! (schema.org `JobPosting`), else its own text. A page drawn by scripts has
//! neither; the user then pastes the description.
//!
//! The address comes from the user, so this server only ever connects to
//! public https addresses on the usual port: every name is resolved here and
//! private, loopback and reserved addresses are dropped ([`PublicOnly`]), and
//! each redirect is checked again. The sites nothing here reads (R-B1, R-B2)
//! are never fetched.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use reqwest::Url;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde_json::Value;

use crate::links;

/// A description as kept and sent, in characters.
pub const MAX_DESCRIPTION: usize = 30_000;
/// Less than this isn't a job description.
const MIN_DESCRIPTION: usize = 200;
/// A page's own text needs more, to tell a posting from a shell.
const MIN_PAGE_TEXT: usize = 800;
const MAX_BYTES: usize = 5_000_000;

/// Never read, besides the auto-apply blocked list: their terms or robots.txt
/// say no (R-B2).
const NEVER_READ: &[&str] = &[
    "wellfound.com",
    "startup.jobs",
    "icims.com",
    "workatastartup.com",
    "joinhandshake.com",
    "dover.com",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Posting {
    pub company: String,
    pub title: String,
    /// Plain text; empty when it couldn't be read.
    pub description: String,
    /// `api`, `page` (its published job data), `text` (the page's own words)
    /// or `` (nothing read: the names are from the link).
    pub read: &'static str,
}

/// Whether this site is one nothing here reads.
pub fn never_read(url: &str) -> bool {
    crate::queue::blocked_link(url)
        || Url::parse(url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
            .is_some_and(|h| {
                NEVER_READ
                    .iter()
                    .any(|d| h == *d || h.ends_with(&format!(".{d}")))
            })
}

/// Whether an address is on the public internet.
fn public_ip(ip: IpAddr) -> bool {
    fn v4(ip: Ipv4Addr) -> bool {
        let [a, b, c, _] = ip.octets();
        !(ip.is_private()
            || ip.is_loopback()
            || ip.is_link_local()
            || ip.is_unspecified()
            || ip.is_broadcast()
            || ip.is_multicast()
            || ip.is_documentation()
            || a == 0
            || a >= 240
            || (a == 100 && (64..128).contains(&b))
            || (a == 192 && b == 0 && c == 0)
            || (a == 198 && (b == 18 || b == 19)))
    }
    fn v6(ip: Ipv6Addr) -> bool {
        if let Some(mapped) = ip.to_ipv4_mapped() {
            return v4(mapped);
        }
        // Only global unicast (2000::/3), without the ranges that wrap an
        // IPv4 address (6to4, Teredo) or are for examples.
        let s = ip.segments();
        (s[0] & 0xe000) == 0x2000
            && s[0] != 0x2002
            && !(s[0] == 0x2001 && (s[1] == 0 || s[1] == 0x0db8))
    }
    match ip {
        IpAddr::V4(ip) => v4(ip),
        IpAddr::V6(ip) => v6(ip),
    }
}

/// Resolves names to public addresses only. The connection uses the address
/// checked here, so a name can't change its answer in between.
struct PublicOnly;
impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|a| public_ip(a.ip()))
                .collect();
            if found.is_empty() {
                return Err("no public address".into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

/// Whether this server may open the address: https, the usual port, a name
/// (an address in numbers skips the resolver), no credentials, and not a site
/// nothing here reads.
fn may_open(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        // Numeric hosts in any spelling are written out as an address by then.
        && url.host_str().is_some_and(|h| {
            h.contains('.')
                && !h.starts_with('[')
                && h.parse::<IpAddr>().is_err()
                && ![".local", ".internal", ".localhost", ".home.arpa"]
                    .iter()
                    .any(|end| h.trim_end_matches('.').ends_with(end))
        })
        && !never_read(url.as_str())
}

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(9))
        .connect_timeout(Duration::from_secs(4))
        .dns_resolver(Arc::new(PublicOnly))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::custom(|next| {
            if next.previous().len() <= 4 && may_open(next.url()) {
                next.follow()
            } else {
                next.stop()
            }
        }))
        .user_agent("Mozilla/5.0 (compatible; JobBoardQueue/1.0)")
        .build()
        .expect("the posting reader's client")
});

/// The body of an address this server may open, at most [`MAX_BYTES`].
async fn fetch(url: &str, accept: &str) -> Option<String> {
    let url = Url::parse(url).ok().filter(may_open)?;
    let mut res = HTTP.get(url).header("Accept", accept).send().await.ok()?;
    if !res.status().is_success() || res.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if body.len() + chunk.len() > MAX_BYTES {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(String::from_utf8_lossy(&body).into_owned())
}

/// A Workday posting's own data: `https://acme.wd5.myworkdayjobs.com/en-US/
/// Careers/job/Boston/Engineer_R1/apply` is
/// `…/wday/cxs/acme/Careers/job/Boston/Engineer_R1`.
fn workday_api(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    let mut path: Vec<&str> = url.path_segments()?.filter(|p| !p.is_empty()).collect();
    let tenant = if host.ends_with(".myworkdayjobs.com") {
        host.split('.').next()?.to_owned()
    } else if host.ends_with(".myworkdaysite.com") && path.first() == Some(&"recruiting") {
        path.remove(0);
        if path.is_empty() {
            return None;
        }
        path.remove(0).to_owned()
    } else {
        return None;
    };
    let locale = |p: &str| {
        let mut parts = p.split('-');
        parts.next().is_some_and(|l| l.len() == 2)
            && parts.next().is_none_or(|r| r.len() == 2)
            && parts.next().is_none()
    };
    if path.first().is_some_and(|p| locale(p)) {
        path.remove(0);
    }
    let [site, kind, rest @ ..] = path.as_slice() else {
        return None;
    };
    if !matches!(*kind, "job" | "details") {
        return None;
    }
    let rest: Vec<&str> = rest.iter().copied().take_while(|p| *p != "apply").collect();
    (!rest.is_empty()).then(|| {
        format!(
            "https://{host}/wday/cxs/{tenant}/{site}/job/{}",
            rest.join("/")
        )
    })
}

/// A Workable posting's own data, for `https://apply.workable.com/acme/j/ABC123`.
fn workable_api(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let path: Vec<&str> = url.path_segments()?.filter(|p| !p.is_empty()).collect();
    let plain = |s: &str| {
        s.len() <= 100
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    match path.as_slice() {
        [account, "j", code, ..]
            if url.host_str() == Some("apply.workable.com") && plain(account) && plain(code) =>
        {
            Some(format!(
                "https://apply.workable.com/api/v2/accounts/{account}/jobs/{code}"
            ))
        }
        _ => None,
    }
}

fn line(v: &Value) -> Option<String> {
    v.as_str()
        .map(|s| accounts::clean_line(&unescape(s)))
        .filter(|s| !s.is_empty())
        .map(|s| accounts::truncate_chars(&s, 200).to_owned())
}

/// The description in a posting API's answer, as plain text.
fn description_from(api: &str, json: &Value, id: &str) -> String {
    let html = |v: &Value| v.as_str().map(html_text).unwrap_or_default();
    if api.contains("greenhouse.io") {
        // Its HTML comes escaped once more.
        return html_text(&unescape(json["content"].as_str().unwrap_or("")));
    }
    if api.contains("lever.co") {
        let mut parts = vec![html(&json["description"])];
        for list in json["lists"].as_array().into_iter().flatten() {
            parts.push(html_text(list["text"].as_str().unwrap_or("")));
            parts.push(html(&list["content"]));
        }
        parts.push(html(&json["additional"]));
        parts.retain(|p| !p.is_empty());
        return parts.join("\n\n");
    }
    if api.contains("workable.com") {
        let parts = ["description", "requirements", "benefits"].map(|k| html(&json[k]));
        return parts
            .into_iter()
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
    }
    if api.contains("/wday/cxs/") {
        return html(&json["jobPostingInfo"]["jobDescription"]);
    }
    json["jobs"]
        .as_array()
        .and_then(|jobs| jobs.iter().find(|j| j["id"].as_str() == Some(id)))
        .map(|j| html(&j["descriptionHtml"]))
        .unwrap_or_default()
}

/// The posting a page publishes for search engines: (title, company,
/// description).
fn job_data(html: &str) -> Option<(Option<String>, Option<String>, String)> {
    fn find(v: &Value, depth: u8) -> Option<&Value> {
        if depth > 6 {
            return None;
        }
        match v {
            Value::Array(list) => list.iter().find_map(|v| find(v, depth + 1)),
            Value::Object(o) => {
                let is = |t: &Value| t.as_str() == Some("JobPosting");
                let t = &v["@type"];
                if is(t) || t.as_array().is_some_and(|a| a.iter().any(is)) {
                    return Some(v);
                }
                o.get("@graph").and_then(|g| find(g, depth + 1))
            }
            _ => None,
        }
    }
    let lower = html.to_ascii_lowercase();
    let mut at = 0;
    while let Some(i) = lower[at..].find("<script") {
        let open = at + i;
        let start = open + lower[open..].find('>')? + 1;
        let end = start + lower[start..].find("</script")?;
        at = end;
        if !lower[open..start].contains("application/ld+json") {
            continue;
        }
        let Ok(json) = serde_json::from_str::<Value>(html[start..end].trim()) else {
            continue;
        };
        if let Some(job) = find(&json, 0) {
            let raw = job["description"].as_str().unwrap_or("");
            let org = &job["hiringOrganization"];
            let description = if raw.contains("&lt;") {
                html_text(&unescape(raw))
            } else {
                html_text(raw)
            };
            return Some((
                line(&job["title"]),
                line(org).or_else(|| line(&org["name"])),
                description,
            ));
        }
    }
    None
}

/// The common named characters, and any by number.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.char_indices().take(12).find(|(_, c)| *c == ';');
        let ch = end.and_then(|(e, _)| {
            let name = &rest[1..e];
            let code = |n: &str| {
                n.strip_prefix(['x', 'X'])
                    .map_or_else(|| n.parse().ok(), |h| u32::from_str_radix(h, 16).ok())
            };
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                "ndash" => '–',
                "mdash" => '—',
                "lsquo" => '‘',
                "rsquo" => '’',
                "ldquo" => '“',
                "rdquo" => '”',
                "bull" | "middot" => '•',
                "hellip" => '…',
                _ => char::from_u32(code(name.strip_prefix('#')?)?)?,
            };
            Some((c, e))
        });
        match ch {
            Some((c, e)) => {
                out.push(if c == '\u{a0}' { ' ' } else { c });
                rest = &rest[e + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// HTML as the text it shows: blocks on their own lines, list items marked,
/// scripts, menus and forms left out.
fn html_text(html: &str) -> String {
    const SKIP: &[&str] = &[
        "script", "style", "noscript", "template", "svg", "nav", "header", "footer", "form",
        "select", "button", "iframe", "head",
    ];
    const BLOCK: &[&str] = &[
        "p",
        "div",
        "br",
        "ul",
        "ol",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "tr",
        "section",
        "article",
        "table",
        "main",
        "dt",
        "dd",
        "hr",
        "blockquote",
    ];
    // Same bytes, same places: only ASCII letters change.
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut at = 0;
    while let Some(i) = lower[at..].find('<') {
        let open = at + i;
        out.push_str(&html[at..open]);
        let after = &lower[open + 1..];
        if after.starts_with("!--") {
            at = after.find("-->").map_or(html.len(), |e| open + 1 + e + 3);
            continue;
        }
        let closing = after.starts_with('/');
        let name: String = after
            .trim_start_matches('/')
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        if name.is_empty() && !after.starts_with('!') {
            out.push('<');
            at = open + 1;
            continue;
        }
        at = after.find('>').map_or(html.len(), |e| open + 1 + e + 1);
        if !closing && SKIP.contains(&name.as_str()) {
            let end = format!("</{name}");
            at = match lower[at..].find(&end) {
                Some(e) => {
                    let e = at + e;
                    lower[e..].find('>').map_or(html.len(), |g| e + g + 1)
                }
                None => at,
            };
            continue;
        }
        if name == "li" {
            // One line each, however the list is written.
            if !closing {
                out.push_str("\n- ");
            }
        } else if BLOCK.contains(&name.as_str()) {
            out.push('\n');
        } else {
            out.push(' ');
        }
    }
    out.push_str(&html[at.min(html.len())..]);
    let text = unescape(&out);
    let mut lines: Vec<String> = Vec::new();
    for l in text.lines() {
        let l = l.split_whitespace().collect::<Vec<_>>().join(" ");
        // Inline tags leave a space before a comma or a full stop.
        let l = l
            .replace(" ,", ",")
            .replace(" .", ".")
            .replace(" :", ":")
            .replace(" )", ")");
        match (l.is_empty() || l == "-", lines.last()) {
            (true, Some(last)) if !last.is_empty() => lines.push(String::new()),
            (true, _) => {}
            (false, _) => lines.push(l),
        }
    }
    lines.join("\n").trim().to_owned()
}

/// The part of a page that is its content.
fn main_part(html: &str) -> &str {
    let lower = html.to_ascii_lowercase();
    for tag in ["main", "article", "body"] {
        if let Some(open) = lower.find(&format!("<{tag}")) {
            let end = lower
                .rfind(&format!("</{tag}"))
                .filter(|e| *e > open)
                .unwrap_or(html.len());
            return &html[open..end];
        }
    }
    html
}

fn page_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    ["h1", "title"].iter().find_map(|tag| {
        let open = lower.find(&format!("<{tag}"))?;
        let start = open + lower[open..].find('>')? + 1;
        let end = start + lower[start..].find(&format!("</{tag}"))?;
        let text = accounts::clean_line(&html_text(&html[start..end]));
        (!text.is_empty()).then(|| accounts::truncate_chars(&text, 200).to_owned())
    })
}

/// A page's posting: its published job data, else its own words.
fn from_page(html: &str, names: (String, String)) -> Option<Posting> {
    let (company, title) = names;
    if let Some((t, c, description)) = job_data(html)
        && description.chars().count() >= MIN_DESCRIPTION
    {
        return Some(Posting {
            company: c.unwrap_or(company),
            title: t.unwrap_or(title),
            description,
            read: "page",
        });
    }
    let description = html_text(main_part(html));
    (description.chars().count() >= MIN_PAGE_TEXT).then(|| Posting {
        company,
        title: page_title(html).unwrap_or(title),
        description,
        read: "text",
    })
}

/// The posting at a link the user pasted (`links::clean_link` passed it).
/// `look_up` false: nothing is fetched. What can't be read is left empty.
pub async fn read(url: &str, look_up: bool) -> Posting {
    let names = links::guess_names(url);
    let nothing = Posting {
        company: names.0.clone(),
        title: names.1.clone(),
        description: String::new(),
        read: "",
    };
    if !look_up || never_read(url) {
        return nothing;
    }
    let api = links::posting_api(url).or_else(|| {
        workday_api(url)
            .or_else(|| workable_api(url))
            .map(|api| (api, String::new()))
    });
    let mut found = nothing;
    if let Some((api, id)) = api
        && let Some(json) = fetch(&api, "application/json")
            .await
            .and_then(|b| serde_json::from_str::<Value>(&b).ok())
    {
        let (company, title) = if api.contains("/wday/cxs/") {
            (None, line(&json["jobPostingInfo"]["title"]))
        } else if api.contains("workable.com") {
            (None, line(&json["title"]))
        } else {
            links::names_from(&api, &json, &id)
        };
        found.company = company.unwrap_or(found.company);
        found.title = title.unwrap_or(found.title);
        let description = description_from(&api, &json, &id);
        if description.chars().count() >= MIN_DESCRIPTION {
            found.description = description;
            found.read = "api";
        }
    }
    if found.read.is_empty()
        && let Some(html) = fetch(url, "text/html").await
        && let Some(p) = from_page(&html, (found.company.clone(), found.title.clone()))
    {
        found = p;
    }
    found.description = accounts::truncate_chars(&found.description, MAX_DESCRIPTION).to_owned();
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_public_https_addresses_are_opened() {
        let may = |u: &str| may_open(&Url::parse(u).unwrap());
        assert!(may("https://careers.acme.example/jobs/1"));
        for no in [
            "http://careers.acme.example/jobs/1",
            "https://careers.acme.example:8443/jobs/1",
            "https://user@careers.acme.example/",
            "https://127.0.0.1/",
            "https://2130706433/",
            "https://0x7f.1/",
            "https://[::1]/",
            "https://169.254.169.254/latest/meta-data/",
            "https://localhost/",
            "https://db.internal/",
            "https://www.linkedin.com/jobs/view/1",
            "https://careers-acme.icims.com/jobs/1",
            "https://wellfound.com/jobs/1",
        ] {
            assert!(!may(no), "{no}");
        }
        for ip in [
            "10.0.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.168.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "198.18.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "::1",
            "::",
            "fc00::1",
            "fe80::1",
            "::ffff:10.0.0.1",
            "64:ff9b::a00:1",
            "2002:a00:1::",
            "2001:db8::1",
        ] {
            assert!(!public_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "104.16.1.1", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert!(public_ip(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn a_workday_link_has_its_own_data_address() {
        assert_eq!(
            workday_api("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Boston-MA/Engineer_R1/apply/applyManually?x=1").as_deref(),
            Some("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/job/Boston-MA/Engineer_R1")
        );
        assert_eq!(
            workday_api("https://wd5.myworkdaysite.com/recruiting/acme/Careers/job/X/E_R1")
                .as_deref(),
            Some("https://wd5.myworkdaysite.com/wday/cxs/acme/Careers/job/X/E_R1")
        );
        for none in [
            "https://acme.wd5.myworkdayjobs.com/Careers",
            "https://acme.wd5.myworkdayjobs.com/Careers/job",
            "https://careers.acme.example/Careers/job/1",
        ] {
            assert_eq!(workday_api(none), None, "{none}");
        }
        assert_eq!(
            workable_api("https://apply.workable.com/acme-labs/j/18DFD3E095/apply?x=1").as_deref(),
            Some("https://apply.workable.com/api/v2/accounts/acme-labs/jobs/18DFD3E095")
        );
        assert_eq!(workable_api("https://apply.workable.com/acme-labs/"), None);
        assert_eq!(
            workable_api("https://apply.example/acme/j/18DFD3E095"),
            None
        );
    }

    #[test]
    fn descriptions_come_out_of_each_api_as_text() {
        let gh = json!({ "content": "&lt;h2&gt;About&lt;/h2&gt;&lt;p&gt;We build &amp;amp; ship, &lt;strong&gt;daily&lt;/strong&gt;.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Go&lt;/li&gt;&lt;li&gt;Rust&lt;/li&gt;&lt;/ul&gt;" });
        assert_eq!(
            description_from("https://boards-api.greenhouse.io/x", &gh, "1"),
            "About\n\nWe build & ship, daily.\n\n- Go\n- Rust"
        );
        let lever = json!({ "description": "<div>Hello</div>", "lists": [{ "text": "You", "content": "<li>Go</li>" }], "additional": "" });
        assert_eq!(
            description_from("https://api.lever.co/x", &lever, "1"),
            "Hello\n\nYou\n\n- Go"
        );
        let ashby = json!({ "jobs": [{ "id": "a", "descriptionHtml": "<p>No</p>" }, { "id": "b", "descriptionHtml": "<p>Yes</p>" }] });
        assert_eq!(
            description_from("https://api.ashbyhq.com/x", &ashby, "b"),
            "Yes"
        );
        let workable = json!({ "description": "<p>We build</p>", "requirements": "<ul><li>Go</li></ul>", "benefits": "" });
        assert_eq!(
            description_from("https://apply.workable.com/api/v2/x", &workable, ""),
            "We build\n\n- Go"
        );
        let wd = json!({ "jobPostingInfo": { "jobDescription": "<p>Work</p>" } });
        assert_eq!(
            description_from(
                "https://a.wd5.myworkdayjobs.com/wday/cxs/a/b/job/c",
                &wd,
                ""
            ),
            "Work"
        );
    }

    #[test]
    fn a_page_gives_its_job_data_else_its_own_words() {
        let names = || ("Acme".to_owned(), "Job application".to_owned());
        let long = "You will build payment services in Go. ".repeat(30);
        let data = json!({ "@graph": [{ "@type": "Organization" }, { "@type": ["JobPosting"], "title": "Backend Engineer &amp; more",
            "hiringOrganization": { "name": "Acme Labs" }, "description": format!("<p>{long}</p>") }] });
        let page = format!(
            "<html><head><title>x</title><SCRIPT type=\"application/ld+json\">not json</SCRIPT><script type='application/ld+json'>{data}</script></head><body>menu</body></html>"
        );
        let p = from_page(&page, names()).unwrap();
        assert_eq!(
            (p.company.as_str(), p.title.as_str(), p.read),
            ("Acme Labs", "Backend Engineer & more", "page")
        );
        assert!(p.description.starts_with("You will build"));
        // No data: the content's own text, without menus and scripts.
        let page = format!(
            "<body><nav>Home Jobs</nav><main><h1>Platform Engineer</h1><script>var x = '<p>';</script><p>{long}</p><form>Apply</form></main><footer>©</footer></body>"
        );
        let p = from_page(&page, names()).unwrap();
        assert_eq!(
            (p.company.as_str(), p.title.as_str(), p.read),
            ("Acme", "Platform Engineer", "text")
        );
        assert!(!p.description.contains("Home Jobs") && !p.description.contains("var x"));
        assert!(!p.description.contains("Apply"));
        // A page drawn by scripts says nothing.
        assert_eq!(
            from_page(
                "<body><div id=root></div><noscript>Enable it</noscript></body>",
                names()
            ),
            None
        );
    }

    #[test]
    fn odd_html_never_panics() {
        for s in [
            "<",
            "<<a",
            "&",
            "&#xZZ;",
            "&#99999999999;",
            "a < b",
            "<script>",
            "<!--",
            "</",
            "é<p>ü&eacute;</p>",
            "<script type=application/ld+json>",
            "İ<main>ı</main>",
        ] {
            html_text(s);
            unescape(s);
            from_page(s, (String::new(), String::new()));
        }
        assert_eq!(html_text("5 < 6 &#8217;ok&#x27;"), "5 < 6 ’ok'");
    }

    /// By hand, against real postings:
    /// `POSTING_URLS="https://… https://…" cargo test -p api --lib posting::tests::live -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "reads real sites"]
    async fn live() {
        for url in std::env::var("POSTING_URLS")
            .unwrap_or_default()
            .split_whitespace()
        {
            let p = read(url, true).await;
            println!(
                "{url}\n  {} | {} | read: {:?} | {} characters: {}",
                p.company,
                p.title,
                p.read,
                p.description.chars().count(),
                accounts::truncate_chars(&p.description.replace('\n', " / "), 160)
            );
        }
    }
}
