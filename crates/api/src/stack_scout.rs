//! The company's tech stack from its public GitHub, for Aggressive tailoring
//! (`crate::tailor`). Two scouts run at once within one time budget:
//!
//! - **Org scout:** the company's GitHub organization (`/orgs/{key}`, else
//!   the best matching organization from GitHub's search) and its most
//!   recently pushed public repositories: each one's language and topics.
//! - **Engineers scout:** the organization's public members (people who
//!   chose to show that they work there) and the languages and topics of
//!   their own most recently pushed public repositories.
//!
//! Only counts per technology leave this module: no login, name or
//! repository is kept, logged or sent to the AI. Results are cached per
//! company for a day (an hour when nothing was found). `GITHUB_TOKEN`, when
//! set, raises GitHub's limit from 60 to 5,000 requests an hour; it is sent
//! only to api.github.com, never across a redirect.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::task::JoinSet;

use crate::tailor::company_key;

const API: &str = "https://api.github.com";
/// Public repositories read from the organization.
const ORG_REPOS: usize = 40;
/// Public members sampled, and repositories read from each.
const MEMBERS: usize = 8;
const MEMBER_REPOS: usize = 10;
/// Technologies kept, heaviest first.
const KEEP: usize = 25;
const FOUND_FOR: Duration = Duration::from_secs(24 * 3600);
const MISSED_FOR: Duration = Duration::from_secs(3600);

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Stack {
    /// The organization's login (a public, company-level name).
    pub org: Option<String>,
    /// Public repositories read from the organization.
    pub repos: usize,
    /// Public members whose own repositories were read.
    pub engineers: usize,
    /// Technologies, heaviest first, with their weight.
    pub technologies: Vec<(String, u32)>,
}

impl Stack {
    pub fn is_empty(&self) -> bool {
        self.technologies.is_empty()
    }

    /// What the AI and the page get: the organization and the weighted
    /// technologies, never a person.
    pub fn to_json(&self) -> Value {
        json!({
            "org": self.org,
            "repos": self.repos,
            "engineers": self.engineers,
            "technologies": self.technologies.iter().map(|(name, weight)| json!({
                "name": name,
                "weight": weight,
            })).collect::<Vec<_>>(),
        })
    }
}

/// Per company key: until when the answer holds, and the answer (`None`:
/// nothing found).
type Cache = HashMap<String, (Instant, Option<Stack>)>;

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(|| Mutex::new(HashMap::new()));

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(8))
        // The token must never follow a redirect to another host.
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("jobboard-tailor")
        .build()
        .expect("a TLS client")
});

/// A GitHub login: letters, digits and single hyphens, at most 39 long, so
/// it can't change the request path.
pub fn valid_login(login: &str) -> bool {
    !login.is_empty()
        && login.len() <= 39
        && !login.starts_with('-')
        && !login.ends_with('-')
        && !login.contains("--")
        && login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn token() -> Option<String> {
    std::env::var("GITHUB_TOKEN")
        .ok()
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty())
}

async fn get(path: &str, deadline: Instant) -> Option<Value> {
    let left = deadline.checked_duration_since(Instant::now())?;
    if left < Duration::from_millis(300) {
        return None;
    }
    let mut req = HTTP
        .get(format!("{API}{path}"))
        .timeout(left)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(t) = token() {
        req = req.bearer_auth(t);
    }
    let res = req.send().await.ok()?;
    if !res.status().is_success() {
        tracing::warn!("stack scout: GitHub HTTP {}", res.status().as_u16());
        return None;
    }
    res.json().await.ok()
}

/// Whether an organization (its login and display name) is the company.
pub fn same_company(company: &str, login: &str, name: Option<&str>) -> bool {
    let key = company_key(company);
    if key.len() < 2 {
        return false;
    }
    let login_key = company_key(login);
    let name_key = name.map(company_key).unwrap_or_default();
    login_key == key
        || name_key == key
        // "stripe-inc", "acmehq", "acme-labs": the company's name first.
        || (key.len() >= 4
            && login_key.starts_with(&key)
            && matches!(&login_key[key.len()..], "hq" | "inc" | "labs" | "io" | "dev" | "tech" | "eng" | "oss" | "app" | "ai" | "co"))
}

/// The company's organization login, or `None`.
async fn find_org(company: &str, deadline: Instant) -> Option<String> {
    let key = company_key(company);
    if valid_login(&key)
        && let Some(org) = get(&format!("/orgs/{key}"), deadline).await
    {
        let login = org.get("login").and_then(Value::as_str).unwrap_or("");
        let name = org.get("name").and_then(Value::as_str);
        if valid_login(login) && same_company(company, login, name) {
            return Some(login.to_owned());
        }
    }
    let q: String = accounts::clean_line(company)
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == ' ')
        .take(60)
        .collect();
    if q.trim().is_empty() {
        return None;
    }
    let search = get(
        &format!(
            "/search/users?q={}+type:org&per_page=5",
            q.trim().replace(' ', "+")
        ),
        deadline,
    )
    .await?;
    search
        .get("items")?
        .as_array()?
        .iter()
        .filter_map(|i| i.get("login").and_then(Value::as_str))
        .find(|login| valid_login(login) && same_company(company, login, None))
        .map(str::to_owned)
}

/// GitHub topics (lowercase slugs) worth counting, with their usual name.
const TOPICS: &[(&str, &str)] = &[
    ("react", "React"),
    ("reactjs", "React"),
    ("nextjs", "Next.js"),
    ("vue", "Vue"),
    ("angular", "Angular"),
    ("svelte", "Svelte"),
    ("nodejs", "Node.js"),
    ("node", "Node.js"),
    ("typescript", "TypeScript"),
    ("graphql", "GraphQL"),
    ("grpc", "gRPC"),
    ("kubernetes", "Kubernetes"),
    ("k8s", "Kubernetes"),
    ("docker", "Docker"),
    ("terraform", "Terraform"),
    ("helm", "Helm"),
    ("aws", "AWS"),
    ("gcp", "GCP"),
    ("azure", "Azure"),
    ("kafka", "Kafka"),
    ("postgresql", "PostgreSQL"),
    ("postgres", "PostgreSQL"),
    ("mysql", "MySQL"),
    ("mongodb", "MongoDB"),
    ("redis", "Redis"),
    ("elasticsearch", "Elasticsearch"),
    ("spark", "Spark"),
    ("airflow", "Airflow"),
    ("dbt", "dbt"),
    ("pytorch", "PyTorch"),
    ("tensorflow", "TensorFlow"),
    ("machine-learning", "Machine Learning"),
    ("llm", "LLM"),
    ("django", "Django"),
    ("flask", "Flask"),
    ("fastapi", "FastAPI"),
    ("spring-boot", "Spring Boot"),
    ("spring", "Spring"),
    ("rails", "Rails"),
    ("ruby-on-rails", "Rails"),
    ("prisma", "Prisma"),
    ("tailwindcss", "Tailwind"),
    ("prometheus", "Prometheus"),
    ("grafana", "Grafana"),
    ("opentelemetry", "OpenTelemetry"),
    ("serverless", "Serverless"),
    ("microservices", "Microservices"),
    ("android", "Android"),
    ("ios", "iOS"),
    ("swiftui", "SwiftUI"),
    ("flutter", "Flutter"),
    ("react-native", "React Native"),
    ("webassembly", "WebAssembly"),
    ("wasm", "WebAssembly"),
    ("rust", "Rust"),
    ("golang", "Go"),
    ("go", "Go"),
    ("python", "Python"),
    ("java", "Java"),
    ("kotlin", "Kotlin"),
    ("scala", "Scala"),
    ("jest", "Jest"),
    ("pytest", "pytest"),
    ("cypress", "Cypress"),
    ("playwright", "Playwright"),
    ("github-actions", "GitHub Actions"),
    ("ci-cd", "CI/CD"),
];

/// GitHub's language names that aren't programming work worth listing.
fn useful_language(name: &str) -> bool {
    !matches!(
        name,
        "HTML"
            | "CSS"
            | "Makefile"
            | "Dockerfile"
            | "Jupyter Notebook"
            | "Batchfile"
            | "Roff"
            | "TeX"
            | "Nix"
            | "Starlark"
    )
}

/// Adds one repository's language and topics to `weights`.
pub fn count_repo(repo: &Value, language_weight: u32, weights: &mut HashMap<String, u32>) -> bool {
    if repo.get("fork").and_then(Value::as_bool) == Some(true)
        || repo.get("archived").and_then(Value::as_bool) == Some(true)
    {
        return false;
    }
    if let Some(lang) = repo.get("language").and_then(Value::as_str)
        && useful_language(lang)
        && lang.len() <= 40
    {
        *weights.entry(lang.to_owned()).or_default() += language_weight;
    }
    if let Some(topics) = repo.get("topics").and_then(Value::as_array) {
        for t in topics.iter().filter_map(Value::as_str) {
            if let Some((_, name)) = TOPICS.iter().find(|(slug, _)| *slug == t) {
                *weights.entry((*name).to_owned()).or_default() += 1;
            }
        }
    }
    true
}

/// The heaviest technologies first (ties by name, for a stable answer).
pub fn ranked(weights: HashMap<String, u32>) -> Vec<(String, u32)> {
    let mut list: Vec<(String, u32)> = weights.into_iter().filter(|(_, w)| *w > 0).collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    list.truncate(KEEP);
    list
}

/// The company's stack, or `None` when GitHub has nothing for it (or the
/// budget ran out). Never fails the tailoring.
pub async fn scout(company: &str, budget: Duration) -> Option<Stack> {
    let key = company_key(company);
    if key.len() < 2 {
        return None;
    }
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((until, found)) = cache.get(&key)
            && *until > Instant::now()
        {
            return found.clone();
        }
    }
    let deadline = Instant::now() + budget;
    let found = match find_org(company, deadline).await {
        Some(org) => Some(read_org(org, deadline).await),
        None => None,
    }
    .filter(|s| !s.is_empty());
    tracing::info!(
        "stack scout: {}",
        match &found {
            Some(s) => format!(
                "{} technologies from {} repos and {} engineers",
                s.technologies.len(),
                s.repos,
                s.engineers
            ),
            None => "nothing found".into(),
        }
    );
    let keep_for = if found.is_some() {
        FOUND_FOR
    } else {
        MISSED_FOR
    };
    CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (Instant::now() + keep_for, found.clone()));
    found
}

/// Both scouts at once: the organization's repositories and its public
/// members' own repositories.
async fn read_org(org: String, deadline: Instant) -> Stack {
    let repos_path = format!("/orgs/{org}/repos?sort=pushed&per_page={ORG_REPOS}&type=public");
    let members_path = format!("/orgs/{org}/public_members?per_page={MEMBERS}");
    let (repos, members) = tokio::join!(get(&repos_path, deadline), get(&members_path, deadline));

    let mut weights: HashMap<String, u32> = HashMap::new();
    let mut read = 0;
    for repo in repos
        .as_ref()
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if count_repo(repo, 2, &mut weights) {
            read += 1;
        }
    }

    let logins: Vec<String> = members
        .as_ref()
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| m.get("login").and_then(Value::as_str))
        .filter(|l| valid_login(l))
        .take(MEMBERS)
        .map(str::to_owned)
        .collect();
    let mut tasks = JoinSet::new();
    for login in logins {
        tasks.spawn(async move {
            get(
                &format!("/users/{login}/repos?sort=pushed&per_page={MEMBER_REPOS}&type=owner"),
                deadline,
            )
            .await
        });
    }
    let mut engineers = 0;
    while let Some(done) = tasks.join_next().await {
        let Ok(Some(list)) = done else { continue };
        let mut any = false;
        for repo in list.as_array().into_iter().flatten() {
            any |= count_repo(repo, 1, &mut weights);
        }
        if any {
            engineers += 1;
        }
    }
    Stack {
        org: Some(org),
        repos: read,
        engineers,
        technologies: ranked(weights),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logins_that_could_change_the_path_are_refused() {
        assert!(valid_login("stripe"));
        assert!(valid_login("acme-labs"));
        assert!(!valid_login("../x"));
        assert!(!valid_login("a/b"));
        assert!(!valid_login("-acme"));
        assert!(!valid_login("a--b"));
        assert!(!valid_login(&"a".repeat(40)));
    }

    #[test]
    fn the_org_must_be_the_company() {
        assert!(same_company("Stripe, Inc.", "stripe", None));
        assert!(same_company("Acme", "acmehq", None));
        assert!(same_company(
            "Acme Robotics",
            "acme-r",
            Some("Acme Robotics")
        ));
        assert!(!same_company("Acme", "acme-fan-club", None));
        assert!(!same_company("Go", "golang", None));
    }

    #[test]
    fn forks_and_archives_do_not_count_and_topics_map_to_names() {
        let mut w = HashMap::new();
        assert!(count_repo(
            &json!({ "language": "TypeScript", "topics": ["prisma", "nextjs", "unknown-topic"] }),
            2,
            &mut w
        ));
        assert!(!count_repo(
            &json!({ "language": "Java", "fork": true }),
            2,
            &mut w
        ));
        assert!(!count_repo(
            &json!({ "language": "Java", "archived": true }),
            2,
            &mut w
        ));
        count_repo(&json!({ "language": "HTML" }), 2, &mut w);
        let r = ranked(w);
        assert_eq!(r[0], ("TypeScript".to_owned(), 2));
        assert!(r.iter().any(|(n, _)| n == "Prisma"));
        assert!(r.iter().any(|(n, _)| n == "Next.js"));
        assert!(!r.iter().any(|(n, _)| n == "Java" || n == "HTML"));
    }

    #[test]
    fn the_json_names_no_person() {
        let s = Stack {
            org: Some("acme".into()),
            repos: 3,
            engineers: 2,
            technologies: vec![("Go".into(), 5)],
        };
        let v = s.to_json();
        assert_eq!(v["technologies"][0]["name"], "Go");
        assert!(v.get("logins").is_none() && v.get("members").is_none());
    }
}
