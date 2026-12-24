//! End-to-end tests of the `/api` Router against a real Postgres with the
//! migrations applied (`docker compose run --rm cargo test --workspace`, or
//! CI's postgres service), a folder for files and a fake Google key.
//!
//! Skipped when `DATABASE_URL` is unset. Each test signs in fresh users with
//! random Google ids, so tests don't see each other's data.

use std::sync::atomic::{AtomicU64, Ordering};

use accounts::crypto::Keyring;
use accounts::storage::{FsStore, Storage};
use accounts::testing::{
    TEST_CLIENT_ID, TEST_DATA_KEY, TEST_KID, docx_resume, pdf_resume, sign_google_token,
    test_verifier,
};
use api::{AppState, Config, router};
use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;
use uuid::Uuid;

static SEQ: AtomicU64 = AtomicU64::new(0);

fn rand_octet() -> u8 {
    Uuid::new_v4().as_bytes()[0]
}

fn unique(prefix: &str) -> String {
    format!(
        "{prefix}-{}-{}",
        Uuid::new_v4().simple(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

struct TestApp {
    router: Router,
    pool: sqlx::PgPool,
}

fn app_with(tweak: impl FnOnce(&mut Config)) -> Option<TestApp> {
    app_built(tweak, |s| s)
}

fn app_built(
    tweak: impl FnOnce(&mut Config),
    wrap: impl FnOnce(AppState) -> AppState,
) -> Option<TestApp> {
    app_full(tweak, wrap, None)
}

/// `app_with`, with `storage` instead of one temporary folder.
fn app_stored(tweak: impl FnOnce(&mut Config), storage: Storage) -> Option<TestApp> {
    app_full(tweak, |s| s, Some(storage))
}

fn app_full(
    tweak: impl FnOnce(&mut Config),
    wrap: impl FnOnce(AppState) -> AppState,
    storage: Option<Storage>,
) -> Option<TestApp> {
    let Ok(url) = std::env::var("DATABASE_URL") else {
        eprintln!("DATABASE_URL is unset; skipping API tests");
        return None;
    };
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect_lazy(&url)
        .expect("database url");
    let keys = Keyring::parse(&format!("1:{TEST_DATA_KEY}"), None);
    let dir = std::env::temp_dir().join(unique("jobboard-blobs"));
    let mut config = Config {
        signups_open: true,
        ..Config::default()
    };
    config.uploads_per_day = 100;
    // Every test signs up new users and the database outlives a run (the
    // local compose volume), so the default cap of 500 would fill up.
    config.max_users = None;
    // Pasted links are named from the link alone: no calls to job boards.
    config.look_up_links = false;
    tweak(&mut config);
    let state = AppState::new(
        Some(pool.clone()),
        keys,
        storage.unwrap_or_else(|| Storage::Fs(FsStore::new(dir))),
        test_verifier(),
        config,
    );
    Some(TestApp {
        router: router(wrap(state)),
        pool,
    })
}

fn app() -> Option<TestApp> {
    app_with(|_| {})
}

struct Res {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Res {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    fn cookies(&self) -> Vec<String> {
        self.headers
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|v| v.to_str().unwrap().to_owned())
            .collect()
    }
}

/// A browser: keeps cookies, sends the CSRF header on writes.
struct Browser<'a> {
    app: &'a TestApp,
    jar: Vec<(String, String)>,
    bearer: Option<String>,
    csrf: bool,
    /// Each browser has its own address, so the per-IP sign-in limit (whose
    /// counters outlive a test run) only sees one test's sign-ins.
    ip: String,
}

impl<'a> Browser<'a> {
    fn new(app: &'a TestApp) -> Self {
        Browser {
            app,
            jar: Vec::new(),
            bearer: None,
            csrf: true,
            ip: format!("10.{}.{}.{}", rand_octet(), rand_octet(), rand_octet()),
        }
    }

    fn keep(&mut self, res: &Res) {
        for c in res.cookies() {
            let pair = c.split(';').next().unwrap();
            let (k, v) = pair.split_once('=').unwrap();
            self.jar.retain(|(n, _)| n != k);
            if !v.is_empty() && !c.contains("Max-Age=0") {
                self.jar.push((k.to_owned(), v.to_owned()));
            }
        }
    }

    fn cookie(&self, name: &str) -> Option<&str> {
        self.jar
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    async fn send(
        &mut self,
        method: Method,
        path: &str,
        content_type: Option<&str>,
        body: Vec<u8>,
    ) -> Res {
        self.send_with(method, path, content_type, body, &[]).await
    }

    async fn send_with(
        &mut self,
        method: Method,
        path: &str,
        content_type: Option<&str>,
        body: Vec<u8>,
        extra: &[(&str, &str)],
    ) -> Res {
        let mut req = Request::builder()
            .method(method.clone())
            .uri(path)
            .header(header::HOST, "localhost")
            .header("x-forwarded-for", self.ip.as_str());
        for (k, v) in extra {
            req = req.header(*k, *v);
        }
        if self.csrf && method != Method::GET {
            req = req
                .header("x-requested-with", "fetch")
                .header(header::ORIGIN, "http://localhost");
        }
        if !self.jar.is_empty() {
            let cookie = self
                .jar
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("; ");
            req = req.header(header::COOKIE, cookie);
        }
        if let Some(t) = &self.bearer {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        if let Some(ct) = content_type {
            req = req.header(header::CONTENT_TYPE, ct);
        }
        let res = self
            .app
            .router
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let body = to_bytes(res.into_body(), 16 << 20).await.unwrap().to_vec();
        let res = Res {
            status,
            headers,
            body,
        };
        self.keep(&res);
        assert_eq!(
            res.headers
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-store"),
            "{path} must never be cached"
        );
        res
    }

    async fn get(&mut self, path: &str) -> Res {
        self.send(Method::GET, path, None, Vec::new()).await
    }

    async fn json(&mut self, method: Method, path: &str, body: Value) -> Res {
        self.send(
            method,
            path,
            Some("application/json"),
            serde_json::to_vec(&body).unwrap(),
        )
        .await
    }

    async fn upload(&mut self, file_name: &str, bytes: &[u8], title: &str, tags: &str) -> Res {
        let boundary = "XboundaryX";
        let mut body = Vec::new();
        let mut text = |name: &str, value: &str| {
            body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").bytes());
        };
        text("title", title);
        text("tags", tags);
        body.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend(format!("\r\n--{boundary}--\r\n").bytes());
        self.send(
            Method::POST,
            "/api/me/resumes",
            Some(&format!("multipart/form-data; boundary={boundary}")),
            body,
        )
        .await
    }

    /// Signs in as a new Google account. Returns the `sub`.
    async fn sign_in(&mut self) -> String {
        let sub = unique("sub");
        let res = self.sign_in_as(&sub).await;
        assert_eq!(
            res.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&res.body)
        );
        sub
    }

    async fn sign_in_as(&mut self, sub: &str) -> Res {
        let config = self.get("/api/auth/config").await;
        assert_eq!(config.status, StatusCode::OK);
        let nonce = config.json()["nonce"].as_str().unwrap().to_owned();
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let token = sign_google_token(
            &json!({
                "iss": "https://accounts.google.com", "aud": TEST_CLIENT_ID, "sub": sub,
                "email": format!("{sub}@example.com"), "email_verified": true, "name": "Jane Doe",
                "iat": now, "exp": now + 600, "nonce": nonce,
            }),
            TEST_KID,
        );
        self.json(
            Method::POST,
            "/api/auth/google",
            json!({ "credential": token }),
        )
        .await
    }
}

const RESUME: &[&str] = &[
    "Jane Doe",
    "Boston, MA | (617) 555-0100 | jane.doe@example.com | linkedin.com/in/janedoe | github.com/janedoe",
    "EDUCATION",
    "Northeastern University Boston, MA",
    "Master of Science in Computer Science Sep 2024 – May 2026",
    "EXPERIENCE",
    "Software Engineer Intern Jun 2025 – Aug 2025",
    "Acme Corp Boston, MA",
    "- Built a caching layer that cut latency by 40%",
    "SKILLS",
    "Rust, Python, Go, PostgreSQL, Kubernetes",
];

#[tokio::test]
async fn sign_in_sets_cookies_and_me_answers() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    assert!(b.get("/api/auth/me").await.json()["user"].is_null());
    b.sign_in().await;
    assert!(b.cookie("jb_sid").is_some(), "session cookie");
    assert_eq!(
        b.cookie("jb_li"),
        Some("1"),
        "signed-in hint for the web app"
    );
    let me = b.get("/api/auth/me").await.json();
    assert_eq!(me["user"]["name"], "Jane Doe");
    assert!(
        me["user"].get("googleSub").is_none(),
        "the Google id stays server-side"
    );
    assert_eq!(me["recentSignIn"], true);

    let out = b.json(Method::POST, "/api/auth/logout", json!({})).await;
    assert_eq!(out.status, StatusCode::OK);
    assert!(b.cookie("jb_sid").is_none());
    assert!(b.get("/api/auth/me").await.json()["user"].is_null());
}

#[tokio::test]
async fn sign_in_rejects_a_token_from_another_page() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.get("/api/auth/config").await;
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let token = sign_google_token(
        &json!({"iss": "accounts.google.com", "aud": TEST_CLIENT_ID, "sub": unique("s"), "email": "x@example.com",
                "email_verified": true, "exp": now + 600, "nonce": "someone-elses-nonce"}),
        TEST_KID,
    );
    let res = b
        .json(
            Method::POST,
            "/api/auth/google",
            json!({ "credential": token }),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert!(b.cookie("jb_sid").is_none());
}

#[tokio::test]
async fn closed_signups_admit_only_the_allowlist() {
    let owner = unique("owner");
    let allow = owner.clone();
    let Some(app) = app_with(|c| {
        c.signups_open = false;
        c.signup_allowlist = vec![allow];
    }) else {
        return;
    };
    let mut stranger = Browser::new(&app);
    let res = stranger.sign_in_as(&unique("stranger")).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    let mut me = Browser::new(&app);
    assert_eq!(me.sign_in_as(&owner).await.status, StatusCode::OK);
}

#[tokio::test]
async fn writes_need_the_csrf_header_and_a_same_site_origin() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    b.csrf = false;
    let res = b
        .json(
            Method::PUT,
            "/api/me/answers",
            json!({"question": "q", "answer": "a"}),
        )
        .await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    b.csrf = true;
    let res = b
        .json(
            Method::PUT,
            "/api/me/answers",
            json!({"question": "Why us?", "answer": "Because."}),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    // JSON routes refuse other content types.
    let res = b
        .send(
            Method::PUT,
            "/api/me/answers",
            Some("text/plain"),
            b"{}".to_vec(),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
}

#[tokio::test]
async fn upload_parses_fills_the_profile_and_downloads_safely() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let file = docx_resume(RESUME);

    let res = b
        .upload("Jane Doe – SWE.docx", &file, "", "SWE, Backend, swe")
        .await;
    assert_eq!(
        res.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let body = res.json();
    let resume = &body["resume"];
    assert_eq!(resume["parseStatus"], "parsed");
    assert_eq!(resume["isDefault"], true, "the first resume is the default");
    assert_eq!(resume["tags"], json!(["SWE", "Backend"]));
    assert_eq!(resume["title"], "Jane Doe – SWE");
    assert!(resume.get("objectKey").is_none());
    assert!(
        !body["imported"].as_array().unwrap().is_empty(),
        "an empty profile is filled"
    );
    let id = resume["id"].as_str().unwrap().to_owned();

    let profile = b.get("/api/me/profile").await.json();
    assert_eq!(profile["profile"]["identity"]["firstName"], "Jane");
    assert_eq!(
        profile["profile"]["contact"]["email"],
        "jane.doe@example.com"
    );
    assert_eq!(
        profile["sources"]["identity.firstName"],
        format!("resume:{id}")
    );
    assert_eq!(profile["version"], 1);

    // Same file again: refused. Not a resume: refused.
    assert_eq!(
        b.upload("again.docx", &file, "", "").await.status,
        StatusCode::CONFLICT
    );
    assert_eq!(
        b.upload("page.pdf", b"<html>hi</html>", "", "")
            .await
            .status,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );

    let dl = b.get(&format!("/api/me/resumes/{id}/file")).await;
    assert_eq!(dl.status, StatusCode::OK);
    assert_eq!(dl.body, file);
    let cd = dl
        .headers
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap();
    assert!(cd.starts_with("attachment;"), "{cd}");
    assert_eq!(
        dl.headers.get(header::CONTENT_SECURITY_POLICY).unwrap(),
        "sandbox"
    );

    let shown = b.get(&format!("/api/me/resumes/{id}")).await.json();
    assert_eq!(shown["parsed"]["firstName"], "Jane");

    let list = b.get("/api/me/resumes").await.json();
    assert_eq!(list["resumes"].as_array().unwrap().len(), 1);
    assert_eq!(list["limits"]["uploadsToday"], 1);
}

#[tokio::test]
async fn retitle_retag_default_and_delete() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let one = b
        .upload("a.docx", &docx_resume(&["Jane Doe", "one"]), "General", "")
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let two = b
        .upload(
            "b.docx",
            &docx_resume(&["Jane Doe", "two"]),
            "ML",
            "AI Engineer",
        )
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let res = b.json(Method::PATCH, &format!("/api/me/resumes/{two}"), json!({"title": "  ML  resume ", "tags": ["ML", "ai engineer", "AI Engineer"], "isDefault": true})).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert_eq!(res.json()["resume"]["title"], "ML resume");
    assert_eq!(res.json()["resume"]["tags"], json!(["ML", "ai engineer"]));
    let list = b.get("/api/me/resumes").await.json();
    let defaults: Vec<_> = list["resumes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["isDefault"] == true)
        .collect();
    assert_eq!(defaults.len(), 1);
    assert_eq!(defaults[0]["id"], two.as_str());

    // Deleting the default hands it to the other resume.
    assert_eq!(
        b.send(
            Method::DELETE,
            &format!("/api/me/resumes/{two}"),
            None,
            vec![]
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    let list = b.get("/api/me/resumes").await.json();
    assert_eq!(list["resumes"][0]["id"], one.as_str());
    assert_eq!(list["resumes"][0]["isDefault"], true);
    assert_eq!(
        b.get(&format!("/api/me/resumes/{two}/file")).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn another_users_ids_are_not_found() {
    let Some(app) = app() else { return };
    let mut alice = Browser::new(&app);
    alice.sign_in().await;
    let id = alice
        .upload("a.docx", &docx_resume(RESUME), "", "")
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let answer = alice
        .json(
            Method::PUT,
            "/api/me/answers",
            json!({"question": "Why us?", "answer": "secret"}),
        )
        .await
        .json()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let mut bob = Browser::new(&app);
    bob.sign_in().await;
    for path in [
        format!("/api/me/resumes/{id}"),
        format!("/api/me/resumes/{id}/file"),
    ] {
        assert_eq!(bob.get(&path).await.status, StatusCode::NOT_FOUND, "{path}");
    }
    assert_eq!(
        bob.json(
            Method::PATCH,
            &format!("/api/me/resumes/{id}"),
            json!({"title": "mine"})
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.send(
            Method::DELETE,
            &format!("/api/me/resumes/{id}"),
            None,
            vec![]
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.send(
            Method::DELETE,
            &format!("/api/me/answers/{answer}"),
            None,
            vec![]
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.json(
            Method::POST,
            &format!("/api/me/profile/import/{id}"),
            json!({})
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    assert!(
        bob.get("/api/me/answers").await.json()["answers"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        bob.get("/api/me/resumes/not-a-uuid").await.status,
        StatusCode::NOT_FOUND
    );
    // Alice still has hers.
    assert_eq!(
        alice
            .get(&format!("/api/me/resumes/{id}/file"))
            .await
            .status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn profile_edits_are_versioned_and_win_over_resumes() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let mut profile = b.get("/api/me/profile").await.json();
    assert_eq!(profile["version"], 0);
    profile["profile"]["identity"]["firstName"] = json!("Janie");
    profile["profile"]["workAuth"]["requiresSponsorshipFuture"] = json!(true);
    profile["profile"]["unknownKey"] = json!("dropped");
    let saved = b
        .json(
            Method::PUT,
            "/api/me/profile",
            json!({"profile": profile["profile"], "version": 0}),
        )
        .await;
    assert_eq!(
        saved.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    assert_eq!(saved.json()["version"], 1);
    assert_eq!(saved.json()["sources"]["identity.firstName"], "user");

    // A stale version is refused.
    let stale = b
        .json(
            Method::PUT,
            "/api/me/profile",
            json!({"profile": profile["profile"], "version": 0}),
        )
        .await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    // Bad values are refused with a message.
    let mut bad = saved.json()["profile"].clone();
    bad["contact"]["email"] = json!("not an email");
    let res = b
        .json(
            Method::PUT,
            "/api/me/profile",
            json!({"profile": bad, "version": 1}),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);

    // Importing a resume keeps the name the user typed, fills the rest.
    let id = b
        .upload("r.docx", &docx_resume(RESUME), "", "")
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let imported = b
        .json(
            Method::POST,
            &format!("/api/me/profile/import/{id}"),
            json!({}),
        )
        .await;
    assert_eq!(
        imported.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&imported.body)
    );
    let p = imported.json();
    assert_eq!(p["profile"]["identity"]["firstName"], "Janie");
    assert_eq!(p["profile"]["identity"]["lastName"], "Doe");
    assert_eq!(p["profile"]["workAuth"]["requiresSponsorshipFuture"], true);
    assert_eq!(p["version"], 2);
}

#[tokio::test]
async fn extension_tokens_reach_only_the_autofill_routes() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let id = web
        .upload(
            "ml.docx",
            &docx_resume(RESUME),
            "ML resume",
            "AI Engineer, ML",
        )
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    web.upload(
        "swe.docx",
        &docx_resume(&["Jane Doe", "generalist"]),
        "General SWE",
        "SWE",
    )
    .await;
    let created = web
        .json(Method::POST, "/api/me/tokens", json!({"label": "Laptop"}))
        .await;
    assert_eq!(
        created.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&created.body)
    );
    let token = created.json()["token"].as_str().unwrap().to_owned();
    assert!(token.starts_with("jbt_"));
    let token_id = created.json()["info"]["id"].as_str().unwrap().to_owned();
    assert!(
        web.get("/api/me/tokens").await.json()["tokens"][0]
            .get("token")
            .is_none(),
        "never shown again"
    );

    let mut ext = Browser::new(&app);
    ext.bearer = Some(token.clone());
    ext.csrf = false;
    let profile = ext.get("/api/autofill/profile").await;
    assert_eq!(profile.status, StatusCode::OK);
    let p = profile.json();
    assert_eq!(p["profile"]["identity"]["firstName"], "Jane");
    assert_eq!(p["resumes"].as_array().unwrap().len(), 2);
    for key in [
        "id",
        "title",
        "tags",
        "isDefault",
        "fileName",
        "mimeType",
        "sizeBytes",
    ] {
        assert!(p["resumes"][0].get(key).is_some(), "resume field {key}");
    }

    let ranked = ext
        .get("/api/autofill/resumes?title=Machine%20Learning%20Engineer%2C%20New%20Grad")
        .await
        .json();
    assert_eq!(
        ranked["resumes"][0]["id"],
        id.as_str(),
        "the ML resume ranks first for an ML job"
    );

    let file = ext.get(&format!("/api/autofill/resumes/{id}/file")).await;
    assert_eq!(file.status, StatusCode::OK);

    let saved = ext
        .json(
            Method::POST,
            "/api/autofill/answers",
            json!({"answers": [
                {"question": "How did you hear about us?", "answer": "Job board"},
                {"question": "Why Acme?", "answer": "Caching.", "company": "Acme"},
                {"question": "", "answer": "skipped"},
                {"question": "No", "answer": "No"},
                {"question": "If yes, please explain", "answer": "OPT now"}
            ]}),
        )
        .await;
    assert_eq!(
        saved.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    assert_eq!(saved.json()["saved"], 2);
    // A choice shown as the label, or a bare follow-up, isn't a question.
    let skipped: Vec<i64> = saved.json()["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["index"].as_i64().unwrap())
        .collect();
    assert_eq!(skipped, [2, 3, 4]);
    let answers = web.get("/api/me/answers").await.json();
    assert_eq!(answers["answers"].as_array().unwrap().len(), 2);

    // A token can't use the cookie routes, and a cookie can't use the token routes.
    assert_eq!(
        ext.get("/api/me/resumes").await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        web.get("/api/autofill/profile").await.status,
        StatusCode::UNAUTHORIZED
    );

    assert_eq!(
        web.send(
            Method::DELETE,
            &format!("/api/me/tokens/{token_id}"),
            None,
            vec![]
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        ext.get("/api/autofill/profile").await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn sensitive_actions_need_a_recent_sign_in() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    let sub = b.sign_in().await;
    sqlx::query(
        "UPDATE sessions SET created_at = now() - interval '1 hour'
         WHERE user_id = (SELECT id FROM users WHERE google_sub = $1)",
    )
    .bind(&sub)
    .execute(&app.pool)
    .await
    .unwrap();
    for res in [
        b.json(Method::POST, "/api/me/tokens", json!({})).await,
        b.get("/api/me/export").await,
        b.send(Method::DELETE, "/api/me", None, vec![]).await,
    ] {
        assert_eq!(res.status, StatusCode::FORBIDDEN);
        assert_eq!(res.json()["code"], "reauth");
    }
    // Signing in again makes them possible.
    b.sign_in_as(&sub).await;
    assert_eq!(b.get("/api/me/export").await.status, StatusCode::OK);
}

#[tokio::test]
async fn export_then_delete_the_account() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    let sub = b.sign_in().await;
    b.upload("r.docx", &docx_resume(RESUME), "", "SWE").await;
    b.json(
        Method::PUT,
        "/api/me/answers",
        json!({"question": "Why us?", "answer": "Because."}),
    )
    .await;

    let export = b.get("/api/me/export").await;
    assert_eq!(export.status, StatusCode::OK);
    let e = export.json();
    assert_eq!(e["resumes"].as_array().unwrap().len(), 1);
    assert_eq!(e["answers"][0]["answer"], "Because.");
    assert_eq!(e["profile"]["identity"]["firstName"], "Jane");

    let gone = b.send(Method::DELETE, "/api/me", None, vec![]).await;
    assert_eq!(
        gone.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&gone.body)
    );
    assert_eq!(gone.json()["filesDeleted"], 1);
    assert!(b.get("/api/auth/me").await.json()["user"].is_null());
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE google_sub = $1")
        .bind(&sub)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);
}

#[tokio::test]
async fn sign_out_everywhere_ends_every_session() {
    let Some(app) = app() else { return };
    let mut laptop = Browser::new(&app);
    let sub = laptop.sign_in().await;
    let mut phone = Browser::new(&app);
    phone.sign_in_as(&sub).await;
    assert!(!phone.get("/api/auth/me").await.json()["user"].is_null());
    let res = laptop
        .json(Method::POST, "/api/auth/logout-all", json!({}))
        .await;
    assert_eq!(res.json()["sessionsEnded"], 2);
    assert!(phone.get("/api/auth/me").await.json()["user"].is_null());
}

#[tokio::test]
async fn cleanup_needs_the_cron_secret() {
    let Some(app) = app_with(|c| c.cron_secret = Some("a-long-enough-cron-secret".into())) else {
        return;
    };
    let mut b = Browser::new(&app);
    assert_eq!(
        b.get("/api/cron/cleanup").await.status,
        StatusCode::UNAUTHORIZED
    );
    b.bearer = Some("a-long-enough-cron-secret".into());
    let res = b.get("/api/cron/cleanup").await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert_eq!(res.json()["ok"], true);
}

#[tokio::test]
async fn sign_ins_are_limited_per_address() {
    let Some(app) = app_with(|c| c.signins_per_ip_per_day = 2) else {
        return;
    };
    let mut b = Browser::new(&app);
    b.ip = format!("fd00::{}", Uuid::new_v4().simple());
    assert_eq!(b.sign_in_as(&unique("a")).await.status, StatusCode::OK);
    assert_eq!(b.sign_in_as(&unique("b")).await.status, StatusCode::OK);
    let third = b.sign_in_as(&unique("c")).await;
    assert_eq!(third.status, StatusCode::TOO_MANY_REQUESTS);
    // Another address is unaffected.
    let mut other = Browser::new(&app);
    other.ip = format!("fd00::{}", Uuid::new_v4().simple());
    assert_eq!(other.sign_in_as(&unique("d")).await.status, StatusCode::OK);
}

/// Serves `app` on a free local port; returns its base URL.
async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

/// A stand-in for the Node backend's /admin/ingest: records what it gets.
async fn fake_ingest() -> (
    String,
    std::sync::Arc<std::sync::Mutex<Vec<(Option<String>, Value)>>>,
) {
    use axum::routing::post;
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    let app = axum::Router::new().route(
        "/admin/ingest",
        post(
            move |headers: HeaderMap, axum::Json(body): axum::Json<Value>| {
                let log = log.clone();
                async move {
                    let token = headers
                        .get("x-collect-token")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_owned);
                    let n = body["jobs"].as_array().map_or(0, Vec::len);
                    log.lock().unwrap().push((token, body));
                    axum::Json(json!({ "ok": true, "inserted": n, "updated": 0, "rejected": 0 }))
                }
            },
        ),
    );
    let url = format!("{}/admin/ingest", serve(app).await);
    (url, seen)
}

/// A new extension (autofill) token of the signed-in user.
async fn autofill_token(b: &mut Browser<'_>) -> String {
    b.json(Method::POST, "/api/me/tokens", json!({}))
        .await
        .json()["token"]
        .as_str()
        .unwrap()
        .to_owned()
}

async fn extension_token(app: &TestApp) -> String {
    let mut web = Browser::new(app);
    web.sign_in().await;
    autofill_token(&mut web).await
}

#[tokio::test]
async fn shared_listings_are_checked_and_forwarded_with_the_owners_token() {
    let (url, seen) = fake_ingest().await;
    let Some(app) = app_with(|c| {
        c.ingest_url = Some(url);
        c.collect_token = Some("owner-collect-token".into());
        c.shares_per_day = 3;
    }) else {
        return;
    };
    let mut ext = Browser::new(&app);
    ext.bearer = Some(extension_token(&app).await);
    ext.csrf = false;

    let res = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://www.tesla.com/careers/search/?country=US", "jobs": [
                { "job_title": "Software Engineer, New Grad", "apply_url": "https://www.tesla.com/careers/search/job/1", "location": "Palo Alto, CA", "secret": "dropped" },
                { "job_title": "Software Engineer", "apply_url": "https://boards.greenhouse.io/tesla/jobs/2", "location": "Austin, TX" },
                { "job_title": "Totally real job", "apply_url": "https://evil.example/phish", "location": "Remote" }
            ]}),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert_eq!(res.json()["sent"], 2);
    assert_eq!(res.json()["refused"], 1);
    {
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].0.as_deref(), Some("owner-collect-token"));
        assert_eq!(seen[0].1["source"], "extension");
        assert!(seen[0].1["jobs"][0].get("secret").is_none());
    }

    // Sites whose terms forbid it are refused outright.
    let li = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://www.linkedin.com/jobs/", "jobs": [] }),
        )
        .await;
    assert_eq!(li.status, StatusCode::FORBIDDEN);

    // The daily cap (3 here): 2 used, 2 more is over.
    let over = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://www.tesla.com/careers", "jobs": [
                { "job_title": "A", "apply_url": "https://www.tesla.com/a" },
                { "job_title": "B", "apply_url": "https://www.tesla.com/b" }
            ]}),
        )
        .await;
    assert_eq!(over.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        seen.lock().unwrap().len(),
        1,
        "nothing forwarded past the cap"
    );

    // A cookie session can't share; only an extension token can.
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let res = web
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://www.tesla.com/", "jobs": [] }),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

/// The extension's Workday collection: the signed-in account sends, the
/// server forwards as source "workday" with its own token, only Workday
/// links count, and the Workday rows have a daily count of their own.
#[tokio::test]
async fn workday_rows_are_shared_as_workday_with_their_own_daily_count() {
    let (url, seen) = fake_ingest().await;
    let Some(app) = app_with(|c| {
        c.ingest_url = Some(url);
        c.collect_token = Some("owner-collect-token".into());
        c.shares_per_day = 1;
        c.workday_shares_per_day = 3;
    }) else {
        return;
    };
    let mut ext = Browser::new(&app);
    ext.bearer = Some(extension_token(&app).await);
    ext.csrf = false;

    let res = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://capitalone.wd12.myworkdayjobs.com/", "jobs": [
                { "job_title": "Software Engineer", "apply_url": "https://capitalone.wd12.myworkdayjobs.com/en-US/Capital_One/job/R1", "company_name": "Capital One" },
                { "job_title": "Data Engineer", "apply_url": "https://capitalone.wd12.myworkdayjobs.com/en-US/Capital_One/job/R2", "company_name": "Capital One" },
                { "job_title": "Elsewhere", "apply_url": "https://boards.greenhouse.io/x/jobs/1" }
            ]}),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert_eq!(
        res.json()["sent"],
        2,
        "Workday counts past the general cap of 1"
    );
    assert_eq!(
        res.json()["refused"],
        1,
        "a Workday page's rows link to Workday"
    );
    {
        let seen = seen.lock().unwrap();
        assert_eq!(seen[0].0.as_deref(), Some("owner-collect-token"));
        assert_eq!(seen[0].1["source"], "workday");
    }

    // 2 used of 3: two more is over the Workday count.
    let over = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://capitalone.wd12.myworkdayjobs.com/", "jobs": [
                { "job_title": "A", "apply_url": "https://capitalone.wd12.myworkdayjobs.com/a" },
                { "job_title": "B", "apply_url": "https://capitalone.wd12.myworkdayjobs.com/b" }
            ]}),
        )
        .await;
    assert_eq!(over.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn sharing_is_unavailable_until_configured() {
    let Some(app) = app() else { return };
    let mut ext = Browser::new(&app);
    ext.bearer = Some(extension_token(&app).await);
    ext.csrf = false;
    let res = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://www.tesla.com/", "jobs": [] }),
        )
        .await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn the_first_sign_in_is_marked_new() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    let sub = unique("first");
    assert_eq!(b.sign_in_as(&sub).await.json()["isNew"], true);
    assert_eq!(b.sign_in_as(&sub).await.json()["isNew"], false);
}

#[tokio::test]
async fn form_schema_needs_a_token_and_skips_unknown_pages() {
    let Some(app) = app() else { return };
    let mut ext = Browser::new(&app);
    ext.csrf = false;
    let path = "/api/autofill/form-schema?url=https%3A%2F%2Fwww.tesla.com%2Fcareers";
    assert_eq!(ext.get(path).await.status, StatusCode::UNAUTHORIZED);
    ext.bearer = Some(extension_token(&app).await);
    // Pages with no public schema answer with no fields and fetch nothing.
    let res = ext.get(path).await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json(), json!({ "fields": [] }));
}

/// Multipart body with text parts and an optional PDF `file` part.
fn multipart(parts: &[(&str, &str)], pdf: Option<&[u8]>) -> (String, Vec<u8>) {
    let boundary = "XlatexX";
    let mut body = Vec::new();
    for (name, value) in parts {
        body.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .bytes(),
        );
    }
    if let Some(bytes) = pdf {
        body.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"resume.pdf\"\r\nContent-Type: application/pdf\r\n\r\n"
            )
            .bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend(b"\r\n");
    }
    body.extend(format!("--{boundary}--\r\n").bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

const SOURCE_V1: &str = r"\documentclass{article}\begin{document}Jane Doe v1\end{document}";
const SOURCE_V2: &str = r"\documentclass{article}\begin{document}Jane Doe v2\end{document}";

fn pdf_v(version: &str) -> Vec<u8> {
    let mut lines: Vec<&str> = RESUME.to_vec();
    lines.push(version);
    pdf_resume(&lines)
}

async fn new_latex_resume(b: &mut Browser<'_>) -> (String, String) {
    let (ct, body) = multipart(
        &[
            ("title", "LaTeX resume"),
            ("tags", ""),
            ("source", SOURCE_V1),
        ],
        Some(&pdf_v("v1")),
    );
    let res = b
        .send(Method::POST, "/api/me/resumes", Some(&ct), body)
        .await;
    assert_eq!(
        res.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let r = &res.json()["resume"];
    assert_eq!(r["hasSource"], true);
    assert_eq!(r["sourceStale"], false);
    assert_eq!(
        r["parseStatus"], "parsed",
        "the pdfTeX-style PDF is readable"
    );
    (
        r["id"].as_str().unwrap().to_owned(),
        r["fileSha256"].as_str().unwrap().to_owned(),
    )
}

#[tokio::test]
async fn latex_save_replaces_the_pdf_and_keeps_the_source() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let (id, sha1) = new_latex_resume(&mut b).await;
    let old_key: String = sqlx::query_scalar("SELECT object_key FROM resumes WHERE id = $1::uuid")
        .bind(&id)
        .fetch_one(&app.pool)
        .await
        .unwrap();

    let src = b.get(&format!("/api/me/resumes/{id}/source")).await;
    assert_eq!(src.status, StatusCode::OK);
    assert_eq!(src.json()["source"], SOURCE_V1);
    assert_eq!(src.json()["compiledSha256"], sha1.as_str());

    // Replace with a new PDF and source.
    let path = format!("/api/me/resumes/{id}/latex");
    let (ct, body) = multipart(&[("source", SOURCE_V2)], Some(&pdf_v("v2")));
    let res = b.send(Method::PUT, &path, Some(&ct), body).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let r = &res.json()["resume"];
    assert_eq!(r["id"], id.as_str(), "same resume, not a new one");
    assert_eq!(r["title"], "LaTeX resume");
    assert_eq!(r["parseStatus"], "parsed");
    assert_ne!(r["fileSha256"], sha1.as_str());
    let sha2 = r["fileSha256"].as_str().unwrap().to_owned();
    assert_eq!(
        b.get(&format!("/api/me/resumes/{id}/file")).await.body,
        pdf_v("v2")
    );
    assert_eq!(
        b.get(&format!("/api/me/resumes/{id}/source")).await.json()["source"],
        SOURCE_V2
    );
    // The old object was queued by the trigger and deleted straight away.
    let queued: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM object_deletions WHERE object_key = $1")
            .bind(&old_key)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_eq!(queued, 0, "old file deleted");
    let list = b.get("/api/me/resumes").await.json();
    assert_eq!(list["resumes"].as_array().unwrap().len(), 1);
    assert_eq!(list["limits"]["uploadsToday"], 1, "a save isn't an upload");

    // Stale If-Match: refused.
    let (ct, body) = multipart(&[("source", SOURCE_V1)], Some(&pdf_v("v3")));
    let stale = b
        .send_with(Method::PUT, &path, Some(&ct), body, &[("if-match", &sha1)])
        .await;
    assert_eq!(stale.status, StatusCode::CONFLICT);

    // Same PDF again: only the source is saved, no quota.
    let (ct, body) = multipart(&[("source", SOURCE_V1)], Some(&pdf_v("v2")));
    let same = b
        .send_with(Method::PUT, &path, Some(&ct), body, &[("if-match", &sha2)])
        .await;
    assert_eq!(same.status, StatusCode::OK);
    assert_eq!(same.json()["unchanged"], true);
    assert_eq!(
        b.get(&format!("/api/me/resumes/{id}/source")).await.json()["source"],
        SOURCE_V1
    );

    // Source only: the PDF is now out of date.
    let res = b
        .json(
            Method::PUT,
            &format!("/api/me/resumes/{id}/source"),
            json!({ "source": SOURCE_V2 }),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["resume"]["sourceStale"], true);

    // The export carries the source.
    let export = b.get("/api/me/export").await.json();
    assert_eq!(export["resumes"][0]["latexSource"], SOURCE_V2);
}

#[tokio::test]
async fn latex_save_refuses_big_sources_quota_and_other_users() {
    let Some(app) = app_with(|c| c.replaces_per_day = 1) else {
        return;
    };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let (id, _) = new_latex_resume(&mut b).await;
    assert_eq!(
        b.upload("other.docx", &docx_resume(RESUME), "", "")
            .await
            .status,
        StatusCode::CREATED
    );
    let list = b.get("/api/me/resumes").await.json();
    let other_id = list["resumes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] != id.as_str())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let path = format!("/api/me/resumes/{id}/latex");

    let big = "x".repeat(101 * 1024);
    let (ct, body) = multipart(&[("source", &big)], Some(&pdf_v("big")));
    assert_eq!(
        b.send(Method::PUT, &path, Some(&ct), body).await.status,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    let (ct, body) = multipart(&[("source", SOURCE_V2)], None);
    assert_eq!(
        b.send(Method::PUT, &path, Some(&ct), body).await.status,
        StatusCode::BAD_REQUEST,
        "no PDF"
    );

    // One save a day here: the second is refused.
    let (ct, body) = multipart(&[("source", SOURCE_V2)], Some(&pdf_v("v2")));
    assert_eq!(
        b.send(Method::PUT, &path, Some(&ct), body).await.status,
        StatusCode::OK
    );
    let (ct, body) = multipart(&[("source", SOURCE_V2)], Some(&pdf_v("v3")));
    assert_eq!(
        b.send(Method::PUT, &path, Some(&ct), body).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );

    // Another user can neither read nor replace it.
    let mut eve = Browser::new(&app);
    eve.sign_in().await;
    assert_eq!(
        eve.get(&format!("/api/me/resumes/{id}/source"))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    let (ct, body) = multipart(&[("source", SOURCE_V2)], Some(&pdf_v("eve")));
    assert_eq!(
        eve.send(Method::PUT, &path, Some(&ct), body).await.status,
        StatusCode::NOT_FOUND
    );
    // A resume that wasn't made in the editor has no source.
    assert_eq!(
        b.get(&format!("/api/me/resumes/{other_id}/source"))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn latex_save_refuses_a_pdf_another_resume_has() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let (id, _) = new_latex_resume(&mut b).await;
    let taken = pdf_v("taken");
    assert_eq!(
        b.upload("taken.pdf", &taken, "", "").await.status,
        StatusCode::CREATED
    );
    let (ct, body) = multipart(&[("source", SOURCE_V2)], Some(&taken));
    let res = b
        .send(
            Method::PUT,
            &format!("/api/me/resumes/{id}/latex"),
            Some(&ct),
            body,
        )
        .await;
    assert_eq!(res.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn each_resume_keeps_its_own_history_for_the_extension() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let id = web
        .upload("ml.docx", &docx_resume(RESUME), "ML resume", "ML")
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let path = format!("/api/me/resumes/{id}/history");
    let job = json!({
        "company": "Acme", "title": "ML Intern", "location": "Boston, MA",
        "startDate": "2025-06", "endDate": "2025-08", "current": false,
        "description": "Built the ranking model."
    });
    let res = web
        .json(
            Method::PUT,
            &path,
            json!({ "education": [], "experience": [job] }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let shown = web.get(&format!("/api/me/resumes/{id}")).await.json();
    assert_eq!(shown["parsed"]["experience"][0]["company"], "Acme");
    assert_eq!(shown["parsed"]["education"], json!([]));

    // Same date rules as the profile.
    let bad = json!({ "education": [], "experience": [{ "company": "X", "startDate": "June" }] });
    assert_eq!(
        web.json(Method::PUT, &path, bad).await.status,
        StatusCode::BAD_REQUEST
    );
    // Another user's resume isn't found.
    let mut other = Browser::new(&app);
    other.sign_in_as("someone-else").await;
    let theirs = other
        .json(
            Method::PUT,
            &path,
            json!({ "education": [], "experience": [] }),
        )
        .await;
    assert_eq!(theirs.status, StatusCode::NOT_FOUND);

    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(&app);
    ext.bearer = Some(token);
    ext.csrf = false;
    let p = ext.get("/api/autofill/profile").await.json();
    assert_eq!(p["history"][&id]["experience"][0]["title"], "ML Intern");
}

/// Every per-user route, called by another user with Alice's ids: nothing is
/// found, nothing changes, and lists show only the caller's own data.
#[tokio::test]
async fn every_per_user_route_refuses_another_users_data() {
    let (gemini_url, gemini_seen, _) = fake_gemini().await;
    let Some(app) = app_with(move |c| {
        c.notify.telegram_webhook_secret = Some(HOOK.into());
        c.drafts.api_key = Some(GEMINI_KEY.into());
        c.drafts.base = gemini_url;
        c.drafts.per_day = i64::MAX / 2;
    }) else {
        return;
    };
    let mut alice = Browser::new(&app);
    alice.sign_in().await;
    link_telegram(&app, &mut alice).await;
    let (id, sha) = new_latex_resume(&mut alice).await;
    let answer = alice
        .json(
            Method::PUT,
            "/api/me/answers",
            json!({"question": "Why us?", "answer": "alice-secret-answer"}),
        )
        .await
        .json()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let created = alice.json(Method::POST, "/api/me/tokens", json!({})).await;
    let alice_token = created.json()["token"].as_str().unwrap().to_owned();
    let alice_token_id = created.json()["info"]["id"].as_str().unwrap().to_owned();
    let alice_profile = alice.get("/api/me/profile").await.json();
    let alert = alice
        .json(
            Method::POST,
            "/api/me/alerts",
            alert_body("alice-secret-alert", "Alice Co", &["telegram"]),
        )
        .await
        .json()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let saved = alice
        .json(
            Method::PUT,
            "/api/me/workday-login",
            json!({"email": "alice-workday@example.com", "password": "Alice-Secret-Pass-1"}),
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK);
    let story = alice
        .json(
            Method::PUT,
            "/api/me/story",
            json!({"user": "alice-secret-story", "stories": "## alice-secret-tale\nIt happened."}),
        )
        .await;
    assert_eq!(story.status, StatusCode::OK);
    let job = insert_job(&app.pool, &unique("Alice Co"), "Engineer").await;
    let item = alice
        .json(Method::POST, "/api/me/queue", json!({ "jobId": job }))
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let mut bob = Browser::new(&app);
    bob.sign_in().await;
    let (latex_ct, latex_body) = multipart(&[("source", SOURCE_V2)], Some(&pdf_v("bob")));
    let json_ct = Some("application/json");
    let refused: Vec<(Method, String, Option<&str>, Vec<u8>)> = vec![
        (Method::GET, format!("/api/me/resumes/{id}"), None, vec![]),
        (
            Method::GET,
            format!("/api/me/resumes/{id}/file"),
            None,
            vec![],
        ),
        (
            Method::GET,
            format!("/api/me/resumes/{id}/source"),
            None,
            vec![],
        ),
        (
            Method::PATCH,
            format!("/api/me/resumes/{id}"),
            json_ct,
            br#"{"title":"mine"}"#.to_vec(),
        ),
        (
            Method::PATCH,
            format!("/api/me/resumes/{id}"),
            json_ct,
            br#"{"isDefault":true}"#.to_vec(),
        ),
        (
            Method::POST,
            format!("/api/me/resumes/{id}/reparse"),
            None,
            vec![],
        ),
        (
            Method::PUT,
            format!("/api/me/resumes/{id}/history"),
            json_ct,
            br#"{"education":[],"experience":[]}"#.to_vec(),
        ),
        (
            Method::PUT,
            format!("/api/me/resumes/{id}/source"),
            json_ct,
            br#"{"source":"\\documentclass{article}"}"#.to_vec(),
        ),
        (
            Method::PUT,
            format!("/api/me/resumes/{id}/latex"),
            Some(latex_ct.as_str()),
            latex_body.clone(),
        ),
        (
            Method::POST,
            format!("/api/me/profile/import/{id}"),
            json_ct,
            b"{}".to_vec(),
        ),
        (
            Method::DELETE,
            format!("/api/me/answers/{answer}"),
            None,
            vec![],
        ),
        (
            Method::DELETE,
            format!("/api/me/tokens/{alice_token_id}"),
            None,
            vec![],
        ),
        (
            Method::PUT,
            format!("/api/me/alerts/{alert}"),
            json_ct,
            br#"{"name":"mine"}"#.to_vec(),
        ),
        (
            Method::GET,
            format!("/api/me/alerts/{alert}/preview"),
            None,
            vec![],
        ),
        (
            Method::DELETE,
            format!("/api/me/alerts/{alert}"),
            None,
            vec![],
        ),
        (
            Method::PATCH,
            format!("/api/me/queue/{item}"),
            json_ct,
            br#"{"status":"skipped"}"#.to_vec(),
        ),
        (
            Method::DELETE,
            format!("/api/me/queue/{item}"),
            None,
            vec![],
        ),
        (
            Method::DELETE,
            "/api/me/chat/telegram".to_owned(),
            None,
            vec![],
        ),
        (
            Method::POST,
            format!("/api/me/jobs/{job}/match/choice"),
            json_ct,
            json!({ "resumeId": id }).to_string().into_bytes(),
        ),
        (
            Method::DELETE,
            format!("/api/me/resumes/{id}"),
            None,
            vec![],
        ),
    ];
    for (method, path, ct, body) in refused {
        let res = bob.send(method.clone(), &path, ct, body).await;
        assert_eq!(
            res.status,
            StatusCode::NOT_FOUND,
            "{method} {path}: {}",
            String::from_utf8_lossy(&res.body)
        );
    }

    // Bob's own lists and export hold nothing of Alice's.
    for (path, key) in [
        ("/api/me/resumes", "resumes"),
        ("/api/me/answers", "answers"),
        ("/api/me/tokens", "tokens"),
        ("/api/me/alerts", "alerts"),
        ("/api/me/queue", "items"),
    ] {
        assert_eq!(bob.get(path).await.json()[key], json!([]), "{path}");
    }
    assert_eq!(bob.get("/api/me/profile").await.json()["version"], 0);
    assert_eq!(bob.get("/api/me/workday-login").await.json()["set"], false);
    // Auto-apply: Alice's item can't be read, approved or started by Bob.
    for res in [
        bob.get(&format!("/api/me/queue/{item}/summary")).await,
        bob.json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": "0".repeat(64) }),
        )
        .await,
        bob.json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({}),
        )
        .await,
    ] {
        assert_eq!(res.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(bob.get("/api/me/story").await.json()["user"], "");
    let m = bob.get(&format!("/api/me/jobs/{job}/match")).await;
    assert_eq!(m.status, StatusCode::OK);
    assert_eq!(m.json()["resumes"], json!([]));
    let export = bob.get("/api/me/export").await;
    assert_eq!(export.status, StatusCode::OK);
    let text = String::from_utf8_lossy(&export.body);
    assert!(!text.contains(&id) && !text.contains("alice-secret-answer"));
    assert!(!text.contains("alice-secret-alert") && !text.contains(&item));
    assert!(!text.contains("alice-workday") && !text.contains("Alice-Secret-Pass-1"));
    assert!(!text.contains("alice-secret-story") && !text.contains("alice-secret-tale"));

    // Bob's extension token sees only Bob.
    let bob_token = autofill_token(&mut bob).await;
    let mut bob_ext = Browser::new(&app);
    bob_ext.bearer = Some(bob_token);
    bob_ext.csrf = false;
    assert_eq!(
        bob_ext
            .get(&format!("/api/autofill/resumes/{id}/file"))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    let p = bob_ext.get("/api/autofill/profile").await.json();
    assert_eq!(p["resumes"], json!([]));
    assert_eq!(p["answers"], json!([]));
    assert_eq!(p["history"], json!({}));
    assert_eq!(
        bob_ext.get("/api/autofill/resumes?title=x").await.json()["resumes"],
        json!([])
    );
    assert_eq!(
        bob_ext.get("/api/autofill/queue").await.json()["items"],
        json!([])
    );
    let login = bob_ext.get("/api/autofill/workday-login").await.json();
    assert!(login["email"].is_null() && login["password"].is_null());
    // Auto-apply: Bob's extension never gets or changes Alice's items.
    assert!(
        bob_ext
            .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]
            .is_null()
    );
    for res in [
        bob_ext
            .json(
                Method::PUT,
                &format!("/api/autofill/autoapply/{item}/summary"),
                json!({ "summary": { "fields": [] } }),
            )
            .await,
        bob_ext
            .json(
                Method::POST,
                &format!("/api/autofill/autoapply/{item}/result"),
                json!({ "outcome": "needs_you" }),
            )
            .await,
    ] {
        assert_eq!(res.status, StatusCode::NOT_FOUND);
    }
    // Matching scores Bob's resumes only, and won't log a pick of Alice's.
    let job_url: String = sqlx::query_scalar("SELECT apply_url FROM jobs WHERE id = $1")
        .bind(job)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let page = json!({ "url": job_url, "title": "Engineer" });
    let m = bob_ext
        .json(Method::POST, "/api/autofill/match", page.clone())
        .await;
    assert_eq!(m.status, StatusCode::OK);
    assert_eq!(m.json()["job"]["found"], "board");
    assert_eq!(m.json()["resumes"], json!([]));
    let mut pick = page.clone();
    pick["resumeId"] = json!(id);
    assert_eq!(
        bob_ext
            .json(Method::POST, "/api/autofill/match/choice", pick)
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    // Drafting can't use Alice's resume, and nothing of hers reaches the model.
    let mut ask = page.clone();
    ask["questions"] = json!([{ "id": "q0", "label": "Why do you want to work here?" }]);
    ask["resumeId"] = json!(id);
    assert_eq!(
        bob_ext
            .json(Method::POST, "/api/autofill/draft", ask.clone())
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    ask.as_object_mut().unwrap().remove("resumeId");
    assert_eq!(
        bob_ext
            .json(Method::POST, "/api/autofill/draft", ask)
            .await
            .status,
        StatusCode::BAD_REQUEST,
        "Bob has no resume of his own"
    );
    assert!(gemini_seen.lock().unwrap().is_empty());
    // Answers saved with Bob's token land in Bob's bank only.
    let saved = bob_ext
        .json(
            Method::POST,
            "/api/autofill/answers",
            json!({"answers": [{"question": "Why us?", "answer": "bob"}]}),
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK);
    // Bob's agent token sees only Bob: it can't move Alice's item, and the
    // match it reads scores Bob's (no) resumes and sends no resume text.
    let bob_agent_token = bob
        .json(Method::POST, "/api/me/agent-tokens", json!({}))
        .await
        .json()["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut bob_agent = bearer_browser(&app, &bob_agent_token);
    assert_eq!(
        bob_agent.get("/api/agent/queue").await.json()["items"],
        json!([])
    );
    for status in ["prepared", "needs_you", "submitted_by_agent"] {
        let res = bob_agent
            .json(
                Method::POST,
                &format!("/api/agent/queue/{item}"),
                json!({ "status": status }),
            )
            .await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "agent {status}");
    }
    let m = bob_agent.get(&format!("/api/agent/jobs/{job}/match")).await;
    assert_eq!(m.status, StatusCode::OK);
    assert_eq!(m.json()["resumes"], json!([]));
    assert!(m.json()["resume"].is_null());

    // Alice's data is untouched, and her token still works.
    let shown = alice.get(&format!("/api/me/resumes/{id}")).await.json();
    assert_eq!(shown["resume"]["title"], "LaTeX resume");
    assert_eq!(shown["resume"]["fileSha256"], sha.as_str());
    assert_eq!(
        alice
            .get(&format!("/api/me/resumes/{id}/source"))
            .await
            .json()["source"],
        SOURCE_V1
    );
    let answers = alice.get("/api/me/answers").await.json();
    assert_eq!(answers["answers"].as_array().unwrap().len(), 1);
    assert_eq!(answers["answers"][0]["answer"], "alice-secret-answer");
    assert_eq!(alice.get("/api/me/profile").await.json(), alice_profile);
    let alerts = alice.get("/api/me/alerts").await.json();
    assert_eq!(alerts["alerts"][0]["name"], "alice-secret-alert");
    let queue = alice.get("/api/me/queue").await.json();
    assert_eq!(queue["items"][0]["status"], "queued");
    assert_eq!(
        alice.get("/api/me/workday-login").await.json()["email"],
        "alice-workday@example.com"
    );
    alice
        .send(
            Method::DELETE,
            &format!("/api/me/alerts/{alert}"),
            None,
            vec![],
        )
        .await;
    let mut alice_ext = Browser::new(&app);
    alice_ext.bearer = Some(alice_token);
    alice_ext.csrf = false;
    assert_eq!(
        alice_ext.get("/api/autofill/profile").await.status,
        StatusCode::OK
    );
}

/// Roles: the owner page is for `OWNER_SUBS` only; everyone else, signed in or
/// not, cookie or token, is refused.
#[tokio::test]
async fn owner_routes_deny_everyone_else() {
    let owner_sub = unique("owner");
    let allow = owner_sub.clone();
    let Some(app) = app_with(move |c| c.owner_subs = vec![allow]) else {
        return;
    };
    let mut owner = Browser::new(&app);
    assert_eq!(owner.sign_in_as(&owner_sub).await.status, StatusCode::OK);
    let me = owner.get("/api/auth/me").await.json();
    assert_eq!(me["role"], "owner");
    assert_eq!(me["owner"], true);
    assert_eq!(owner.get("/api/admin/usage").await.status, StatusCode::OK);

    let mut user = Browser::new(&app);
    user.sign_in().await;
    let me = user.get("/api/auth/me").await.json();
    assert_eq!(me["role"], "user");
    assert_eq!(me["owner"], false);
    assert_eq!(
        user.get("/api/admin/usage").await.status,
        StatusCode::NOT_FOUND
    );

    let mut anon = Browser::new(&app);
    assert_eq!(
        anon.get("/api/admin/usage").await.status,
        StatusCode::UNAUTHORIZED
    );
    let token = autofill_token(&mut owner).await;
    let mut ext = Browser::new(&app);
    ext.bearer = Some(token);
    ext.csrf = false;
    assert_eq!(
        ext.get("/api/admin/usage").await.status,
        StatusCode::UNAUTHORIZED,
        "an extension token is never the owner"
    );
}

/// The owner's error page (`GET /api/admin/errors`, migration 027): only the
/// owner reads it; a 5xx and a browser report are kept with where they
/// happened, and the trace id links the two.
#[tokio::test]
async fn error_page_is_owner_only_and_maps_errors_to_where_they_happen() {
    let owner_sub = unique("owner");
    let allow = owner_sub.clone();
    let Some(app) = app_with(move |c| {
        c.owner_subs = vec![allow];
        c.error_rows_per_minute = u32::MAX;
    }) else {
        return;
    };
    let mut owner = Browser::new(&app);
    assert_eq!(owner.sign_in_as(&owner_sub).await.status, StatusCode::OK);
    let page = owner.get("/api/admin/errors").await;
    assert_eq!(page.status, StatusCode::OK);
    assert!(page.json()["groups"].is_array());
    assert_eq!(page.json()["keptDays"], 30);

    // Everyone else: a signed-in user doesn't learn the page exists, signed
    // out is 401, and no token is ever the owner.
    let mut user = Browser::new(&app);
    user.sign_in().await;
    assert_eq!(
        user.get("/api/admin/errors").await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        user.get("/api/admin/errors?days=abc").await.status,
        StatusCode::NOT_FOUND,
        "the owner check comes before reading the query"
    );
    let mut anon = Browser::new(&app);
    assert_eq!(
        anon.get("/api/admin/errors").await.status,
        StatusCode::UNAUTHORIZED
    );
    let mut ext = Browser::new(&app);
    ext.bearer = Some(autofill_token(&mut owner).await);
    ext.csrf = false;
    assert_eq!(
        ext.get("/api/admin/errors").await.status,
        StatusCode::UNAUTHORIZED
    );

    // A 5xx is kept with its route template, status, code and trace id.
    let res = ext
        .json(
            Method::POST,
            "/api/capture/jobs",
            json!({ "pageUrl": "https://www.tesla.com/", "jobs": [] }),
        )
        .await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    let trace = res.headers["x-trace-id"].to_str().unwrap().to_owned();
    assert_eq!(trace.len(), 32, "every answer names its trace");

    // The web app reports the failed call with that trace id.
    let message = "TypeError: queue failed";
    let report = json!({ "errors": [{
        "kind": "fetch", "message": message, "page": "/queue?token=secret",
        "route": "/api/me/queue/42?x=1", "status": 503, "traceId": trace,
    }]});
    let res = anon
        .json(Method::POST, "/api/telemetry/browser", report)
        .await;
    assert_eq!(res.status, StatusCode::NO_CONTENT);

    let page = owner
        .get(&format!("/api/admin/errors?trace={trace}"))
        .await
        .json();
    let recent = page["recent"].as_array().unwrap();
    let server = recent
        .iter()
        .find(|r| r["source"] == "server")
        .expect("server row");
    assert_eq!(server["kind"], "5xx");
    assert_eq!(server["method"], "POST");
    assert_eq!(server["route"], "/api/capture/jobs");
    assert_eq!(server["status"], 503);
    assert_eq!(server["code"], "unavailable");
    let browser = recent
        .iter()
        .find(|r| r["source"] == "browser")
        .expect("browser row");
    assert_eq!(browser["kind"], "fetch");
    assert_eq!(
        browser["route"], "/api/me/queue/{id}",
        "ids and query dropped"
    );
    assert_eq!(browser["location"], "on /queue", "page path only");
    assert!(
        browser["message"]
            .as_str()
            .unwrap()
            .starts_with("TypeError: queue failed")
    );
    assert!(!page.to_string().contains("secret"));

    // Its group is listed, and its occurrences can be read by fingerprint.
    let group = browser["fingerprint"].as_str().unwrap();
    let page = owner
        .get(&format!("/api/admin/errors?group={group}"))
        .await
        .json();
    assert!(
        page["groups"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["fingerprint"] == group && g["count"].as_i64() >= Some(1))
    );
    assert!(
        page["recent"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["fingerprint"] == group)
    );
}

/// Session and nonce cookies: HttpOnly, SameSite=Strict, `__Host-` + Secure in
/// production; signing in again replaces the old session.
#[tokio::test]
async fn session_cookies_are_locked_down_and_rotate() {
    let Some(app) = app_with(|c| c.secure_cookies = true) else {
        return;
    };
    let mut b = Browser::new(&app);
    let config = b.get("/api/auth/config").await;
    let nonce = config
        .cookies()
        .into_iter()
        .find(|c| c.starts_with("__Host-jb_nonce="))
        .expect("nonce cookie");
    for flag in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"] {
        assert!(nonce.contains(flag), "nonce cookie {flag}: {nonce}");
    }
    let sub = unique("sub");
    let res = b.sign_in_as(&sub).await;
    assert_eq!(res.status, StatusCode::OK);
    let sid = res
        .cookies()
        .into_iter()
        .find(|c| c.starts_with("__Host-jb_sid="))
        .expect("session cookie");
    for flag in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"] {
        assert!(sid.contains(flag), "session cookie {flag}: {sid}");
    }
    assert!(!sid.contains("Domain="), "{sid}");
    let old = b.cookie("__Host-jb_sid").unwrap().to_owned();

    // Signing in again in the same browser ends the old session.
    assert_eq!(b.sign_in_as(&sub).await.status, StatusCode::OK);
    assert_ne!(b.cookie("__Host-jb_sid").unwrap(), old);
    let mut stolen = Browser::new(&app);
    stolen.jar.push(("__Host-jb_sid".into(), old));
    assert!(stolen.get("/api/auth/me").await.json()["user"].is_null());
}

/// The dev sign-in doesn't exist unless the dev binary turns it on.
#[tokio::test]
async fn dev_login_is_off_by_default() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    let res = b
        .json(
            Method::POST,
            "/api/auth/dev-login",
            json!({"email": "owner@example.com"}),
        )
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert!(b.cookie("jb_sid").is_none());
    assert_eq!(b.get("/api/auth/config").await.json()["devLogin"], false);
}

// ---------------------------------------------------------------------------
// Job alerts, linked chats and the apply queue (migrations/007_alerts.sql)

/// A job row as the Node collectors write it, first seen now.
async fn insert_job(pool: &sqlx::PgPool, company: &str, title: &str) -> i32 {
    let now = api::alerts::iso(time::OffsetDateTime::now_utc());
    sqlx::query_scalar(
        "INSERT INTO jobs (dedupe_key, source, company_name, job_title, location, apply_url,
                           date_posted, sponsorship, role_type, restriction, is_entry_level,
                           first_seen_at, last_seen_at)
         VALUES ($1, 'test', $2, $3, 'Boston, MA', $4, $5, 'YES', 'SWE', '', 1, $5, $5)
         RETURNING id",
    )
    .bind(unique("job"))
    .bind(company)
    .bind(title)
    .bind(format!("https://jobs.example/{}", unique("apply")))
    .bind(now)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// A job whose link goes to LinkedIn (Getro's boards list some) is queued with
/// the employer's own listing; one queued before that is pointed there when the
/// agent looks; with no listing of its own it stays as it is.
#[tokio::test]
async fn linkedin_links_give_way_to_the_employers_own_listing() {
    let Some(app) = app() else { return };
    let (mut web, _) = auto_user(&app).await;
    let token = agent_token(&mut web).await;
    let mut agent = bearer_browser(&app, &token);
    let company = unique("Braintrust");
    let set_url = |id: i32, url: String| {
        let pool = app.pool.clone();
        async move {
            sqlx::query("UPDATE jobs SET apply_url = $2 WHERE id = $1")
                .bind(id)
                .bind(url)
                .execute(&pool)
                .await
                .unwrap();
        }
    };
    let title = "Software Engineer, Managed Agents";
    let blocked = insert_job(&app.pool, &company, title).await;
    set_url(
        blocked,
        format!("https://www.linkedin.com/jobs/view/{}", unique("li")),
    )
    .await;
    // No listing of its own yet: queued as it is, and left so.
    let first = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": blocked }))
        .await;
    assert_eq!(first.status, StatusCode::CREATED);
    let item = first.json()["item"]["id"].as_str().unwrap().to_owned();
    let seen = |v: Value| {
        v["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == item.as_str())
            .cloned()
    };
    let before = seen(agent.get("/api/agent/queue").await.json()).expect("listed for the agent");
    assert!(
        before["applyUrl"]
            .as_str()
            .unwrap()
            .contains("linkedin.com")
    );
    // The employer's own listing arrives (spelled its own way): the queued
    // item goes there at the agent's next look.
    let direct = insert_job(
        &app.pool,
        &company.to_uppercase(),
        "Software Engineer - Managed Agents",
    )
    .await;
    let url = format!("https://{}.wd5.myworkdayjobs.com/x/job/R1", unique("bt"));
    set_url(direct, url.clone()).await;
    let after = seen(agent.get("/api/agent/queue").await.json()).expect("still the agent's");
    assert_eq!(after["applyUrl"], url.as_str());
    assert_eq!(after["jobId"], direct);
    // Queued again from the board's LinkedIn row: the same item, not a second.
    let again = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": blocked }))
        .await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.json()["item"]["id"], item.as_str());
    // Another company's job with the same title is never taken for it.
    let other = insert_job(&app.pool, &unique("Other"), title).await;
    set_url(
        other,
        format!("https://www.linkedin.com/jobs/view/{}", unique("li")),
    )
    .await;
    let kept = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": other }))
        .await;
    assert!(
        kept.json()["item"]["applyUrl"]
            .as_str()
            .unwrap()
            .contains("linkedin.com")
    );
}

/// Records every request a fake Telegram gets: (path, JSON body).
type Outbox = std::sync::Arc<std::sync::Mutex<Vec<(String, Value)>>>;

async fn fake_outbox() -> (String, Outbox) {
    let got: Outbox = Default::default();
    let seen = got.clone();
    let app = Router::new().fallback(move |uri: axum::http::Uri, body: axum::body::Bytes| {
        let seen = seen.clone();
        async move {
            let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
            seen.lock().unwrap().push((uri.path().to_owned(), json));
            axum::Json(json!({ "id": "fake", "ok": true }))
        }
    });
    (serve(app).await, got)
}

const CRON: &str = "cron-secret-for-tests-0123456789";
const HOOK: &str = "telegram-hook-secret-0123456789";

fn alert_body(name: &str, company: &str, channels: &[&str]) -> Value {
    json!({
        "name": name,
        "filters": { "role": "SWE", "sponsorship": "YES", "companies": [company] },
        "frequency": "instant",
        "channels": channels,
    })
}

/// A message to the bot from `chat`, through the webhook.
async fn say(hook: &mut Browser<'_>, chat: i64, kind: &str, text: &str, secret: &str) -> Res {
    let body = json!({ "update_id": 1, "message": { "message_id": 1, "text": text,
                       "chat": { "id": chat, "type": kind } } });
    hook.send_with(
        Method::POST,
        "/api/telegram/webhook",
        Some("application/json"),
        serde_json::to_vec(&body).unwrap(),
        &[("x-telegram-bot-api-secret-token", secret)],
    )
    .await
}

/// A tap on an inline button (`callback_data`) in a chat.
async fn tap(hook: &mut Browser<'_>, chat: i64, kind: &str, data: &str) -> Res {
    let body = json!({ "update_id": 2, "callback_query": { "id": "tap-1", "data": data,
                       "from": { "id": chat },
                       "message": { "message_id": 1, "chat": { "id": chat, "type": kind } } } });
    hook.send_with(
        Method::POST,
        "/api/telegram/webhook",
        Some("application/json"),
        serde_json::to_vec(&body).unwrap(),
        &[("x-telegram-bot-api-secret-token", HOOK)],
    )
    .await
}

/// A random private chat id, so parallel tests never share a chat.
fn new_chat_id() -> i64 {
    (Uuid::new_v4().as_u128() % 1_000_000_000_000) as i64 + 1
}

fn reply(res: &Res) -> String {
    res.json()["text"].as_str().unwrap_or("").to_owned()
}

/// Links a new Telegram chat to `who`'s account, as the Alerts page and the
/// bot do. The app needs `telegram_webhook_secret = HOOK`.
async fn link_telegram(app: &TestApp, who: &mut Browser<'_>) -> i64 {
    let code = who
        .json(Method::POST, "/api/me/chat/telegram", json!({}))
        .await;
    let code = code.json()["code"].as_str().unwrap().to_owned();
    let chat_id = new_chat_id();
    let mut hook = Browser::new(app);
    hook.csrf = false;
    let linked = say(
        &mut hook,
        chat_id,
        "private",
        &format!("/start {code}"),
        HOOK,
    )
    .await;
    assert!(reply(&linked).starts_with("Linked"), "{}", reply(&linked));
    chat_id
}

/// Other tests' alerts may be due too: runs batches until `alert` ran.
async fn run_alerts_until(cron: &mut Browser<'_>, pool: &sqlx::PgPool, alert: &str) {
    for _ in 0..50 {
        let res = cron
            .send(Method::POST, "/api/cron/alerts", None, vec![])
            .await;
        assert_eq!(
            res.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&res.body)
        );
        let ran: bool = sqlx::query_scalar(
            "SELECT last_run_at > now() - interval '5 minutes' FROM job_alerts WHERE id = $1::uuid",
        )
        .bind(alert)
        .fetch_one(pool)
        .await
        .unwrap_or(false);
        if ran {
            return;
        }
    }
    panic!("the alert never ran");
}

#[tokio::test]
async fn alerts_belong_to_their_owner_only() {
    let Some(app) = app_with(|c| c.notify.telegram_webhook_secret = Some(HOOK.into())) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let mut b = Browser::new(&app);
    b.sign_in().await;

    // No alert until Telegram is linked: it would send nowhere.
    let company = unique("Acme");
    let unlinked = a
        .json(
            Method::POST,
            "/api/me/alerts",
            alert_body("Backend", &company, &["telegram"]),
        )
        .await;
    assert_eq!(unlinked.status, StatusCode::BAD_REQUEST);
    // Email is gone as a channel.
    link_telegram(&app, &mut a).await;
    let email = a
        .json(
            Method::POST,
            "/api/me/alerts",
            alert_body("Backend", &company, &["email"]),
        )
        .await;
    assert_eq!(email.status, StatusCode::BAD_REQUEST);

    let created = a
        .json(
            Method::POST,
            "/api/me/alerts",
            alert_body("Backend", &company, &["telegram"]),
        )
        .await;
    assert_eq!(
        created.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&created.body)
    );
    let id = created.json()["id"].as_str().unwrap().to_owned();
    assert_eq!(created.json()["filters"]["restriction"], "hide");
    let bad = a
        .json(
            Method::POST,
            "/api/me/alerts",
            json!({ "filters": { "level": "senior" } }),
        )
        .await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);

    // B can't see, change, preview or delete A's alert.
    assert_eq!(b.get("/api/me/alerts").await.json()["alerts"], json!([]));
    let path = format!("/api/me/alerts/{id}");
    let stolen = b
        .json(
            Method::PUT,
            &path,
            alert_body("Mine now", "Other", &["telegram"]),
        )
        .await;
    assert_eq!(stolen.status, StatusCode::NOT_FOUND);
    assert_eq!(
        b.get(&format!("{path}/preview")).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        b.send(Method::DELETE, &path, None, vec![]).await.status,
        StatusCode::NOT_FOUND
    );

    let mine = a.get("/api/me/alerts").await.json();
    assert_eq!(mine["alerts"][0]["name"], "Backend", "untouched by B");
    // The name and filters are stored encrypted.
    let raw: Vec<u8> = sqlx::query_scalar("SELECT spec FROM job_alerts WHERE id = $1::uuid")
        .bind(&id)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains(&company));

    let job = insert_job(&app.pool, &company, "Backend Engineer").await;
    let preview = a.get(&format!("{path}/preview")).await.json();
    assert_eq!(preview["jobs"][0]["id"], job);

    let edited = a
        .json(
            Method::PUT,
            &path,
            json!({ "name": "Renamed", "frequency": "weekly", "channels": [], "paused": true }),
        )
        .await;
    assert_eq!(edited.status, StatusCode::OK);
    assert_eq!(edited.json()["frequency"], "weekly");
    assert_eq!(
        a.send(Method::DELETE, &path, None, vec![]).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(a.get("/api/me/alerts").await.json()["alerts"], json!([]));
}

#[tokio::test]
async fn the_queue_is_private_and_an_agent_stops_at_prepared() {
    let Some(app) = app() else { return };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let job = insert_job(&app.pool, &unique("Queue Co"), "Software Engineer").await;

    let added = a
        .json(Method::POST, "/api/me/queue", json!({ "jobId": job }))
        .await;
    assert_eq!(added.status, StatusCode::CREATED);
    let item = added.json()["item"]["id"].as_str().unwrap().to_owned();
    let again = a
        .json(Method::POST, "/api/me/queue", json!({ "jobId": job }))
        .await;
    assert_eq!(again.status, StatusCode::OK, "added once");
    assert_eq!(again.json()["added"], false);

    // B sees none of it and can't change it.
    assert_eq!(b.get("/api/me/queue").await.json()["items"], json!([]));
    let path = format!("/api/me/queue/{item}");
    let res = b
        .json(Method::PATCH, &path, json!({ "status": "skipped" }))
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(
        b.send(Method::DELETE, &path, None, vec![]).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        b.get(&format!("{path}/events")).await.json()["events"],
        json!([])
    );

    // An agent token for A, one for B, and A's extension token.
    let token = |res: Res| res.json()["token"].as_str().unwrap().to_owned();
    let agent_a = token(
        a.json(Method::POST, "/api/me/agent-tokens", json!({}))
            .await,
    );
    let agent_b = token(
        b.json(Method::POST, "/api/me/agent-tokens", json!({}))
            .await,
    );
    let ext_a = token(a.json(Method::POST, "/api/me/tokens", json!({})).await);
    let bearer = |t: &str| {
        let mut x = Browser::new(&app);
        x.bearer = Some(t.to_owned());
        x.csrf = false;
        x
    };
    let mut agent = bearer(&agent_a);
    let mut other_agent = bearer(&agent_b);
    let mut ext = bearer(&ext_a);

    let listed = agent.get("/api/agent/queue").await;
    assert_eq!(listed.status, StatusCode::OK);
    assert_eq!(listed.json()["items"][0]["id"], item.as_str());
    assert_eq!(
        other_agent.get("/api/agent/queue").await.json()["items"],
        json!([])
    );
    let agent_path = format!("/api/agent/queue/{item}");
    let res = other_agent
        .json(Method::POST, &agent_path, json!({ "status": "prepared" }))
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND, "another user's item");

    // Tokens stay in their lane.
    assert_eq!(
        agent.get("/api/autofill/profile").await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        ext.get("/api/agent/queue").await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        ext.get("/api/autofill/queue").await.json()["items"][0]["id"],
        item.as_str()
    );

    let prepared = agent
        .json(
            Method::POST,
            &agent_path,
            json!({ "status": "prepared", "note": "Filled the form; cover letter attached." }),
        )
        .await;
    assert_eq!(prepared.status, StatusCode::OK);
    assert_eq!(prepared.json()["status"], "prepared");
    assert_eq!(
        prepared.json()["note"],
        "Filled the form; cover letter attached."
    );
    for status in ["submitted_by_you", "skipped"] {
        let res = agent
            .json(Method::POST, &agent_path, json!({ "status": status }))
            .await;
        assert_eq!(
            res.status,
            StatusCode::FORBIDDEN,
            "agent can't set {status}"
        );
    }

    // Only the user submits. After that the agent can't touch it.
    let done = a
        .json(
            Method::PATCH,
            &path,
            json!({ "status": "submitted_by_you" }),
        )
        .await;
    assert_eq!(done.json()["status"], "submitted_by_you");
    let res = agent
        .json(Method::POST, &agent_path, json!({ "status": "prepared" }))
        .await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);

    // Every step is in the log, refusals included.
    let events = a.get(&format!("{path}/events")).await.json()["events"].clone();
    let actions: Vec<String> = events
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            format!(
                "{}:{}",
                e["actor"].as_str().unwrap(),
                e["action"].as_str().unwrap()
            )
        })
        .collect();
    for want in ["you:add", "agent:status", "agent:refused", "you:status"] {
        assert!(actions.contains(&want.to_owned()), "{want} in {actions:?}");
    }
    assert_eq!(
        a.send(Method::DELETE, &path, None, vec![]).await.status,
        StatusCode::NO_CONTENT
    );
}

fn bearer_browser<'a>(app: &'a TestApp, token: &str) -> Browser<'a> {
    let mut b = Browser::new(app);
    b.bearer = Some(token.to_owned());
    b.csrf = false;
    b
}

async fn agent_token(b: &mut Browser<'_>) -> String {
    let res = b
        .json(Method::POST, "/api/me/agent-tokens", json!({}))
        .await;
    assert_eq!(res.status, StatusCode::CREATED);
    res.json()["token"].as_str().unwrap().to_owned()
}

/// The agent's application for the Queue page, as the extension writes it.
fn agent_summary() -> Value {
    json!({
        "version": 1,
        "fields": [
            { "label": "First name", "type": "text", "n": 0, "page": 0, "value": "Jane", "group": "filled", "required": true },
            { "label": "Why us?", "type": "textarea", "n": 0, "page": 1, "value": "AI words.", "group": "drafted", "required": true },
        ],
        "agreements": [],
        "missing": [],
        "pages": 2,
        // Whoever sends it, the server says who filled it.
        "filledBy": "extension",
    })
}

#[tokio::test]
async fn idle_agents_ask_at_shared_slots_and_the_queue_says_when_the_agent_last_checked() {
    let Some(app) = app_with(|c| c.agent_poll_slot_minutes = 30) else {
        return;
    };
    let parse = |v: &Value| {
        time::OffsetDateTime::parse(
            v.as_str().unwrap_or_default(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap_or_else(|_| panic!("a time: {v}"))
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    // No agent has asked yet.
    let queue = web.get("/api/me/queue").await.json();
    assert!(queue["agent"]["seenAt"].is_null(), "{queue}");
    assert_eq!(queue["agent"]["slotMinutes"], 30);

    let token = agent_token(&mut web).await;
    let mut agent = bearer_browser(&app, &token);
    let before = time::OffsetDateTime::now_utc();
    let listed = agent.get("/api/agent/queue").await.json();
    let next = parse(&listed["nextPollAt"]);
    assert_eq!(
        next.unix_timestamp() % (30 * 60),
        0,
        "on a shared slot: {listed}"
    );
    assert!(next > before && next - before <= time::Duration::minutes(30));
    let after = listed["pollAfterSec"].as_i64().unwrap();
    assert!((0..=30 * 60).contains(&after), "{after}");
    assert_eq!(listed["pollSlotMinutes"], 30);

    // The Queue page now knows the agent is up, and when it looks next.
    let queue = web.get("/api/me/queue").await.json();
    let seen = parse(&queue["agent"]["seenAt"]);
    assert!(time::OffsetDateTime::now_utc() - seen < time::Duration::minutes(1));
    assert_eq!(
        parse(&queue["agent"]["nextPollAt"]).unix_timestamp() % (30 * 60),
        0
    );

    // Another user's queue says nothing about this agent.
    let mut other = Browser::new(&app);
    other.sign_in().await;
    assert!(other.get("/api/me/queue").await.json()["agent"]["seenAt"].is_null());
}

#[tokio::test]
async fn the_agent_sends_only_the_application_you_approved_with_your_changes() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let token = agent_token(&mut web).await;
    let mut agent = bearer_browser(&app, &token);
    let job = insert_job(&app.pool, &unique("Agentco"), "Engineer").await;
    let item = agent
        .json(Method::POST, "/api/agent/queue", json!({ "jobId": job }))
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let set = |status: &str| json!({ "status": status });
    let path = format!("/api/agent/queue/{item}");

    // Nothing is sent without your approval: no submit of any kind.
    for status in ["submitted_by_agent", "submitted", "submitting", "approved"] {
        let res = agent.json(Method::POST, &path, set(status)).await;
        assert_eq!(res.status, StatusCode::FORBIDDEN, "{status}");
    }

    // Filled: the whole application waits for you.
    let put = agent
        .json(
            Method::PUT,
            &format!("{path}/summary"),
            json!({ "summary": agent_summary() }),
        )
        .await;
    assert_eq!(
        put.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&put.body)
    );
    assert_eq!(put.json()["status"], "prepared");
    assert_eq!(put.json()["hasSummary"], true);
    let shown = web
        .get(&format!("/api/me/queue/{item}/summary"))
        .await
        .json();
    assert_eq!(
        shown["summary"]["filledBy"], "agent",
        "the server stamps who filled it"
    );
    let sha = shown["summarySha"].as_str().unwrap().to_owned();
    // Not approved yet: the extension can't read it to send, the agent can't send.
    let approved_path = format!("/api/autofill/queue/{item}/approved");
    assert_eq!(ext.get(&approved_path).await.status, StatusCode::CONFLICT);
    assert_eq!(
        agent
            .json(Method::POST, &path, set("submitting"))
            .await
            .status,
        StatusCode::FORBIDDEN
    );

    // You change the AI's answer and press Submit.
    let edit = json!({ "label": "Why us?", "type": "textarea", "n": 0, "page": 1, "value": "My own words." });
    let stale = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": "0".repeat(64), "edits": [edit.clone()] }),
        )
        .await;
    assert_eq!(stale.status, StatusCode::CONFLICT, "only the one you read");
    let wrong = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": sha, "edits": [{ "label": "Not on it", "type": "text", "value": "x" }] }),
        )
        .await;
    assert_eq!(wrong.status, StatusCode::BAD_REQUEST);
    let ok = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": sha, "edits": [edit] }),
        )
        .await;
    assert_eq!(
        ok.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&ok.body)
    );
    assert_eq!(ok.json()["status"], "approved");

    // The agent sees it to send; the extension in its browser reads exactly
    // what you approved, your change in it.
    let listed = agent.get("/api/agent/queue").await.json();
    assert!(
        listed["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["id"] == item.as_str() && i["status"] == "approved")
    );
    let got = ext.get(&approved_path).await;
    assert_eq!(got.status, StatusCode::OK);
    assert_eq!(got.json()["summary"]["fields"][1]["value"], "My own words.");
    assert_eq!(got.json()["summary"]["fields"][1]["edited"], true);
    assert_eq!(got.json()["summary"]["fields"][0]["value"], "Jane");
    // The agent's own token can't read it; nor can a stranger's extension.
    assert_ne!(agent.get(&approved_path).await.status, StatusCode::OK);
    let (_, mut other_ext) = auto_user(&app).await;
    assert_eq!(
        other_ext.get(&approved_path).await.status,
        StatusCode::NOT_FOUND
    );
    // It can't be refilled behind your back once approved.
    let again = agent
        .json(
            Method::PUT,
            &format!("{path}/summary"),
            json!({ "summary": agent_summary() }),
        )
        .await;
    assert_eq!(again.status, StatusCode::CONFLICT);

    // Sending, then sent.
    assert_eq!(
        agent
            .json(Method::POST, &path, set("submitted"))
            .await
            .status,
        StatusCode::FORBIDDEN,
        "sending comes first"
    );
    assert_eq!(
        agent
            .json(Method::POST, &path, set("submitting"))
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(status_of(&app.pool, &item).await, "submitting");
    let sent = agent.json(Method::POST, &path, set("submitted")).await;
    assert_eq!(
        sent.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&sent.body)
    );
    assert_eq!(status_of(&app.pool, &item).await, "submitted");
}

#[tokio::test]
async fn a_send_needs_the_approval_of_the_application_it_holds() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let token = agent_token(&mut web).await;
    let mut agent = bearer_browser(&app, &token);
    let job = insert_job(&app.pool, &unique("Shaco"), "Engineer").await;
    let item = agent
        .json(Method::POST, "/api/agent/queue", json!({ "jobId": job }))
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let path = format!("/api/agent/queue/{item}");
    agent
        .json(
            Method::PUT,
            &format!("{path}/summary"),
            json!({ "summary": agent_summary() }),
        )
        .await;
    let sha = web
        .get(&format!("/api/me/queue/{item}/summary"))
        .await
        .json()["summarySha"]
        .as_str()
        .unwrap()
        .to_owned();
    web.json(
        Method::POST,
        &format!("/api/me/queue/{item}/approve"),
        json!({ "summarySha": sha }),
    )
    .await;
    agent
        .json(Method::POST, &path, json!({ "status": "submitting" }))
        .await;
    // The stored application changed after the approval (it can't through
    // the API; this is the server's last check).
    sqlx::query("UPDATE apply_queue SET summary_sha = 'changed' WHERE id = $1::uuid")
        .bind(&item)
        .execute(&app.pool)
        .await
        .unwrap();
    let res = agent
        .json(Method::POST, &path, json!({ "status": "submitted" }))
        .await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    // It goes back to you instead.
    let back = agent
        .json(
            Method::POST,
            &path,
            json!({ "status": "needs_you", "note": "Not sent." }),
        )
        .await;
    assert_eq!(back.status, StatusCode::OK);
}

#[tokio::test]
async fn the_alert_run_sends_new_jobs_once() {
    let (outbox_url, outbox) = fake_outbox().await;
    let Some(app) = app_with(|c| {
        c.cron_secret = Some(CRON.into());
        c.notify.telegram_bot_token = Some("123:test".into());
        c.notify.telegram_base = outbox_url.clone();
        c.notify.telegram_webhook_secret = Some(HOOK.into());
    }) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let chat_id = link_telegram(&app, &mut a).await;

    let company = unique("Alertco");
    let created = a
        .json(
            Method::POST,
            "/api/me/alerts",
            alert_body("Backend", &company, &["telegram"]),
        )
        .await;
    let alert = created.json()["id"].as_str().unwrap().to_owned();
    let first = insert_job(&app.pool, &company, "Backend Engineer").await;
    let second = insert_job(&app.pool, &company, "Platform Engineer").await;

    let mut cron = Browser::new(&app);
    cron.csrf = false;
    assert_eq!(
        cron.send(Method::POST, "/api/cron/alerts", None, vec![])
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    cron.bearer = Some(CRON.into());
    run_alerts_until(&mut cron, &app.pool, &alert).await;

    let chat_key = chat_id.to_string();
    let mine = |outbox: &Outbox| -> Vec<String> {
        outbox
            .lock()
            .unwrap()
            .iter()
            .filter(|(p, v)| p == "/bot123:test/sendMessage" && v["chat_id"] == chat_key.as_str())
            .map(|(_, v)| v["text"].as_str().unwrap_or("").to_owned())
            .collect()
    };
    let chats = mine(&outbox);
    assert_eq!(chats.len(), 1, "one Telegram message");
    assert!(chats[0].contains(&format!("#{first}")) && chats[0].contains(&format!("#{second}")));
    assert!(chats[0].contains("Backend Engineer") && chats[0].contains("Platform Engineer"));

    // Next run: only the job that's new since.
    sqlx::query(
        "UPDATE job_alerts SET last_run_at = now() - interval '1 hour' WHERE id = $1::uuid",
    )
    .bind(&alert)
    .execute(&app.pool)
    .await
    .unwrap();
    insert_job(&app.pool, &company, "Data Engineer").await;
    run_alerts_until(&mut cron, &app.pool, &alert).await;
    let chats = mine(&outbox);
    assert_eq!(chats.len(), 2);
    assert!(chats[1].contains("Data Engineer") && !chats[1].contains("Backend Engineer"));

    assert_eq!(
        a.send(
            Method::DELETE,
            &format!("/api/me/alerts/{alert}"),
            None,
            vec![]
        )
        .await
        .status,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn telegram_links_one_account_per_chat_and_answers_commands() {
    let Some(app) = app_with(|c| {
        c.notify.telegram_webhook_secret = Some(HOOK.into());
        c.notify.telegram_bot_username = Some("JobBoardTestBot".into());
    }) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let company = unique("Chatco");

    let mut hook = Browser::new(&app);
    hook.csrf = false;
    let chat_a = new_chat_id();
    let chat_b = new_chat_id();

    let wrong = say(
        &mut hook,
        chat_a,
        "private",
        "/jobs",
        "wrong-secret-0123456789",
    )
    .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    let res = say(&mut hook, chat_a, "private", "/jobs", HOOK).await;
    assert!(reply(&res).contains("isn’t linked"), "{}", reply(&res));

    let code_a = a
        .json(Method::POST, "/api/me/chat/telegram", json!({}))
        .await;
    assert_eq!(code_a.status, StatusCode::CREATED);
    let link = code_a.json()["link"].as_str().unwrap().to_owned();
    assert!(link.starts_with("https://t.me/JobBoardTestBot?start="));
    let code_a = code_a.json()["code"].as_str().unwrap().to_owned();
    // A group chat is ignored, even with a valid code.
    let group = say(
        &mut hook,
        chat_a,
        "group",
        &format!("/start {code_a}"),
        HOOK,
    )
    .await;
    assert_eq!(group.json(), json!({}));
    let lowered = code_a.to_lowercase();
    let res = say(
        &mut hook,
        chat_a,
        "private",
        &format!("/start {lowered}"),
        HOOK,
    )
    .await;
    assert!(reply(&res).starts_with("Linked"), "{}", reply(&res));
    assert_eq!(res.json()["parse_mode"], "HTML");
    assert_eq!(
        res.json()["reply_markup"]["keyboard"][0][0]["text"],
        "🔎 New jobs",
        "linking shows the menu"
    );
    assert_eq!(
        a.get("/api/me/chat").await.json()["telegram"]["linked"],
        true
    );
    let reused = say(
        &mut hook,
        chat_b,
        "private",
        &format!("/start {code_a}"),
        HOOK,
    )
    .await;
    assert!(reply(&reused).contains("didn’t work"), "a code works once");

    let code_b = b
        .json(Method::POST, "/api/me/chat/telegram", json!({}))
        .await;
    let code_b = code_b.json()["code"].as_str().unwrap().to_owned();
    say(
        &mut hook,
        chat_b,
        "private",
        &format!("/link {code_b}"),
        HOOK,
    )
    .await;

    let alerts = [
        (&mut a, "A's alert", company.as_str()),
        (&mut b, "B's alert", "Other"),
    ];
    for (who, name, company) in alerts {
        let made = who
            .json(
                Method::POST,
                "/api/me/alerts",
                alert_body(name, company, &["telegram"]),
            )
            .await;
        assert_eq!(made.status, StatusCode::CREATED);
    }

    // Each chat sees its own account only.
    let alerts_a = reply(&say(&mut hook, chat_a, "private", "/alerts", HOOK).await);
    assert!(
        alerts_a.contains("A's alert") && !alerts_a.contains("B's alert"),
        "{alerts_a}"
    );
    let alerts_b = reply(&say(&mut hook, chat_b, "private", "/alerts", HOOK).await);
    assert!(
        alerts_b.contains("B's alert") && !alerts_b.contains("A's alert"),
        "{alerts_b}"
    );

    let job = insert_job(&app.pool, &company, "Backend Engineer").await;
    let jobs_res = say(&mut hook, chat_a, "private", "🔎 New jobs", HOOK).await;
    let jobs = reply(&jobs_res);
    assert!(
        jobs.contains(&format!("#{job}")),
        "the menu button lists jobs: {jobs}"
    );
    assert!(jobs.contains("<b>"), "jobs are formatted: {jobs}");
    let buttons = jobs_res.json()["reply_markup"]["inline_keyboard"].to_string();
    assert!(
        buttons.contains(&format!("\"queue:{job}\"")),
        "each job has a Queue button: {buttons}"
    );
    let queued = reply(
        &say(
            &mut hook,
            chat_a,
            "private",
            &format!("/apply #{job}"),
            HOOK,
        )
        .await,
    );
    assert!(queued.starts_with("Added to your apply queue"), "{queued}");
    let items = a.get("/api/me/queue").await.json()["items"].clone();
    assert_eq!(items[0]["jobId"], job);
    assert_eq!(items[0]["addedVia"], "telegram");
    assert_eq!(b.get("/api/me/queue").await.json()["items"], json!([]));

    // Tapping "Queue" does what /apply does, and answers with a notice.
    let tapped = tap(&mut hook, chat_a, "private", &format!("queue:{job}")).await;
    assert_eq!(tapped.json()["method"], "answerCallbackQuery");
    assert_eq!(tapped.json()["callback_query_id"], "tap-1");
    let notice = tapped.json()["text"].as_str().unwrap_or("").to_owned();
    assert!(
        notice.starts_with("Already in your apply queue"),
        "{notice}"
    );
    // A tap from another, unlinked chat adds nothing to anyone's queue.
    let stranger = tap(&mut hook, new_chat_id(), "private", &format!("queue:{job}")).await;
    let notice = stranger.json()["text"].as_str().unwrap_or("").to_owned();
    assert!(notice.contains("isn’t linked"), "{notice}");
    assert_eq!(
        a.get("/api/me/queue").await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let paused = reply(&say(&mut hook, chat_a, "private", "/pause", HOOK).await);
    assert!(paused.starts_with("Paused 1"), "{paused}");
    assert_eq!(
        a.get("/api/me/alerts").await.json()["alerts"][0]["paused"],
        true
    );
    assert_eq!(
        b.get("/api/me/alerts").await.json()["alerts"][0]["paused"],
        false
    );

    assert_eq!(
        a.send(Method::DELETE, "/api/me/chat/telegram", None, vec![])
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    let res = say(&mut hook, chat_a, "private", "/jobs", HOOK).await;
    assert!(reply(&res).contains("isn’t linked"));
    let res = say(&mut hook, chat_b, "private", "/alerts", HOOK).await;
    assert!(reply(&res).contains("B's alert"), "B is still linked");
    let res = say(&mut hook, chat_b, "private", "/unlink", HOOK).await;
    assert!(reply(&res).contains("disconnected"), "{}", reply(&res));
    assert_eq!(
        res.json()["reply_markup"]["remove_keyboard"],
        true,
        "unlinking hides the menu"
    );

    // Leave no due alerts behind for the next run of the alert-run test.
    for who in [&mut a, &mut b] {
        let alerts = who.get("/api/me/alerts").await.json()["alerts"].clone();
        for alert in alerts.as_array().unwrap() {
            let path = format!("/api/me/alerts/{}", alert["id"].as_str().unwrap());
            who.send(Method::DELETE, &path, None, vec![]).await;
        }
    }
}

// The apply agent and Telegram: questions, answers, notes, paging, search
// (migrations/016_agent_questions.sql)

/// The JSON of a 200 answer; the body in the message otherwise.
fn ok_json(res: &Res) -> Value {
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    res.json()
}

/// The messages the fake Telegram was asked to send to `chat`.
fn sent_to(outbox: &Outbox, chat: i64) -> Vec<Value> {
    let chat = chat.to_string();
    outbox
        .lock()
        .unwrap()
        .iter()
        .filter(|(p, v)| p.ends_with("/sendMessage") && v["chat_id"] == chat.as_str())
        .map(|(_, v)| v.clone())
        .collect()
}

#[tokio::test]
async fn an_agents_questions_are_answered_in_telegram_and_go_back_to_the_agent() {
    let (outbox_url, outbox) = fake_outbox().await;
    let Some(app) = app_with(|c| {
        c.notify.telegram_bot_token = Some("123:test".into());
        c.notify.telegram_base = outbox_url.clone();
        c.notify.telegram_webhook_secret = Some(HOOK.into());
        c.notify.site_url = "https://board.example".into();
    }) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let chat_id = link_telegram(&app, &mut a).await;
    let token = agent_token(&mut a).await;
    let mut agent = bearer_browser(&app, &token);
    let mut hook = Browser::new(&app);
    hook.csrf = false;

    let company = unique("Askco");
    let job = insert_job(&app.pool, &company, "Backend Engineer").await;
    let added = agent
        .json(Method::POST, "/api/agent/queue", json!({ "jobId": job }))
        .await;
    let item = added.json()["item"]["id"].as_str().unwrap().to_owned();
    let path = format!("/api/agent/queue/{item}");

    // Twelve questions: ten are kept, each on one line.
    let mut questions: Vec<Value> = (0..12)
        .map(|n| json!({ "label": format!("Optional question {n}?"), "required": false }))
        .collect();
    questions[0] = json!({ "label": "How did you\nhear about us?", "required": true });
    questions[1] = json!({ "label": "Earliest start date", "required": true });
    let body = json!({
        "status": "needs_you",
        "note": "Two questions I can't answer.",
        "questions": questions,
    });
    let stuck = ok_json(&agent.json(Method::POST, &path, body).await);
    let asked = stuck["questions"].as_array().unwrap().clone();
    assert_eq!(asked.len(), 10, "at most ten");
    assert_eq!(asked[0]["label"], "How did you hear about us?");
    assert_eq!(asked[0]["required"], true);
    assert_eq!(asked[0]["answered"], false);
    let listed = agent.get("/api/agent/queue").await.json();
    assert_eq!(listed["items"][0]["questions"], stuck["questions"]);
    let mine = a.get("/api/me/queue").await.json();
    assert_eq!(
        mine["items"][0]["questions"][1]["label"],
        "Earliest start date"
    );

    // The chat hears about it, with an Answer button per question.
    let sent = sent_to(&outbox, chat_id);
    assert_eq!(sent.len(), 1, "one message for needs_you");
    let text = sent[0]["text"].as_str().unwrap();
    assert!(text.contains("needs you"), "{text}");
    assert!(text.contains("How did you hear about us?"), "{text}");
    assert!(text.contains("Two questions I can"), "the note: {text}");
    let simple = Uuid::parse_str(&item).unwrap().simple().to_string();
    let buttons = sent[0]["reply_markup"].to_string();
    let first = format!("ans:{simple}:0");
    assert!(buttons.contains(&format!("\"{first}\"")), "{buttons}");
    assert!(buttons.contains("https://board.example/queue"), "{buttons}");

    // Only the owner's chat can answer.
    let stranger = tap(&mut hook, new_chat_id(), "private", &first).await;
    let notice = stranger.json()["text"].as_str().unwrap_or("").to_owned();
    assert!(notice.contains("isn’t linked"), "{notice}");
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let chat_b = link_telegram(&app, &mut b).await;
    let theirs = tap(&mut hook, chat_b, "private", &first).await;
    let notice = theirs.json()["text"].as_str().unwrap_or("").to_owned();
    assert!(notice.contains("isn’t in your queue"), "{notice}");

    // Answer, then the next required question, then back to the agent.
    let prompt = tap(&mut hook, chat_id, "private", &first).await;
    assert_eq!(prompt.json()["method"], "sendMessage");
    assert!(
        reply(&prompt).starts_with("Reply with your answer to"),
        "{}",
        reply(&prompt)
    );
    assert!(reply(&prompt).contains("How did you hear about us?"));
    let res = say(&mut hook, chat_id, "private", "A friend", HOOK).await;
    let next = reply(&res);
    assert!(next.starts_with("Saved to your answers"), "{next}");
    assert!(next.contains("Earliest start date"), "{next}");
    let res = say(&mut hook, chat_id, "private", "In two weeks", HOOK).await;
    let done = reply(&res);
    assert!(done.contains("is answered"), "{done}");

    let mine = a.get("/api/me/queue").await.json();
    let row = &mine["items"][0];
    assert_eq!(row["status"], "queued", "back to the agent");
    assert_eq!(row["note"], "Answered in Telegram");
    assert_eq!(row["questions"], json!([]), "cleared once it moved on");
    let bank = a.get("/api/me/answers").await.json().to_string();
    assert!(
        bank.contains("A friend") && bank.contains("In two weeks"),
        "{bank}"
    );
    let log = format!("/api/me/queue/{item}/events");
    let events = a.get(&log).await.json().to_string();
    assert!(events.contains("\"telegram\""), "{events}");

    // Nothing pending any more, and the item no longer needs the user.
    let skip = tap(&mut hook, chat_id, "private", "skip").await;
    assert_eq!(skip.json()["text"], "Nothing to skip.");
    let res = say(&mut hook, chat_id, "private", "Hello", HOOK).await;
    assert!(reply(&res).starts_with("Use the buttons below"));

    // A quiet move sends nothing; a prepared one says so, without questions.
    let quiet = json!({ "status": "prepared", "quiet": true });
    ok_json(&agent.json(Method::POST, &path, quiet).await);
    assert_eq!(
        sent_to(&outbox, chat_id).len(),
        1,
        "a quiet move sends nothing"
    );
    let body = json!({ "status": "prepared", "note": "Ready to submit." });
    ok_json(&agent.json(Method::POST, &path, body).await);
    let sent = sent_to(&outbox, chat_id);
    assert_eq!(sent.len(), 2);
    let text = sent[1]["text"].as_str().unwrap();
    assert!(text.contains("waiting for your approval"), "{text}");
    assert!(!text.contains("Questions"), "{text}");
    let late = tap(&mut hook, chat_id, "private", &first).await;
    let notice = late.json()["text"].as_str().unwrap_or("").to_owned();
    assert!(notice.contains("doesn’t need you"), "{notice}");
}

#[tokio::test]
async fn agent_notes_go_to_the_linked_chat_twenty_a_day() {
    let (outbox_url, outbox) = fake_outbox().await;
    let Some(app) = app_with(|c| {
        c.notify.telegram_bot_token = Some("123:test".into());
        c.notify.telegram_base = outbox_url.clone();
        c.notify.telegram_webhook_secret = Some(HOOK.into());
        c.notify.site_url = "https://board.example".into();
    }) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let token = agent_token(&mut a).await;
    let mut agent = bearer_browser(&app, &token);
    let url = "/api/agent/notify";
    let note = |text: &str| json!({ "text": text });

    // No chat yet: not sent, and not an error.
    let res = agent.json(Method::POST, url, note("Hi")).await;
    assert_eq!(ok_json(&res)["sent"], false, "no chat linked");
    let res = agent.json(Method::POST, url, note("   ")).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let mut nobody = Browser::new(&app);
    nobody.csrf = false;
    let res = nobody.json(Method::POST, url, note("Hi")).await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);

    let chat_id = link_telegram(&app, &mut a).await;
    let long = format!("<b>The extension</b> stopped. {}", "x".repeat(900));
    let res = agent.json(Method::POST, url, note(&long)).await;
    assert_eq!(ok_json(&res)["sent"], true);
    let sent = sent_to(&outbox, chat_id);
    assert_eq!(sent.len(), 1);
    let text = sent[0]["text"].as_str().unwrap();
    assert!(
        text.starts_with("🤖 <b>Apply agent</b>\n&lt;b&gt;The extension"),
        "{text}"
    );
    assert!(text.chars().count() < 700, "cut to 600 characters");
    assert_eq!(sent[0]["parse_mode"], "HTML");
    let queue = &sent[0]["reply_markup"]["inline_keyboard"][0][0];
    assert_eq!(queue["url"], "https://board.example/queue");

    // 20 a day, the one before the chat was linked included.
    let mut accepted = 2;
    loop {
        let res = agent.json(Method::POST, url, note("Again")).await;
        if res.status == StatusCode::TOO_MANY_REQUESTS {
            break;
        }
        assert_eq!(res.status, StatusCode::OK);
        accepted += 1;
        assert!(accepted <= 20, "at most 20 a day");
    }
    assert_eq!(accepted, 20);

    // A server without a bot says so instead of failing.
    let Some(plain) = self::app() else { return };
    let mut c = Browser::new(&plain);
    c.sign_in().await;
    let token = agent_token(&mut c).await;
    let mut agent = bearer_browser(&plain, &token);
    let res = agent.json(Method::POST, url, note("Hi")).await;
    assert_eq!(ok_json(&res)["sent"], false);
}

#[tokio::test]
async fn telegram_pages_jobs_and_searches_the_whole_board() {
    let Some(app) = app_with(|c| c.notify.telegram_webhook_secret = Some(HOOK.into())) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let chat_id = link_telegram(&app, &mut a).await;
    let mut hook = Browser::new(&app);
    hook.csrf = false;

    // A word no other test's jobs have, on ten jobs.
    let tag = format!("zq{}", &Uuid::new_v4().simple().to_string()[..12]);
    let company = format!("Pageco {tag}");
    let mut ids = Vec::new();
    for n in 0..10 {
        let id = insert_job(&app.pool, &company, &format!("Search Engineer {n}")).await;
        ids.push(id);
    }
    let newest: Vec<i32> = ids.iter().rev().copied().collect();
    let top = format!("#{}\n", newest[0]);
    let ninth = format!("#{}\n", newest[8]);
    let last = format!("#{}\n", newest[9]);

    // Eight a page, then "More ▶".
    let search = format!("/search {tag}");
    let res = say(&mut hook, chat_id, "private", &search, HOOK).await;
    let first = reply(&res);
    for id in &newest[..8] {
        assert!(first.contains(&format!("#{id}\n")), "{first}");
    }
    assert!(!first.contains(&ninth), "eight a page");
    let more = res.json()["reply_markup"]["inline_keyboard"].to_string();
    let next = format!("find:8:{tag}");
    assert!(more.contains(&format!("\"{next}\"")), "{more}");
    let page = tap(&mut hook, chat_id, "private", &next).await;
    assert_eq!(page.json()["method"], "sendMessage");
    let second = reply(&page);
    assert!(second.contains(&ninth), "{second}");
    assert!(second.contains(&last), "{second}");
    assert!(!second.contains(&top), "{second}");
    let buttons = page.json()["reply_markup"].to_string();
    assert!(!buttons.contains("find:"), "no More: {buttons}");

    // "/search" alone asks for the words; the next message is the search.
    let res = say(&mut hook, chat_id, "private", "/search", HOOK).await;
    assert!(reply(&res).starts_with("What are you looking for?"));
    let res = say(&mut hook, chat_id, "private", &tag, HOOK).await;
    assert!(reply(&res).contains(&top), "the next message searches");

    // /jobs pages the same way, through the user's alerts.
    let body = alert_body("Paging", &company, &[]);
    let made = a.json(Method::POST, "/api/me/alerts", body).await;
    assert_eq!(made.status, StatusCode::CREATED);
    let res = say(&mut hook, chat_id, "private", "/jobs", HOOK).await;
    let first = reply(&res);
    assert!(first.contains(&top), "{first}");
    assert!(!first.contains(&ninth), "{first}");
    let more = res.json()["reply_markup"].to_string();
    assert!(more.contains("\"jobs:8\""), "{more}");
    let page = tap(&mut hook, chat_id, "private", "jobs:8").await;
    let second = reply(&page);
    assert!(second.contains(&last), "{second}");
    assert!(!second.contains(&top), "{second}");

    // The queue, from its menu button.
    let res = say(&mut hook, chat_id, "private", "/queue", HOOK).await;
    let queue = reply(&res);
    assert!(queue.contains("queue is empty"), "{queue}");
    let data = format!("queue:{}", newest[0]);
    let res = tap(&mut hook, chat_id, "private", &data).await;
    assert_eq!(res.json()["method"], "answerCallbackQuery");
    let res = say(&mut hook, chat_id, "private", "📋 My queue", HOOK).await;
    let queue = reply(&res);
    assert!(queue.contains("waiting for the apply agent"), "{queue}");
}

// ---------------------------------------------------------------------------
// Gmail connector: the whole OAuth code + PKCE + OIDC flow against a fake
// Google (token, revoke and Gmail endpoints).

#[derive(Default)]
struct FakeGoogle {
    /// From the consent URL the server built.
    challenge: String,
    nonce: String,
    /// What the token endpoint grants.
    scope: String,
    /// The refresh grant is still good.
    refresh_ok: bool,
    /// Gmail refuses the first access token (it "expired").
    refuse_first_token: bool,
    revoked: Vec<String>,
    exchanges: usize,
    /// Which Google account the next code exchange signs in: 0 is
    /// pat@gmail.example (`rt-1`, `at-1`); n is `pat{n}@gmail.example`
    /// (`rt-x{n}`, `at-x{n}`).
    account: usize,
    /// Refresh tokens Google no longer honours (removed at Google).
    dead: Vec<String>,
    /// Account 0's inbox.
    messages: Vec<Value>,
    /// The inbox of every other account.
    messages_b: Vec<Value>,
}

type Fake = std::sync::Arc<std::sync::Mutex<FakeGoogle>>;

fn b64url(s: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s)
}

fn gmail_message(id: &str, from: &str, minutes_ago: i64, mime: &str, body: &str) -> Value {
    let at = (time::OffsetDateTime::now_utc().unix_timestamp() - minutes_ago * 60) * 1000;
    json!({
        "id": id,
        "internalDate": at.to_string(),
        "payload": {
            "mimeType": mime,
            "headers": [{"name": "From", "value": from}],
            "body": {"data": b64url(body)},
        }
    })
}

async fn fake_google() -> (accounts::gmail::Endpoints, Fake) {
    use axum::extract::{Path, State};
    use axum::routing::{get, post};
    use std::collections::HashMap;

    let fake: Fake = Default::default();
    {
        let mut f = fake.lock().unwrap();
        f.scope = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly".into();
        f.refresh_ok = true;
    }
    async fn token(
        State(fake): State<Fake>,
        axum::Form(form): axum::Form<HashMap<String, String>>,
    ) -> axum::response::Response {
        use axum::response::IntoResponse;
        let mut f = fake.lock().unwrap();
        let bad =
            |e: &str| (StatusCode::BAD_REQUEST, axum::Json(json!({"error": e}))).into_response();
        if form.get("client_id").map(String::as_str) != Some(TEST_CLIENT_ID)
            || form.get("client_secret").map(String::as_str) != Some("test-secret")
        {
            return bad("invalid_client");
        }
        match form.get("grant_type").map(String::as_str) {
            Some("authorization_code") => {
                let verifier = form.get("code_verifier").cloned().unwrap_or_default();
                // PKCE: the verifier must hash to the challenge Google was shown.
                if form.get("code").map(String::as_str) != Some("good-code")
                    || accounts::gmail::Pkce::challenge_of(&verifier) != f.challenge
                {
                    return bad("invalid_grant");
                }
                f.exchanges += 1;
                let n = f.account;
                let (sub, email, refresh, access) = if n == 0 {
                    (
                        "gmail-sub".to_owned(),
                        "pat@gmail.example".to_owned(),
                        "rt-1".to_owned(),
                        "at-1".to_owned(),
                    )
                } else {
                    (
                        format!("gmail-sub-{n}"),
                        format!("pat{n}@gmail.example"),
                        format!("rt-x{n}"),
                        format!("at-x{n}"),
                    )
                };
                let now = time::OffsetDateTime::now_utc().unix_timestamp();
                let id_token = sign_google_token(
                    &json!({
                        "iss": "https://accounts.google.com", "aud": TEST_CLIENT_ID, "sub": sub,
                        "email": email, "email_verified": true,
                        "iat": now, "exp": now + 600, "nonce": f.nonce,
                    }),
                    TEST_KID,
                );
                axum::Json(json!({
                    "access_token": access, "expires_in": 3599, "refresh_token": refresh,
                    "scope": f.scope, "token_type": "Bearer", "id_token": id_token,
                }))
                .into_response()
            }
            Some("refresh_token") => {
                let rt = form.get("refresh_token").cloned().unwrap_or_default();
                if !f.refresh_ok || f.dead.contains(&rt) {
                    return bad("invalid_grant");
                }
                let access = if rt == "rt-1" {
                    "at-2".to_owned()
                } else if let Some(n) = rt.strip_prefix("rt-x") {
                    format!("at-x{n}")
                } else {
                    return bad("invalid_grant");
                };
                axum::Json(json!({"access_token": access, "expires_in": 3599, "scope": f.scope}))
                    .into_response()
            }
            _ => bad("invalid_grant"),
        }
    }
    /// Which account's inbox the access token opens.
    fn mailbox(f: &FakeGoogle, headers: &HeaderMap) -> Option<usize> {
        let t = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .strip_prefix("Bearer ")?;
        if t == "at-2" || (t == "at-1" && !f.refuse_first_token) {
            return Some(0);
        }
        t.strip_prefix("at-x")?.parse().ok()
    }
    fn inbox(f: &FakeGoogle, n: usize) -> &Vec<Value> {
        if n == 0 { &f.messages } else { &f.messages_b }
    }
    let app = axum::Router::new()
        .route("/token", post(token))
        .route(
            "/revoke",
            post(
                |State(fake): State<Fake>,
                 axum::Form(form): axum::Form<HashMap<String, String>>| async move {
                    fake.lock()
                        .unwrap()
                        .revoked
                        .push(form.get("token").cloned().unwrap_or_default());
                    StatusCode::OK
                },
            ),
        )
        .route(
            "/gmail/messages",
            get(|State(fake): State<Fake>, headers: HeaderMap| async move {
                let f = fake.lock().unwrap();
                let Some(n) = mailbox(&f, &headers) else {
                    return Err(StatusCode::UNAUTHORIZED);
                };
                let ids: Vec<Value> = inbox(&f, n)
                    .iter()
                    .map(|m| json!({"id": m["id"]}))
                    .collect();
                Ok(axum::Json(json!({ "messages": ids })))
            }),
        )
        .route(
            "/gmail/messages/{id}",
            get(
                |State(fake): State<Fake>, headers: HeaderMap, Path(id): Path<String>| async move {
                    let f = fake.lock().unwrap();
                    let Some(n) = mailbox(&f, &headers) else {
                        return Err(StatusCode::UNAUTHORIZED);
                    };
                    inbox(&f, n)
                        .iter()
                        .find(|m| m["id"] == id.as_str())
                        .cloned()
                        .map(axum::Json)
                        .ok_or(StatusCode::NOT_FOUND)
                },
            ),
        )
        .with_state(fake.clone());
    let base = serve(app).await;
    let endpoints = accounts::gmail::Endpoints {
        authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
        token: format!("{base}/token"),
        revoke: format!("{base}/revoke"),
        gmail: format!("{base}/gmail"),
    };
    (endpoints, fake)
}

fn gmail_app(endpoints: accounts::gmail::Endpoints) -> Option<TestApp> {
    app_built(
        |_| {},
        |state| {
            state.with_gmail(
                accounts::gmail::GmailClient::new(
                    TEST_CLIENT_ID,
                    "test-secret",
                    "http://localhost/api/connectors/gmail/callback",
                    endpoints,
                ),
                test_verifier(),
            )
        },
    )
}

/// Starts a connect; returns the consent URL's query, and tells the fake
/// Google the challenge and nonce it was shown.
async fn start_gmail(
    b: &mut Browser<'_>,
    fake: &Fake,
) -> std::collections::HashMap<String, String> {
    let res = b
        .json(Method::POST, "/api/me/connectors/gmail/start", json!({}))
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let cookie = res
        .cookies()
        .into_iter()
        .find(|c| c.starts_with("jb_gmail="))
        .expect("flow cookie");
    assert!(
        cookie.contains("HttpOnly")
            && cookie.contains("SameSite=Lax")
            && cookie.contains("Max-Age=600")
    );
    let url = url::Url::parse(res.json()["url"].as_str().unwrap()).unwrap();
    let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(q["response_type"], "code");
    assert_eq!(q["code_challenge_method"], "S256");
    assert!(!q.contains_key("code_verifier") && !url.as_str().contains("test-secret"));
    let mut f = fake.lock().unwrap();
    f.challenge = q["code_challenge"].clone();
    f.nonce = q["nonce"].clone();
    q
}

async fn callback(b: &mut Browser<'_>, query: &str) -> String {
    let res = b
        .get(&format!("/api/connectors/gmail/callback?{query}"))
        .await;
    assert_eq!(res.status, StatusCode::SEE_OTHER);
    assert_eq!(
        res.headers.get(header::REFERRER_POLICY).unwrap(),
        "no-referrer"
    );
    assert!(
        res.cookies()
            .iter()
            .any(|c| c.starts_with("jb_gmail=;") && c.contains("Max-Age=0")),
        "the flow cookie is always cleared"
    );
    let loc = res
        .headers
        .get(header::LOCATION)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    assert!(loc.starts_with("/alerts?gmail="), "{loc}");
    loc.trim_start_matches("/alerts?gmail=")
        .trim_end_matches("#connectors")
        .to_owned()
}

#[tokio::test]
async fn gmail_connect_checks_state_pkce_and_nonce() {
    let (endpoints, fake) = fake_google().await;
    let Some(app) = gmail_app(endpoints) else {
        return;
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    assert_eq!(
        web.get("/api/me/connectors").await.json()["gmail"],
        json!({"available": true, "connected": false, "max": 5, "accounts": []})
    );

    // A forged or stale state is refused, and uses up the flow.
    let q = start_gmail(&mut web, &fake).await;
    assert_eq!(
        callback(&mut web, "state=forged&code=good-code").await,
        "state"
    );
    let state = urlencode(&q["state"]);
    assert_eq!(
        callback(&mut web, &format!("state={state}&code=good-code")).await,
        "expired"
    );

    // Another browser (an attacker who sends the victim's code or their own)
    // has no flow cookie.
    let q = start_gmail(&mut web, &fake).await;
    let state = urlencode(&q["state"]);
    let mut other = Browser::new(&app);
    other.sign_in().await;
    assert_eq!(
        callback(&mut other, &format!("state={state}&code=good-code")).await,
        "expired"
    );

    // A flow cookie moved to another user's id doesn't decrypt.
    let sealed = web
        .cookie("jb_gmail")
        .unwrap()
        .split_once('.')
        .unwrap()
        .1
        .to_owned();
    other
        .jar
        .push(("jb_gmail".into(), format!("{}.{sealed}", Uuid::new_v4())));
    assert_eq!(
        callback(&mut other, &format!("state={state}&code=good-code")).await,
        "expired"
    );

    // The user said no.
    assert_eq!(
        callback(&mut web, &format!("state={state}&error=access_denied")).await,
        "denied"
    );

    // A code that isn't good (or a verifier that doesn't match) fails.
    let q = start_gmail(&mut web, &fake).await;
    let state = urlencode(&q["state"]);
    assert_eq!(
        callback(&mut web, &format!("state={state}&code=stolen")).await,
        "error"
    );

    // A nonce that isn't this flow's (a replayed ID token) fails.
    let q = start_gmail(&mut web, &fake).await;
    fake.lock().unwrap().nonce = "someone-elses".into();
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "error"
    );

    // Gmail unticked on the consent screen: refused, and the grant revoked.
    let q = start_gmail(&mut web, &fake).await;
    fake.lock().unwrap().scope = "openid email".into();
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "scope"
    );
    assert_eq!(fake.lock().unwrap().revoked, vec!["at-1".to_owned()]);
    fake.lock().unwrap().scope =
        "openid email https://www.googleapis.com/auth/gmail.readonly".into();
    assert_eq!(
        web.get("/api/me/connectors").await.json()["gmail"]["connected"],
        false
    );

    // The real thing.
    let q = start_gmail(&mut web, &fake).await;
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "connected"
    );
    let g = web.get("/api/me/connectors").await.json()["gmail"].clone();
    assert_eq!(g["connected"], true);
    assert_eq!(g["accounts"].as_array().unwrap().len(), 1);
    assert_eq!(g["accounts"][0]["email"], "pat@gmail.example");
    assert!(
        g["accounts"][0]["scopes"]
            .as_array()
            .unwrap()
            .contains(&json!("https://www.googleapis.com/auth/gmail.readonly"))
    );
    // Tokens are stored encrypted, never in the clear.
    let raw: (Vec<u8>, Option<Vec<u8>>) =
        sqlx::query_as("SELECT g.grant_data, g.access_data FROM gmail_connections g JOIN users u ON u.id = g.user_id WHERE u.email = $1")
            .bind(web.get("/api/auth/me").await.json()["user"]["email"].as_str().unwrap())
            .fetch_one(&app.pool)
            .await
            .unwrap();
    let all = [raw.0, raw.1.unwrap()].concat();
    assert!(!all.windows(4).any(|w| w == b"rt-1" || w == b"at-1"));
    assert!(
        other.get("/api/me/connectors").await.json()["gmail"]["connected"] == false,
        "only its owner's"
    );

    // Disconnect revokes the refresh token at Google.
    let res = web
        .send(Method::DELETE, "/api/me/connectors/gmail", None, Vec::new())
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert!(fake.lock().unwrap().revoked.contains(&"rt-1".to_owned()));
    assert_eq!(
        web.get("/api/me/connectors").await.json()["gmail"]["connected"],
        false
    );
}

fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

#[tokio::test]
async fn gmail_codes_for_the_extension() {
    let (endpoints, fake) = fake_google().await;
    let Some(app) = gmail_app(endpoints) else {
        return;
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(&app);
    ext.bearer = Some(token);
    ext.csrf = false;

    let status = ext.get("/api/autofill/gmail").await.json();
    assert_eq!(status["connected"], false);
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/gmail/code",
            json!({"site": "greenhouse"}),
        )
        .await;
    assert_eq!(res.status, StatusCode::CONFLICT);
    assert!(
        res.json()["error"]
            .as_str()
            .unwrap()
            .contains("Alerts & Connectors")
    );

    let q = start_gmail(&mut web, &fake).await;
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "connected"
    );
    fake.lock().unwrap().messages = vec![
        gmail_message(
            "old",
            "Acme <acme@myworkday.com>",
            20,
            "text/plain",
            "Your code is 111111",
        ),
        gmail_message(
            "other",
            "Other <other@myworkday.com>",
            1,
            "text/plain",
            "Your verification code is 222222",
        ),
        gmail_message(
            "mine",
            "Acme <acme@myworkday.com>",
            1,
            "text/plain",
            "Your verification code is 482913. It expires soon.",
        ),
        gmail_message(
            "link",
            "Acme <acme@myworkday.com>",
            1,
            "text/html",
            "<a href=\"https://evil.example/verify?x=1\">x</a><a href=\"https://acme.wd5.myworkdayjobs.com/en-US/External/activate?token=abc&amp;x=1\">Verify</a>",
        ),
        gmail_message(
            "gh",
            "Greenhouse <no-reply@us.greenhouse-mail.io>",
            2,
            "text/plain",
            "Copy this code into the security code field:\n\nA1B2C3D4\n",
        ),
    ];
    // Greenhouse mail names the company in its subject.
    {
        let mut f = fake.lock().unwrap();
        let subject = |m: &mut Value, s: &str| {
            m["payload"]["headers"]
                .as_array_mut()
                .unwrap()
                .push(json!({"name": "Subject", "value": s}));
        };
        let mut other = gmail_message(
            "ghother",
            "Greenhouse <no-reply@us.greenhouse-mail.io>",
            0,
            "text/plain",
            "Copy this code into the security code field:\n\nZZ99ZZ99\n",
        );
        subject(&mut other, "Security code for your application to OpenAI");
        subject(
            f.messages.last_mut().unwrap(),
            "Security code for your application to Discord",
        );
        // Newest first, as Gmail lists them: the other company's code is newer.
        f.messages.insert(0, other);
    }
    assert_eq!(
        ext.get("/api/autofill/gmail").await.json()["email"],
        "pat@gmail.example"
    );

    let (bearer, ip) = (ext.bearer.clone(), ext.ip.clone());
    let code = |body: Value| {
        let mut ext = Browser {
            app: &app,
            jar: Vec::new(),
            bearer: bearer.clone(),
            csrf: false,
            ip: ip.clone(),
        };
        async move {
            ext.json(Method::POST, "/api/autofill/gmail/code", body)
                .await
        }
    };
    let r = code(json!({"site": "workday", "tenant": "acme", "length": 6, "charset": "digits"}))
        .await
        .json();
    assert_eq!(
        r,
        json!({"code": "482913", "messageId": "mine"}),
        "this company, recent mail only"
    );
    let r = code(json!({"site": "workday", "tenant": "acme", "length": 6, "charset": "digits", "skip": ["mine"]})).await.json();
    assert_eq!(r["code"], Value::Null, "a used email isn't read again");
    let r =
        code(json!({"site": "greenhouse", "tenant": "discord", "company": "Discord", "length": 8}))
            .await
            .json();
    assert_eq!(
        r["code"], "A1B2C3D4",
        "this company's code, not the newer one for OpenAI"
    );
    let r = code(json!({"site": "greenhouse", "tenant": "openai", "length": 8}))
        .await
        .json();
    assert_eq!(r["code"], "ZZ99ZZ99");
    let r = code(json!({"site": "greenhouse", "tenant": "figma", "company": "Figma", "length": 8}))
        .await
        .json();
    assert_eq!(r["code"], Value::Null, "no mail for this company yet");

    // Any other job site: mail only from the page's own domains, and from a
    // system that mails for many employers only when it names the company.
    {
        let mut f = fake.lock().unwrap();
        f.messages.insert(
            0,
            gmail_message(
                "bank",
                "Bank <codes@bank.example>",
                0,
                "text/plain",
                "Your one-time code is 999999",
            ),
        );
        f.messages.push(gmail_message(
            "icims",
            "Acme Careers <no-reply@talent.icims.com>",
            1,
            "text/plain",
            "Your verification code is 135790",
        ));
        f.messages.push(gmail_message(
            "icimslink",
            "Acme Careers <no-reply@talent.icims.com>",
            1,
            "text/html",
            "<a href=\"https://evil.example/verify?x=1\">x</a><a href=\"https://careers-acme.icims.com/email/unsubscribe/confirm\">Stop</a><a href=\"https://careers-acme.icims.com/jobs/login?activate=1&amp;t=9\">Verify</a>",
        ));
    }
    let r = code(json!({"site": "other", "domains": ["icims.com"], "company": "Acme", "length": 6, "charset": "digits"}))
        .await
        .json();
    assert_eq!(
        r,
        json!({"code": "135790", "messageId": "icims"}),
        "the page's own system, not the newer bank code"
    );
    let r =
        code(json!({"site": "other", "domains": ["icims.com"], "company": "Globex", "length": 6}))
            .await
            .json();
    assert_eq!(r["code"], Value::Null, "another employer's iCIMS mail");
    assert_eq!(
        code(json!({"site": "other", "domains": ["gmail.com"]}))
            .await
            .status,
        StatusCode::BAD_REQUEST,
        "free mail never vouches for a site"
    );
    assert_eq!(
        code(json!({"site": "other"})).await.status,
        StatusCode::BAD_REQUEST
    );
    let r = ext
        .json(
            Method::POST,
            "/api/autofill/gmail/verify-link",
            json!({"site": "other", "domains": ["icims.com"], "hosts": ["icims.com"], "company": "Acme"}),
        )
        .await
        .json();
    assert_eq!(
        r,
        json!({"link": "https://careers-acme.icims.com/jobs/login?activate=1&t=9", "messageId": "icimslink"}),
        "the site's own verify link, never an unsubscribe one"
    );
    assert_eq!(
        code(json!({"site": "lever"})).await.status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        code(json!({"site": "workday", "tenant": "../x"}))
            .await
            .status,
        StatusCode::BAD_REQUEST
    );

    let r = ext
        .json(
            Method::POST,
            "/api/autofill/gmail/verify-link",
            json!({"tenant": "acme"}),
        )
        .await
        .json();
    assert_eq!(
        r["link"],
        "https://acme.wd5.myworkdayjobs.com/en-US/External/activate?token=abc&x=1"
    );
    assert_eq!(r["messageId"], "link");

    // Workday's mail under another name than the tenant's (Georgetown,
    // 2026-12-23: the link was in the inbox and never found): a link counts
    // by its own address, a code when its mail links to this company.
    {
        let mut f = fake.lock().unwrap();
        f.messages.insert(
            0,
            gmail_message(
                "renamed",
                "Globex Careers <globexcareers@myworkday.com>",
                1,
                "text/html",
                "<a href=\"https://globex.wd1.myworkdayjobs.com/Careers/activate/abc\">Verify</a>",
            ),
        );
        f.messages.insert(0, gmail_message(
            "otp",
            "Workday <no-reply@otp.workday.com>",
            1,
            "text/html",
            "Your verification code is 864209 <a href=\"https://globex.wd1.myworkdayjobs.com/Careers\">Globex</a>",
        ));
        f.messages.insert(
            0,
            gmail_message(
                "stranger",
                "Globex <globex@myworkday.com.example>",
                1,
                "text/html",
                "<a href=\"https://globex.wd1.myworkdayjobs.com/Careers/activate/evil\">Verify</a>",
            ),
        );
    }
    for (tenant, id) in [("globex", json!("renamed")), ("initech", Value::Null)] {
        let r = ext
            .json(
                Method::POST,
                "/api/autofill/gmail/verify-link",
                json!({"tenant": tenant}),
            )
            .await
            .json();
        assert_eq!(r["messageId"], id, "verify link for {tenant}");
        let r =
            code(json!({"site": "workday", "tenant": tenant, "length": 6, "charset": "digits"}))
                .await
                .json();
        let want = if id.is_null() {
            Value::Null
        } else {
            json!("864209")
        };
        assert_eq!(r["code"], want, "code for {tenant}");
    }

    // The access token expires: refreshed once, then reading carries on.
    fake.lock().unwrap().refuse_first_token = true;
    let r = code(json!({"site": "greenhouse", "tenant": "discord", "length": 8}))
        .await
        .json();
    assert_eq!(r["code"], "A1B2C3D4");

    // The user removed access at Google: the connection is dropped and the
    // extension is told to reconnect.
    {
        let mut f = fake.lock().unwrap();
        f.refresh_ok = false;
    }
    sqlx::query("UPDATE gmail_connections SET access_data = NULL WHERE user_id = (SELECT id FROM users WHERE email = $1)")
        .bind(web.get("/api/auth/me").await.json()["user"]["email"].as_str().unwrap())
        .execute(&app.pool)
        .await
        .unwrap();
    let res = code(json!({"site": "greenhouse"})).await;
    assert_eq!(res.status, StatusCode::CONFLICT);
    assert!(res.json()["error"].as_str().unwrap().contains("Reconnect"));
    assert_eq!(
        web.get("/api/me/connectors").await.json()["gmail"]["connected"],
        false
    );

    // Cookies alone can't read codes: these are bearer routes.
    let res = web
        .json(
            Method::POST,
            "/api/autofill/gmail/code",
            json!({"site": "greenhouse"}),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

/// Connects the fake Google's account `n`; the callback's result word.
async fn connect_gmail(b: &mut Browser<'_>, fake: &Fake, n: usize) -> String {
    let q = start_gmail(b, fake).await;
    fake.lock().unwrap().account = n;
    callback(
        b,
        &format!("state={}&code=good-code", urlencode(&q["state"])),
    )
    .await
}

fn gmail_accounts(list: &Value) -> Vec<(String, String)> {
    list["gmail"]["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["id"].as_str().unwrap().to_owned(),
                a["email"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[tokio::test]
async fn gmail_several_accounts_each_read_the_same_way() {
    let (endpoints, fake) = fake_google().await;
    let Some(app) = gmail_app(endpoints) else {
        return;
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let me = web.get("/api/auth/me").await.json()["user"]["email"]
        .as_str()
        .unwrap()
        .to_owned();

    // The first connect offers the board account's own address; another one
    // lets Google ask which account.
    let q = start_gmail(&mut web, &fake).await;
    assert_eq!(q.get("login_hint"), Some(&me));
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "connected"
    );
    let q = start_gmail(&mut web, &fake).await;
    assert_eq!(q.get("login_hint"), None, "another account: Google asks");
    fake.lock().unwrap().account = 1;
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "connected"
    );
    let accounts = gmail_accounts(&web.get("/api/me/connectors").await.json());
    let emails: Vec<&str> = accounts.iter().map(|a| a.1.as_str()).collect();
    assert_eq!(emails, ["pat@gmail.example", "pat1@gmail.example"]);
    let (first_id, second_id) = (accounts[0].0.clone(), accounts[1].0.clone());

    // The same Google account again replaces its grant; it isn't added twice.
    assert_eq!(connect_gmail(&mut web, &fake, 1).await, "connected");
    let accounts = gmail_accounts(&web.get("/api/me/connectors").await.json());
    assert_eq!(accounts.len(), 2);
    assert_eq!(accounts[1].0, second_id);

    // Reconnect one account: Google is offered that account's address.
    let res = web
        .json(
            Method::POST,
            "/api/me/connectors/gmail/start",
            json!({"account": second_id}),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    let url = url::Url::parse(res.json()["url"].as_str().unwrap()).unwrap();
    let hint = url
        .query_pairs()
        .find(|(k, _)| k == "login_hint")
        .map(|(_, v)| v.into_owned());
    assert_eq!(hint.as_deref(), Some("pat1@gmail.example"));
    for bad in [
        json!({"account": "nope"}),
        json!({"account": Uuid::new_v4().to_string()}),
    ] {
        let res = web
            .json(Method::POST, "/api/me/connectors/gmail/start", bad)
            .await;
        assert_eq!(res.status, StatusCode::NOT_FOUND);
    }

    // Codes: every inbox, read the same way, the newest fitting mail wins.
    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(&app);
    ext.bearer = Some(token);
    ext.csrf = false;
    let status = ext.get("/api/autofill/gmail").await.json();
    assert_eq!(
        status["emails"],
        json!(["pat@gmail.example", "pat1@gmail.example"])
    );
    assert_eq!(status["email"], "pat@gmail.example");
    {
        let mut f = fake.lock().unwrap();
        f.messages = vec![gmail_message(
            "a1",
            "Acme <acme@myworkday.com>",
            3,
            "text/plain",
            "Your verification code is 111111",
        )];
        f.messages_b = vec![
            gmail_message(
                "b0",
                "Other <other@myworkday.com>",
                0,
                "text/plain",
                "Your verification code is 999999",
            ),
            gmail_message(
                "b1",
                "Acme <acme@myworkday.com>",
                1,
                "text/plain",
                "Your verification code is 222222",
            ),
            gmail_message(
                "bold",
                "Acme <acme@myworkday.com>",
                20,
                "text/plain",
                "Your verification code is 333333",
            ),
        ];
    }
    let body = |skip: &[&str]| json!({"site": "workday", "tenant": "acme", "length": 6, "charset": "digits", "skip": skip});
    let r = ext
        .json(Method::POST, "/api/autofill/gmail/code", body(&[]))
        .await
        .json();
    assert_eq!(
        r,
        json!({"code": "222222", "messageId": "b1"}),
        "the newest fitting mail, in whichever inbox it went to"
    );
    let r = ext
        .json(Method::POST, "/api/autofill/gmail/code", body(&["b1"]))
        .await
        .json();
    assert_eq!(
        r,
        json!({"code": "111111", "messageId": "a1"}),
        "then the other inbox's; never another company's or old mail"
    );
    let r = ext
        .json(
            Method::POST,
            "/api/autofill/gmail/code",
            body(&["b1", "a1"]),
        )
        .await
        .json();
    assert_eq!(r["code"], Value::Null);

    // A saved Workday login pins both code and link to that Gmail inbox.
    let save = |email: &str| json!({"email":email, "password":"Example-Password-1"});
    assert_eq!(
        web.json(
            Method::PUT,
            "/api/me/workday-login",
            save("Pat@gmail.example")
        )
        .await
        .status,
        StatusCode::OK
    );
    let code = ext
        .json(Method::POST, "/api/autofill/gmail/code", body(&[]))
        .await
        .json();
    assert_eq!(code["code"], "111111");
    assert_eq!(
        ext.json(Method::POST, "/api/autofill/gmail/code", body(&["a1"]))
            .await
            .json()["code"],
        Value::Null
    );
    let link = |id: &str, age, address: &str| {
        let mut m = gmail_message(
            id,
            "Acme <acme@myworkday.com>",
            age,
            "text/plain",
            &format!("https://acme.wd5.myworkdayjobs.com/verify?token={id}"),
        );
        m["payload"]["headers"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name":"To","value":address}));
        m
    };
    {
        let mut f = fake.lock().unwrap();
        f.messages
            .insert(0, link("right", 3, "Pat <pat@gmail.example>"));
        f.messages
            .insert(0, link("forwarded", 1, "pat1@gmail.example"));
        let mut shared = link("other", 1, "pat1@gmail.example");
        shared["payload"]["headers"][0]["value"] = json!("Workday <no-reply@myworkday.com>");
        f.messages_b.insert(0, shared);
    }
    let path = "/api/autofill/gmail/verify-link";
    let ask = json!({"tenant":"acme"});
    assert_eq!(
        ext.json(Method::POST, path, ask.clone()).await.json()["messageId"],
        "right"
    );
    assert_eq!(
        web.json(
            Method::PUT,
            "/api/me/workday-login",
            save("pat1@gmail.example")
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        ext.json(Method::POST, path, ask.clone()).await.json()["messageId"],
        "other"
    );
    assert_eq!(
        web.json(
            Method::PUT,
            "/api/me/workday-login",
            save("unconnected@gmail.example")
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        ext.json(Method::POST, path, ask).await.status,
        StatusCode::CONFLICT
    );
    web.json(Method::DELETE, "/api/me/workday-login", json!({}))
        .await;

    // One account removed at Google: that connection goes, the other still
    // reads.
    fake.lock().unwrap().dead.push("rt-x1".into());
    sqlx::query("UPDATE gmail_connections SET access_data = NULL WHERE user_id = (SELECT id FROM users WHERE email = $1)")
        .bind(me.as_str())
        .execute(&app.pool)
        .await
        .unwrap();
    let res = ext
        .json(Method::POST, "/api/autofill/gmail/code", body(&[]))
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.json()["code"],
        "111111",
        "the other account still reads"
    );
    let accounts = gmail_accounts(&web.get("/api/me/connectors").await.json());
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].0, first_id);

    // Up to five accounts.
    for n in 2..=5 {
        assert_eq!(connect_gmail(&mut web, &fake, n).await, "connected");
    }
    let res = web
        .json(Method::POST, "/api/me/connectors/gmail/start", json!({}))
        .await;
    assert_eq!(res.status, StatusCode::CONFLICT);
    assert!(res.json()["error"].as_str().unwrap().contains("up to 5"));

    // Disconnect one: its grant is revoked at Google, the others stay.
    let accounts = gmail_accounts(&web.get("/api/me/connectors").await.json());
    assert_eq!(accounts.len(), 5);
    assert_eq!(accounts[4].1, "pat5@gmail.example");
    let res = web
        .send(
            Method::DELETE,
            &format!("/api/me/connectors/gmail/{}", accounts[4].0),
            None,
            Vec::new(),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert!(fake.lock().unwrap().revoked.contains(&"rt-x5".to_owned()));
    assert_eq!(
        gmail_accounts(&web.get("/api/me/connectors").await.json()).len(),
        4
    );

    // A sixth account that slips in past the start check (another one was
    // added meanwhile) is refused at the callback, and its grant revoked.
    let q = start_gmail(&mut web, &fake).await;
    sqlx::query("INSERT INTO gmail_connections (user_id, grant_data, scopes) SELECT id, decode('00', 'hex'), 'x' FROM users WHERE email = $1")
        .bind(me.as_str())
        .execute(&app.pool)
        .await
        .unwrap();
    fake.lock().unwrap().account = 6;
    assert_eq!(
        callback(
            &mut web,
            &format!("state={}&code=good-code", urlencode(&q["state"]))
        )
        .await,
        "limit"
    );
    assert!(fake.lock().unwrap().revoked.contains(&"rt-x6".to_owned()));
    sqlx::query("DELETE FROM gmail_connections WHERE scopes = 'x' AND user_id = (SELECT id FROM users WHERE email = $1)")
        .bind(me.as_str())
        .execute(&app.pool)
        .await
        .unwrap();

    // Only its owner can disconnect an account; odd ids are simply not found.
    let mut other = Browser::new(&app);
    other.sign_in().await;
    let res = other
        .send(
            Method::DELETE,
            &format!("/api/me/connectors/gmail/{first_id}"),
            None,
            Vec::new(),
        )
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    let res = web
        .send(
            Method::DELETE,
            "/api/me/connectors/gmail/not-an-id",
            None,
            Vec::new(),
        )
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(
        gmail_accounts(&web.get("/api/me/connectors").await.json()).len(),
        4
    );

    // Disconnect without an id: every account, each revoked.
    let res = web
        .send(Method::DELETE, "/api/me/connectors/gmail", None, Vec::new())
        .await;
    assert_eq!(res.status, StatusCode::OK);
    let revoked = fake.lock().unwrap().revoked.clone();
    for t in ["rt-1", "rt-x2", "rt-x3", "rt-x4"] {
        assert!(revoked.contains(&t.to_owned()), "{t}");
    }
    assert_eq!(
        web.get("/api/me/connectors").await.json()["gmail"]["connected"],
        false
    );
}

#[tokio::test]
async fn gmail_routes_answer_503_when_not_configured() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    assert_eq!(
        web.get("/api/me/connectors").await.json()["gmail"],
        json!({"available": false, "connected": false, "max": 5, "accounts": []})
    );
    let res = web
        .json(Method::POST, "/api/me/connectors/gmail/start", json!({}))
        .await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(callback(&mut web, "state=x&code=y").await, "unavailable");
}

#[tokio::test]
async fn workday_login_is_set_on_the_web_and_read_only_by_the_extension() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    let sub = web.sign_in().await;
    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(&app);
    ext.bearer = Some(token);
    ext.csrf = false;
    const PASSWORD: &str = "Workday-Secret-42!";

    // Nothing saved yet.
    let res = web.get("/api/me/workday-login").await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.json(),
        json!({"email": null, "set": false, "updatedAt": null})
    );
    let res = ext.get("/api/autofill/workday-login").await;
    assert_eq!(res.status, StatusCode::OK);
    assert!(res.json()["email"].is_null() && res.json()["password"].is_null());
    // The extension's token doesn't reach the web route, nor the session the
    // extension's.
    assert_eq!(
        ext.get("/api/me/workday-login").await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        web.get("/api/autofill/workday-login").await.status,
        StatusCode::UNAUTHORIZED
    );

    // No password yet: one is required.
    let res = web
        .json(
            Method::PUT,
            "/api/me/workday-login",
            json!({"email": "pat@example.com"}),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);

    // Weak passwords and bad emails are refused.
    for (body, message) in [
        (
            json!({"email": "pat@example.com", "password": "Short-1a"}),
            "Use at least 12 characters.",
        ),
        (
            json!({"email": "pat@example.com", "password": format!("Aa1!{}", "x".repeat(125))}),
            "Use at most 128 characters.",
        ),
        (
            json!({"email": "pat@example.com", "password": "nouppercase-123"}),
            "Use upper and lower case letters, a number and a symbol.",
        ),
        (
            json!({"email": "pat@example.com", "password": "NoSymbolsHere123"}),
            "Use upper and lower case letters, a number and a symbol.",
        ),
        (
            json!({"email": "not-an-email", "password": PASSWORD}),
            "Enter a valid email address.",
        ),
    ] {
        let res = web.json(Method::PUT, "/api/me/workday-login", body).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST);
        assert_eq!(res.json()["error"], message);
    }
    assert_eq!(web.get("/api/me/workday-login").await.json()["set"], false);

    // Writes need the CSRF header like every cookie route.
    web.csrf = false;
    let res = web
        .json(
            Method::PUT,
            "/api/me/workday-login",
            json!({"email": "pat@example.com", "password": PASSWORD}),
        )
        .await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    web.csrf = true;

    // Set: the website never sees the password again.
    let res = web
        .json(
            Method::PUT,
            "/api/me/workday-login",
            json!({"email": " pat@example.com ", "password": PASSWORD}),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert_eq!(res.json()["email"], "pat@example.com");
    assert_eq!(res.json()["set"], true);
    assert!(!String::from_utf8_lossy(&res.body).contains(PASSWORD));
    let shown = web.get("/api/me/workday-login").await;
    assert_eq!(shown.json()["email"], "pat@example.com");
    assert_eq!(shown.json()["set"], true);
    assert!(shown.json()["updatedAt"].is_string());
    assert!(shown.json().get("password").is_none());
    assert!(!String::from_utf8_lossy(&shown.body).contains(PASSWORD));

    // Stored encrypted: the password isn't in the row.
    let (data,): (Vec<u8>,) = sqlx::query_as(
        "SELECT w.login_data FROM workday_logins w JOIN users u ON u.id = w.user_id WHERE u.email = $1",
    )
    .bind(format!("{sub}@example.com"))
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert!(
        !data
            .windows(PASSWORD.len())
            .any(|w| w == PASSWORD.as_bytes())
    );
    assert!(!data.windows(15).any(|w| w == b"pat@example.com"));

    // The extension gets both.
    let res = ext.get("/api/autofill/workday-login").await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["email"], "pat@example.com");
    assert_eq!(res.json()["password"], PASSWORD);
    assert!(res.json()["updatedAt"].is_string());

    // Email only: the saved password stays.
    let res = web
        .json(
            Method::PUT,
            "/api/me/workday-login",
            json!({"email": "jobs@example.org"}),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["email"], "jobs@example.org");
    let got = ext.get("/api/autofill/workday-login").await.json();
    assert_eq!(got["email"], "jobs@example.org");
    assert_eq!(got["password"], PASSWORD);

    // A new password replaces it.
    web.json(
        Method::PUT,
        "/api/me/workday-login",
        json!({"email": "jobs@example.org", "password": "Another-Pass-77"}),
    )
    .await;
    assert_eq!(
        ext.get("/api/autofill/workday-login").await.json()["password"],
        "Another-Pass-77"
    );

    // Another user sees none of it, on the web or with their own token.
    let mut bob = Browser::new(&app);
    bob.sign_in().await;
    assert_eq!(
        bob.get("/api/me/workday-login").await.json(),
        json!({"email": null, "set": false, "updatedAt": null})
    );
    let bob_token = autofill_token(&mut bob).await;
    let mut bob_ext = Browser::new(&app);
    bob_ext.bearer = Some(bob_token);
    bob_ext.csrf = false;
    let got = bob_ext.get("/api/autofill/workday-login").await.json();
    assert!(got["email"].is_null() && got["password"].is_null());
    // Bob deleting his (absent) login leaves Alice's alone.
    let res = bob
        .send(Method::DELETE, "/api/me/workday-login", None, vec![])
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        ext.get("/api/autofill/workday-login").await.json()["email"],
        "jobs@example.org"
    );

    // Delete.
    let res = web
        .send(Method::DELETE, "/api/me/workday-login", None, vec![])
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(web.get("/api/me/workday-login").await.json()["set"], false);
    let got = ext.get("/api/autofill/workday-login").await.json();
    assert!(got["email"].is_null() && got["password"].is_null());
}

// ---------------------------------------------------------------------------
// Resume match scores (migrations/011_resume_match.sql)

const BACKEND_LINES: &[&str] = &[
    "Jane Doe",
    "jane.doe@example.com",
    "EXPERIENCE",
    "Software Engineer Intern Jun 2025 – Aug 2025",
    "Acme Payments Boston, MA",
    "- Built payment services in Go handling 2M requests a day at low latency",
    "- Designed REST APIs for merchants backed by PostgreSQL and Redis",
    "PROJECTS",
    "- Raft KV: a distributed key-value store in Go",
    "SKILLS",
    "Languages: Go, Python, Java",
    "Tools: Docker, Kubernetes, AWS",
];

const ML_LINES: &[&str] = &[
    "Jane Doe",
    "jane.doe@example.com",
    "EXPERIENCE",
    "Machine Learning Intern Jun 2025 – Aug 2025",
    "Acme Payments Boston, MA",
    "- Trained PyTorch ranking models for merchant recommendations",
    "- Built feature engineering pipelines in Python and Spark",
    "SKILLS",
    "Languages: Python, SQL",
    "ML: PyTorch, scikit-learn, Pandas",
];

const BACKEND_JD: &str = "What you'll do Design and operate low latency payment services in Go on Kubernetes. Own APIs used by millions of merchants. Minimum Qualifications 1+ years of experience building distributed systems in Go, Java or Python. Experience with PostgreSQL and Redis. Benefits Health insurance.";

const ML_JD: &str = "What you'll do Train and evaluate deep learning models for ranking and recommendation. Requirements Experience with PyTorch and Python. Familiarity with feature engineering. Nice to have Spark.";

/// A board job with a description; returns (id, apply_url).
async fn insert_described_job(
    pool: &sqlx::PgPool,
    title: &str,
    description: &str,
) -> (i32, String) {
    let id = insert_job(pool, "Acme", title).await;
    sqlx::query("UPDATE jobs SET description = $2, yoe_min = 1, sponsorship = 'YES' WHERE id = $1")
        .bind(id)
        .bind(description)
        .execute(pool)
        .await
        .unwrap();
    let url: String = sqlx::query_scalar("SELECT apply_url FROM jobs WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap();
    (id, url)
}

#[tokio::test]
async fn the_agent_reads_the_match_with_the_job_and_resume_text() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let backend = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let (job, _) = insert_described_job(&app.pool, "Backend Engineer, Payments", BACKEND_JD).await;
    let token = agent_token(&mut web).await;
    let mut agent = bearer_browser(&app, &token);

    let res = agent.get(&format!("/api/agent/jobs/{job}/match")).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let m = res.json();
    assert_eq!(m["job"]["found"], "board");
    assert_eq!(m["resumes"][0]["id"], backend.as_str());
    assert!(
        m["job"]["description"]
            .as_str()
            .unwrap()
            .contains("low latency payment services"),
        "{m:#}"
    );
    assert_eq!(m["resume"]["id"], backend.as_str());
    assert_eq!(m["resume"]["title"], "Backend SWE");
    assert!(
        !m["resume"]["text"].as_str().unwrap().trim().is_empty(),
        "{m:#}"
    );

    // Only an agent token: not an extension token, not a cookie.
    let created = web.json(Method::POST, "/api/me/tokens", json!({})).await;
    let mut ext = bearer_browser(&app, created.json()["token"].as_str().unwrap());
    let path = format!("/api/agent/jobs/{job}/match");
    assert_eq!(ext.get(&path).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(web.get(&path).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        agent.get("/api/agent/jobs/2000000000/match").await.status,
        StatusCode::NOT_FOUND
    );
}

// ---------------------------------------------------------------------------
// A fallback bucket (another account) for when the main one is full

#[tokio::test]
async fn a_full_main_bucket_sends_new_files_to_the_fallback_one() {
    let base = std::env::temp_dir().join(unique("jobboard-split"));
    let (main_dir, fallback_dir) = (base.join("main"), base.join("fallback"));
    let split = || {
        Storage::split(
            Storage::Fs(FsStore::new(&main_dir)),
            Storage::Fs(FsStore::new(&fallback_dir)),
        )
    };
    let key_of = |pool: sqlx::PgPool, id: String| async move {
        sqlx::query_scalar::<_, String>("SELECT object_key FROM resumes WHERE id = $1::uuid")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
    };

    // Room in the main bucket: the file goes there.
    let Some(app) = app_stored(|_| {}, split()) else {
        return;
    };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let id = upload_id(&mut b, "main.docx", RESUME, "Main").await;
    let key = key_of(app.pool.clone(), id).await;
    assert!(key.starts_with("resumes/"), "{key}");
    assert!(main_dir.join(&key).exists() && !fallback_dir.join(&key).exists());

    // The main bucket's budget used up: new files go to the fallback one,
    // under its key prefix, and are read and deleted there.
    let Some(app) = app_stored(
        |c| {
            c.max_storage_bytes = 0;
            c.max_fallback_bytes = i64::MAX / 4;
        },
        split(),
    ) else {
        return;
    };
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let file = docx_resume(RESUME);
    let res = b.upload("fallback.docx", &file, "Fallback", "").await;
    assert_eq!(
        res.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let id = res.json()["resume"]["id"].as_str().unwrap().to_owned();
    let key = key_of(app.pool.clone(), id.clone()).await;
    assert!(key.starts_with("fallback/resumes/"), "{key}");
    assert!(fallback_dir.join(&key).exists() && !main_dir.join(&key).exists());
    let got = b.get(&format!("/api/me/resumes/{id}/file")).await;
    assert_eq!(got.status, StatusCode::OK);
    assert_eq!(got.body, file);
    let res = b
        .send(
            Method::DELETE,
            &format!("/api/me/resumes/{id}"),
            None,
            Vec::new(),
        )
        .await;
    assert_eq!(res.status, StatusCode::NO_CONTENT);
    assert!(!fallback_dir.join(&key).exists());

    // Both full, or no fallback bucket: uploads pause.
    for app in [
        app_stored(
            |c| {
                c.max_storage_bytes = 0;
                c.max_fallback_bytes = 0;
            },
            split(),
        ),
        app_with(|c| c.max_storage_bytes = 0),
    ] {
        let app = app.unwrap();
        let mut b = Browser::new(&app);
        b.sign_in().await;
        let res = b
            .upload("full.docx", &docx_resume(RESUME), "Full", "")
            .await;
        assert_eq!(
            res.status,
            StatusCode::SERVICE_UNAVAILABLE,
            "{}",
            String::from_utf8_lossy(&res.body)
        );
    }
    let _ = std::fs::remove_dir_all(base);
}

async fn upload_id(b: &mut Browser<'_>, name: &str, lines: &[&str], title: &str) -> String {
    let res = b.upload(name, &docx_resume(lines), title, "").await;
    assert_eq!(
        res.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    res.json()["resume"]["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn every_resume_is_scored_for_a_board_job() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let backend = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let ml = upload_id(&mut web, "ml.docx", ML_LINES, "ML Engineer").await;
    let stored: bool =
        sqlx::query_scalar("SELECT text IS NOT NULL FROM resumes WHERE id = $1::uuid")
            .bind(&backend)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert!(stored, "the file's text is stored for matching");

    let (job, _) = insert_described_job(&app.pool, "Backend Engineer, Payments", BACKEND_JD).await;
    let res = web.get(&format!("/api/me/jobs/{job}/match")).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let m = res.json();
    assert_eq!(m["job"]["found"], "board");
    assert_eq!(m["resumes"].as_array().unwrap().len(), 2);
    assert_eq!(m["resumes"][0]["id"], backend.as_str(), "{m:#}");
    assert_eq!(m["pick"]["resumeId"], backend.as_str());
    assert!(
        m["resumes"][0]["score"].as_u64().unwrap() > m["resumes"][1]["score"].as_u64().unwrap()
    );
    assert_eq!(m["resumes"][0]["focus"][0], "backend");
    assert!(
        m["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["kind"] == "years"),
        "{m:#}"
    );
    let cached: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM job_match_cache WHERE job_id = $1")
        .bind(job)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(cached, 1, "scoring a job caches its skills");

    assert_eq!(
        web.get("/api/me/jobs/2000000000/match").await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        web.get("/api/me/jobs/abc/match").await.status,
        StatusCode::NOT_FOUND
    );

    // Picking the second-best resume is logged with the numbers, no text.
    let res = web
        .json(
            Method::POST,
            &format!("/api/me/jobs/{job}/match/choice"),
            json!({ "resumeId": ml }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let (changed, source, features): (bool, String, Value) = sqlx::query_as(
        "SELECT changed_from_top, source, features FROM match_choices WHERE resume_id = $1::uuid",
    )
    .bind(&ml)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert!(changed);
    assert_eq!(source, "board");
    assert_eq!(features.as_array().unwrap().len(), 2);
    assert!(!features.to_string().contains("PyTorch"));
    let other = Uuid::new_v4();
    let res = web
        .json(
            Method::POST,
            &format!("/api/me/jobs/{job}/match/choice"),
            json!({ "resumeId": other }),
        )
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND, "only your own resumes");

    // The Resumes page shows what each reads as.
    let list = web.get("/api/me/resumes").await.json();
    let ml_row = list["resumes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == ml.as_str())
        .unwrap();
    assert_eq!(ml_row["focus"]["reads"][0], "ai", "{ml_row:#}");

    // Another user can't score against these resumes.
    let mut eve = Browser::new(&app);
    eve.sign_in().await;
    let res = eve.get(&format!("/api/me/jobs/{job}/match")).await.json();
    assert!(res["resumes"].as_array().unwrap().is_empty());
    assert!(res["pick"].is_null());
}

#[tokio::test]
async fn the_extension_scores_its_page() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let backend = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let ml = upload_id(&mut web, "ml.docx", ML_LINES, "ML Engineer").await;
    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(&app);
    ext.bearer = Some(token);
    ext.csrf = false;

    // The board's job, found by its link (with tracking added).
    let (job, url) = insert_described_job(&app.pool, "Backend Engineer", BACKEND_JD).await;
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/match",
            json!({ "url": format!("{url}?utm_source=x"), "title": "Apply" }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let m = res.json();
    assert_eq!(m["job"]["found"], "board");
    assert_eq!(m["job"]["id"], job);
    assert_eq!(m["job"]["description"], BACKEND_JD);
    assert_eq!(m["resumes"][0]["id"], backend.as_str());

    // Not on the board: scored from the page text it sends.
    let page = json!({
        "url": "https://careers.elsewhere.example/ml-123",
        "title": "Machine Learning Engineer",
        "text": ML_JD,
    });
    let m = ext
        .json(Method::POST, "/api/autofill/match", page.clone())
        .await
        .json();
    assert_eq!(m["job"]["found"], "page");
    assert!(
        m["job"]["description"].is_null(),
        "the page's text isn't echoed"
    );
    assert_eq!(m["resumes"][0]["id"], ml.as_str(), "{m:#}");

    // Title only: says so.
    let m = ext
        .json(
            Method::POST,
            "/api/autofill/match",
            json!({ "title": "iOS Engineer" }),
        )
        .await
        .json();
    assert_eq!(m["job"]["found"], "title");
    assert_eq!(m["job"]["titleOnly"], true);
    let res = ext
        .json(Method::POST, "/api/autofill/match", json!({}))
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);

    // A resume parsed before migration 011 gets its text on its first match.
    sqlx::query("UPDATE resumes SET text = NULL WHERE id = $1::uuid")
        .bind(&ml)
        .execute(&app.pool)
        .await
        .unwrap();
    let m = ext
        .json(Method::POST, "/api/autofill/match", page.clone())
        .await
        .json();
    assert_eq!(m["resumes"][0]["id"], ml.as_str());
    let back: bool = sqlx::query_scalar("SELECT text IS NOT NULL FROM resumes WHERE id = $1::uuid")
        .bind(&ml)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(back);

    // The extension logs the resume it filled with.
    let mut choice = page.clone();
    choice["resumeId"] = json!(ml);
    let res = ext
        .json(Method::POST, "/api/autofill/match/choice", choice)
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let (changed, source): (bool, String) = sqlx::query_as(
        "SELECT changed_from_top, source FROM match_choices WHERE resume_id = $1::uuid",
    )
    .bind(&ml)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert!(!changed);
    assert_eq!(source, "extension");

    let mut anon = Browser::new(&app);
    anon.csrf = false;
    assert_eq!(
        anon.json(Method::POST, "/api/autofill/match", page)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn the_daily_cron_caches_job_skills() {
    let Some(app) = app_with(|c| c.cron_secret = Some("a-long-enough-cron-secret".into())) else {
        return;
    };
    let (job, _) = insert_described_job(&app.pool, "Backend Engineer", BACKEND_JD).await;
    let mut b = Browser::new(&app);
    b.bearer = Some("a-long-enough-cron-secret".into());
    let res = b.get("/api/cron/cleanup").await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert!(
        res.json()["matching"]["jobsCached"].as_u64().is_some(),
        "{:#}",
        res.json()
    );
    let skills: Vec<String> =
        sqlx::query_scalar("SELECT skills FROM job_match_cache WHERE job_id = $1")
            .bind(job)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert!(
        skills.contains(&"Go".to_owned()) && skills.contains(&"Redis".to_owned()),
        "{skills:?}"
    );
}

// ---------------------------------------------------------------------------
// AI-drafted answers (POST /api/autofill/draft)

/// What a fake Gemini got: (path and query, `x-goog-api-key`, JSON body).
type GeminiSeen = std::sync::Arc<std::sync::Mutex<Vec<(String, Option<String>, Value)>>>;
/// The status and body a fake Gemini answers with, by model ("" = any model).
type GeminiReply =
    std::sync::Arc<std::sync::Mutex<std::collections::HashMap<String, (u16, Value)>>>;

const GEMINI_KEY: &str = "test-gemini-key-not-real";
/// The model chain in tests: the best first, then a fallback.
const TEST_MODELS: [&str; 2] = ["model-best", "model-fast"];

/// Sets what a fake Gemini answers for `model` ("" = any model not set).
fn answer_with(reply: &GeminiReply, model: &str, answer: (u16, Value)) {
    reply.lock().unwrap().insert(model.to_owned(), answer);
}

async fn fake_gemini() -> (String, GeminiSeen, GeminiReply) {
    let seen: GeminiSeen = Default::default();
    let reply: GeminiReply = Default::default();
    let (got, answer) = (seen.clone(), reply.clone());
    let app = Router::new().fallback(
        move |uri: axum::http::Uri, headers: HeaderMap, body: axum::body::Bytes| {
            let (got, answer) = (got.clone(), answer.clone());
            async move {
                let key = headers
                    .get("x-goog-api-key")
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let model = uri
                    .path()
                    .split("/models/")
                    .nth(1)
                    .and_then(|rest| rest.split(':').next())
                    .unwrap_or("")
                    .to_owned();
                // A company lookup (Google Search grounding) is answered from
                // the "research" entry; anything else by model.
                let research = json.get("tools").is_some();
                got.lock().unwrap().push((uri.to_string(), key, json));
                let replies = answer.lock().unwrap();
                let (status, body) = if research {
                    replies
                        .get("research")
                        .cloned()
                        .unwrap_or_else(|| gemini_text("UNKNOWN"))
                } else {
                    replies
                        .get(&model)
                        .or_else(|| replies.get(""))
                        .cloned()
                        .unwrap_or((200, json!({})))
                };
                (StatusCode::from_u16(status).unwrap(), axum::Json(body))
            }
        },
    );
    (serve(app).await, seen, reply)
}

/// A `generateContent` reply with plain text (a company lookup's answer).
fn gemini_text(text: &str) -> (u16, Value) {
    (
        200,
        json!({ "candidates": [{ "finishReason": "STOP", "content": { "parts": [{ "text": text }] } }] }),
    )
}

/// A `generateContent` reply whose text is `answers` as JSON.
fn gemini_says(answers: Value) -> (u16, Value) {
    (
        200,
        json!({
            "candidates": [{
                "finishReason": "STOP",
                "content": { "parts": [{ "text": json!({ "answers": answers }).to_string() }] },
            }],
            "usageMetadata": { "promptTokenCount": 10, "candidatesTokenCount": 5 },
        }),
    )
}

fn gemini_app(url: &str, tweak: impl FnOnce(&mut Config)) -> Option<TestApp> {
    let url = url.to_owned();
    app_with(move |c| {
        c.drafts.api_key = Some(GEMINI_KEY.into());
        c.drafts.base = url;
        c.drafts.models = TEST_MODELS.iter().map(|m| (*m).to_owned()).collect();
        c.drafts.budget = std::time::Duration::from_secs(4);
        // Company lookups only in the test about them, and never a real
        // careers board (that would reach the internet).
        c.drafts.research = false;
        c.drafts.board_pages = false;
        // The server-wide count outlives a test run; only its own test caps it.
        c.drafts.per_day = i64::MAX / 2;
        tweak(c);
    })
}

/// A signed-in user with the backend resume, and their extension.
async fn drafting_user(app: &TestApp) -> (Browser<'_>, Browser<'_>, String) {
    let mut web = Browser::new(app);
    web.sign_in().await;
    let resume = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(app);
    ext.bearer = Some(token);
    ext.csrf = false;
    (web, ext, resume)
}

fn one_question(url: &str) -> Value {
    json!({
        "url": url,
        "title": "Backend Engineer",
        "questions": [{ "id": "q0", "label": "Why do you want to work here?", "kind": "long" }],
    })
}

#[tokio::test]
async fn drafts_answer_503_when_not_configured() {
    let Some(app) = app() else { return };
    let mut ext = Browser::new(&app);
    ext.bearer = Some(extension_token(&app).await);
    ext.csrf = false;
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/1"),
        )
        .await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(ext.get("/api/health").await.json()["draftAnswers"], false);
    // No token, no drafts.
    let mut anon = Browser::new(&app);
    anon.csrf = false;
    let res = anon
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/1"),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_extension_drafts_open_questions() {
    let (url, seen, reply) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |_| {}) else {
        return;
    };
    let (_web, mut ext, resume) = drafting_user(&app).await;
    assert_eq!(ext.get("/api/health").await.json()["draftAnswers"], true);
    let (_, job_url) = insert_described_job(&app.pool, "Backend Engineer", BACKEND_JD).await;

    answer_with(
        &reply,
        "",
        gemini_says(json!([
            { "id": "q0", "needsUser": false, "answer": "I want to design low latency payment services, and I built payment services in Go at Acme Payments." },
            { "id": "q2", "needsUser": false, "answer": "Owning APIs used by millions of merchants." },
            { "id": "q3", "needsUser": false, "answer": "I improved throughput by 87% on a Raft KV store in Go." },
            { "id": "q9", "needsUser": false, "answer": "Not asked." },
        ])),
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            json!({
                "url": format!("{job_url}?utm_source=x"),
                "title": "Apply",
                "resumeId": resume,
                "questions": [
                    { "id": "q0", "label": "Why do you want to work at Acme?", "kind": "long" },
                    { "id": "q1", "label": "Will you now or in the future require visa sponsorship?", "kind": "short" },
                    { "id": "q2", "label": "What interests you about this role?", "kind": "short", "maxChars": 200 },
                    { "id": "q3", "label": "Describe a project you are proud of", "kind": "long" },
                ],
            }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let body = res.json();
    assert_eq!(body["resumeId"], resume.as_str());
    let drafts: Vec<&str> = body["drafts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["id"].as_str().unwrap())
        .collect();
    // q3's made-up "87%" is kept, with a note saying which number to check.
    assert_eq!(drafts, ["q0", "q2", "q3"], "{body:#}");
    assert!(
        body["drafts"][0]["answer"]
            .as_str()
            .unwrap()
            .starts_with("I want to design")
    );
    assert!(body["drafts"][0].get("note").is_none());
    assert_eq!(
        body["drafts"][2]["note"],
        "Check the number 87: it isn't in your resume or story"
    );
    let skipped = |id: &str| {
        body["skipped"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .map(|s| s["reason"].as_str().unwrap().to_owned())
    };
    assert!(skipped("q1").unwrap().contains("Only you"));
    assert!(skipped("q3").is_none());
    assert!(skipped("q9").is_none());

    // One call, the key in a header and never the URL, the board's job and
    // the resume in, the sponsorship question and the email out.
    let calls = seen.lock().unwrap().clone();
    assert_eq!(calls.len(), 1);
    let (path, key, sent) = &calls[0];
    assert_eq!(
        path,
        &format!("/v1beta/models/{}:generateContent", TEST_MODELS[0])
    );
    assert!(!path.contains("key="));
    assert_eq!(key.as_deref(), Some(GEMINI_KEY));
    let text = sent.to_string();
    assert!(text.contains("low latency payment services in Go on Kubernetes"));
    assert!(text.contains("payment services in Go handling"));
    assert!(!text.contains("jane.doe@example.com"));
    assert!(!text.contains("visa sponsorship"));
    assert_eq!(
        sent["generationConfig"]["responseSchema"]["properties"]["answers"]["items"]["properties"]
            ["id"]["enum"],
        json!(["q0", "q2", "q3"])
    );

    // Only questions only the user can answer: nothing is sent or counted.
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            json!({
                "url": job_url,
                "questions": [{ "id": "q0", "label": "What are your salary expectations?" }],
            }),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["drafts"], json!([]));
    assert_eq!(seen.lock().unwrap().len(), 1);

    // Bad requests.
    // One more than a form may ask (MAX_QUESTIONS, text and choice together).
    let too_many: Vec<Value> = (0..17)
        .map(|i| json!({ "id": format!("q{i}"), "label": "Why us?" }))
        .collect();
    for bad in [
        json!({ "url": job_url, "questions": [] }),
        json!({ "url": job_url, "questions": too_many }),
        json!({ "url": job_url, "questions": [{ "id": "zz", "label": "Why us?" }] }),
        json!({ "url": job_url, "questions": [{ "id": "q0", "label": "Why?" }, { "id": "q0", "label": "Why?" }] }),
    ] {
        let res = ext.json(Method::POST, "/api/autofill/draft", bad).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST);
    }

    // Not on the board: drafted from the page's own text.
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            json!({
                "url": "https://careers.elsewhere.example/ml-1",
                "title": "ML Engineer",
                "company": "Elsewhere",
                "text": ML_JD,
                "questions": [{ "id": "q0", "label": "Why do you want to join Elsewhere?" }],
            }),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    let last = seen.lock().unwrap().last().unwrap().2.to_string();
    assert!(last.contains("deep learning models for ranking") && last.contains("Elsewhere"));
}

#[tokio::test]
async fn drafts_are_capped_and_a_busy_gemini_is_a_503() {
    let (url, seen, reply) = fake_gemini().await;
    let owner_sub = unique("owner");
    let allow = owner_sub.clone();
    let Some(app) = gemini_app(&url, move |c| {
        c.drafts.per_user_per_day = 1;
        c.owner_subs = vec![allow];
    }) else {
        return;
    };
    answer_with(
        &reply,
        "",
        gemini_says(json!([
            { "id": "q0", "needsUser": false, "answer": "I want to build payment services in Go." },
        ])),
    );
    let (_web, mut ext, _) = drafting_user(&app).await;
    let page = one_question("https://x.example/capped");
    let first = ext
        .json(Method::POST, "/api/autofill/draft", page.clone())
        .await;
    assert_eq!(first.status, StatusCode::OK);
    let second = ext
        .json(Method::POST, "/api/autofill/draft", page.clone())
        .await;
    assert_eq!(second.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(seen.lock().unwrap().len(), 1);

    // The owner isn't counted per user.
    let mut owner = Browser::new(&app);
    assert_eq!(owner.sign_in_as(&owner_sub).await.status, StatusCode::OK);
    upload_id(&mut owner, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let token = autofill_token(&mut owner).await;
    let mut owner_ext = Browser::new(&app);
    owner_ext.bearer = Some(token);
    owner_ext.csrf = false;
    for _ in 0..2 {
        let res = owner_ext
            .json(Method::POST, "/api/autofill/draft", page.clone())
            .await;
        assert_eq!(res.status, StatusCode::OK);
    }

    // Every model rate-limited or failing: a 503 with a message of our own.
    answer_with(
        &reply,
        "",
        (
            429,
            json!({ "error": { "code": 429, "status": "RESOURCE_EXHAUSTED", "message": "quota" } }),
        ),
    );
    let busy = owner_ext
        .json(Method::POST, "/api/autofill/draft", page.clone())
        .await;
    assert_eq!(busy.status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(busy.json()["error"].as_str().unwrap().contains("busy"));
    answer_with(&reply, "", (500, json!({ "error": { "message": "boom" } })));
    let down = owner_ext
        .json(Method::POST, "/api/autofill/draft", page.clone())
        .await;
    assert_eq!(down.status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(!String::from_utf8_lossy(&down.body).contains("boom"));
}

#[tokio::test]
async fn a_model_without_quota_hands_over_to_the_next() {
    let (url, seen, reply) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |_| {}) else {
        return;
    };
    let (_web, mut ext, _) = drafting_user(&app).await;
    // The best model has no quota (as Pro on the free tier); the next answers.
    answer_with(
        &reply,
        TEST_MODELS[0],
        (429, json!({ "error": { "status": "RESOURCE_EXHAUSTED" } })),
    );
    answer_with(
        &reply,
        TEST_MODELS[1],
        gemini_says(json!([
            { "id": "q0", "needsUser": false, "answer": "I want to build payment services in Go." },
        ])),
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/chain"),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    let body = res.json();
    assert_eq!(body["model"], TEST_MODELS[1]);
    assert_eq!(
        body["drafts"][0]["answer"],
        "I want to build payment services in Go."
    );
    let paths: Vec<String> = seen.lock().unwrap().iter().map(|c| c.0.clone()).collect();
    assert_eq!(
        paths,
        TEST_MODELS
            .iter()
            .map(|m| format!("/v1beta/models/{m}:generateContent"))
            .collect::<Vec<_>>()
    );

    // An answer that embellishes ("from scratch", "quickly mastered") isn't
    // kept: the resume says neither.
    answer_with(
        &reply,
        TEST_MODELS[1],
        gemini_says(json!([
            { "id": "q0", "needsUser": false, "answer": "I quickly mastered Go and built payment services from scratch." },
        ])),
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/chain"),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["drafts"], json!([]));
    assert!(
        res.json()["skipped"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("doesn't say")
    );
}

/// An AI cover letter: written once for a job and resume, kept encrypted with
/// its PDF, read back by its owner only, and gone with the account.
#[tokio::test]
async fn a_cover_letter_is_written_once_and_read_back_by_its_owner() {
    let (url, seen, reply) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |_| ()) else {
        return;
    };
    let (mut web, mut ext, resume) = drafting_user(&app).await;
    let line = "At Acme Payments I built payment services in Go handling 2M requests a day, and I care about tooling other engineers can trust. ";
    let says = |opening: &str| {
        gemini_says(json!([{ "id": "q0", "needsUser": false,
            "answer": format!("{opening} {line}{line}\n\n{line}{line}\n\nI would like to talk about the work.") }]))
    };
    answer_with(&reply, "", says("First."));
    let company = unique("Tailscale");
    let ask = json!({
        "url": "https://job-boards.greenhouse.io/x/jobs/1",
        "title": "Software Engineer, Infrastructure & Tooling",
        "company": company,
        "text": "You will own build tooling used by every engineer.",
        "resumeId": resume,
    });
    let path = "/api/autofill/cover";
    let res = ext.json(Method::POST, path, ask.clone()).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.json());
    let letter = res.json();
    let text = letter["text"].as_str().unwrap().to_owned();
    assert!(text.starts_with(&format!(
        "Dear {company} Hiring Team,\n\nFirst. At Acme Payments"
    )));
    assert!(text.ends_with("Sincerely,\nJane Doe"));
    assert!(letter["note"].is_null(), "2M is in the resume");
    // The model saw the job and the resume, not who it is or how to reach them.
    let sent = seen.lock().unwrap().last().unwrap().clone();
    let sent = format!("{sent:?}");
    assert!(sent.contains("own build tooling"));
    for private in ["jane.doe@example.com", "555-0100"] {
        assert!(!sent.contains(private), "{private} went to the model");
    }

    // Asked again for the same job and resume: the same letter, no new writing.
    let calls = seen.lock().unwrap().len();
    let mut again = ask.clone();
    again["title"] = json!("Software Engineer - Infrastructure & Tooling");
    again["url"] = json!("https://acme.example/careers/1");
    assert_eq!(
        ext.json(Method::POST, path, again).await.json()["id"],
        letter["id"]
    );
    assert_eq!(seen.lock().unwrap().len(), calls);
    // A new one on request; the first stays as it was (an application you
    // approved may name it).
    let id = letter["id"].as_str().unwrap();
    let filled_summary = |id: &str| {
        json!({ "summary": { "fields": [{ "label": "Cover Letter", "value": "Jane Doe - Cover Letter.pdf",
            "group": "filled", "type": "file", "n": 0, "attachment": "coverLetter", "letter": id }], "missing": [] } })
    };
    let job = insert_job(&app.pool, &company, "Software Engineer").await;
    sqlx::query("UPDATE jobs SET apply_url = $2 WHERE id = $1")
        .bind(job)
        .bind(format!("https://job-boards.greenhouse.io/x/jobs/{job}"))
        .execute(&app.pool)
        .await
        .unwrap();
    let added = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await;
    assert_eq!(added.status, StatusCode::CREATED, "{}", added.json());
    let item = added.json()["item"]["id"].as_str().unwrap().to_owned();
    ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    let filled = ext
        .json(
            Method::PUT,
            &format!("/api/autofill/autoapply/{item}/summary"),
            filled_summary(id),
        )
        .await;
    assert_eq!(filled.json()["status"], "prepared", "{}", filled.json());
    answer_with(&reply, "", says("Second."));
    // "Fill again" keeps the letter; "New AI answers" has another written.
    for (body, same) in [(json!({}), true), (json!({ "redraft": true }), false)] {
        let res = web
            .json(Method::POST, &format!("/api/me/queue/{item}/auto"), body)
            .await;
        assert_eq!(res.status, StatusCode::OK, "{}", res.json());
        let got = ext.json(Method::POST, path, ask.clone()).await.json();
        assert_eq!(got["id"] == letter["id"], same, "{got}");
        if same {
            ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
                .await;
            ext.json(
                Method::PUT,
                &format!("/api/autofill/autoapply/{item}/summary"),
                filled_summary(id),
            )
            .await;
        } else {
            assert!(got["text"].as_str().unwrap().contains("Second."));
        }
    }
    let shown = web.get(&format!("/api/me/cover/{id}")).await;
    assert_eq!(shown.status, StatusCode::OK);
    assert_eq!(shown.json()["text"], text);

    // Its PDF, for the extension and for the Queue page.
    let file = ext.get(&format!("/api/autofill/cover/{id}/file")).await;
    assert_eq!(file.status, StatusCode::OK);
    assert!(file.body.starts_with(b"%PDF-"));
    assert_eq!(
        web.get(&format!("/api/me/cover/{id}/file")).await.body,
        file.body
    );
    // Encrypted where it's kept.
    let raw: Vec<u8> = sqlx::query_scalar("SELECT letter_data FROM cover_letters WHERE id = $1")
        .bind(Uuid::parse_str(id).unwrap())
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("Acme Payments"));

    // Nobody else's, by either way in, and not from someone else's resume.
    let (mut other, mut other_ext, _) = drafting_user(&app).await;
    for res in [
        other.get(&format!("/api/me/cover/{id}")).await,
        other.get(&format!("/api/me/cover/{id}/file")).await,
        other_ext
            .get(&format!("/api/autofill/cover/{id}/file"))
            .await,
        other_ext.json(Method::POST, path, ask.clone()).await,
    ] {
        assert_eq!(res.status, StatusCode::NOT_FOUND);
    }

    // One that can't be used isn't kept.
    answer_with(
        &reply,
        "",
        gemini_says(
            json!([{ "id": "q0", "needsUser": false, "answer": "Dear [Company], hire me." }]),
        ),
    );
    let mut bad = ask.clone();
    bad["company"] = json!(unique("Other"));
    let res = ext.json(Method::POST, path, bad).await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    let kept: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cover_letters WHERE resume_id = $1")
        .bind(Uuid::parse_str(&resume).unwrap())
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(kept, 2);

    // In the export, and a deleted row's PDF is queued for deletion.
    let export = web.get("/api/me/export").await.json();
    assert_eq!(export["coverLetters"].as_array().unwrap().len(), 2);
    let key: String =
        sqlx::query_scalar("DELETE FROM cover_letters WHERE id = $1 RETURNING object_key")
            .bind(Uuid::parse_str(id).unwrap())
            .fetch_one(&app.pool)
            .await
            .unwrap();
    let queued: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM object_deletions WHERE object_key = $1")
            .bind(key)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_eq!(queued, 1);
}

#[tokio::test]
async fn the_server_wide_draft_cap_pauses_drafting() {
    let (url, seen, _) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |c| c.drafts.per_day = 0) else {
        return;
    };
    let (_web, mut ext, _) = drafting_user(&app).await;
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/paused"),
        )
        .await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(res.json()["error"].as_str().unwrap().contains("paused"));
    assert!(seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn why_us_questions_get_a_company_lookup_first() {
    let (url, seen, reply) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |c| c.drafts.research = true) else {
        return;
    };
    let (_web, mut ext, _) = drafting_user(&app).await;
    // A company name no other test uses: lookups are cached per company.
    let company = unique("Northwind");
    answer_with(
        &reply,
        "research",
        gemini_text(
            "Northwind builds payment rails for small businesses and serves 2,000 merchants. Its mission is simple, reliable payouts.",
        ),
    );
    answer_with(
        &reply,
        "",
        gemini_says(json!([
            { "id": "q0", "needsUser": false, "answer": "Northwind serves 2,000 merchants, and I built payment services in Go." },
        ])),
    );
    let ask = json!({
        "url": "https://ats.rippling.com/northwind/jobs/123/apply?step=application",
        "title": "Backend Engineer",
        "company": company,
        "questions": [{ "id": "q0", "label": "Why do you want to join us?", "kind": "long" }],
    });
    let res = ext
        .json(Method::POST, "/api/autofill/draft", ask.clone())
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    // The research number may be used: it came from the lookup, not invented.
    assert_eq!(
        res.json()["drafts"][0]["answer"],
        "Northwind serves 2,000 merchants, and I built payment services in Go."
    );
    let calls = seen.lock().unwrap().clone();
    assert_eq!(calls.len(), 2, "one lookup, then one draft");
    let lookup = calls[0].2.to_string();
    assert!(lookup.contains("google_search") && lookup.contains(&company));
    assert!(lookup.contains("ats.rippling.com/northwind") && !lookup.contains("step=application"));
    assert!(
        !lookup.contains("payment services in Go handling"),
        "nothing about the candidate goes to the search"
    );
    let draft = calls[1].2.to_string();
    assert!(
        draft.contains("companyResearch") && draft.contains("payment rails for small businesses")
    );

    // Cached: the next form for this company makes no new lookup.
    let res = ext.json(Method::POST, "/api/autofill/draft", ask).await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(seen.lock().unwrap().len(), 3);

    // No "why us" question: no lookup.
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            json!({
                "url": "https://x.example/2",
                "title": "Backend Engineer",
                "company": unique("Other"),
                "questions": [{ "id": "q0", "label": "Describe a project you built", "kind": "long" }],
            }),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    let calls = seen.lock().unwrap().clone();
    assert_eq!(calls.len(), 4);
    assert!(calls[3].2.get("tools").is_none());
}

// ---------------------------------------------------------------------------
// "Your story" (/api/me/story) and drafts from Groq

const GROQ_KEY: &str = "gsk_test_key_not_real";
/// What a fake Groq got: (path, `Authorization`, JSON body).
type GroqSeen = std::sync::Arc<std::sync::Mutex<Vec<(String, Option<String>, Value)>>>;
/// The status and body a fake Groq answers with.
type GroqReply = std::sync::Arc<std::sync::Mutex<(u16, Value)>>;

async fn fake_groq() -> (String, GroqSeen, GroqReply) {
    let seen: GroqSeen = Default::default();
    let reply: GroqReply = std::sync::Arc::new(std::sync::Mutex::new((200, json!({}))));
    let (got, answer) = (seen.clone(), reply.clone());
    let app = Router::new().fallback(
        move |uri: axum::http::Uri, headers: HeaderMap, body: axum::body::Bytes| {
            let (got, answer) = (got.clone(), answer.clone());
            async move {
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
                got.lock()
                    .unwrap()
                    .push((uri.path().to_owned(), auth, json));
                let (status, body) = answer.lock().unwrap().clone();
                (StatusCode::from_u16(status).unwrap(), axum::Json(body))
            }
        },
    );
    (serve(app).await, seen, reply)
}

/// A chat completion whose content is `answers` as JSON.
fn groq_says(answers: Value) -> (u16, Value) {
    (
        200,
        json!({
            "choices": [{
                "finish_reason": "stop",
                "message": { "role": "assistant", "content": json!({ "answers": answers }).to_string() },
            }],
            "usage": { "prompt_tokens": 10, "completion_tokens": 5 },
        }),
    )
}

#[tokio::test]
async fn the_story_is_saved_encrypted_and_only_its_owner_sees_it() {
    let Some(app) = app() else { return };
    let mut alice = Browser::new(&app);
    alice.sign_in().await;
    let empty = alice.get("/api/me/story").await;
    assert_eq!(empty.status, StatusCode::OK);
    assert_eq!(empty.json()["user"], "");
    assert!(empty.json()["updatedAt"].is_null());

    let story = json!({
        "user": "alice-secret-background: new grad aiming for backend roles.",
        "soul": "Plain and direct.",
        "stories": "## A hard bug\nI traced an outage to a stale cache.",
        "notes": "",
    });
    let saved = alice
        .json(Method::PUT, "/api/me/story", story.clone())
        .await;
    assert_eq!(
        saved.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    assert_eq!(saved.json()["user"], story["user"]);
    assert!(saved.json()["updatedAt"].is_string());
    assert_eq!(
        alice.get("/api/me/story").await.json()["stories"],
        story["stories"]
    );
    // Encrypted at rest.
    let rows: Vec<Vec<u8>> = sqlx::query_scalar("SELECT story_data FROM user_stories")
        .fetch_all(&app.pool)
        .await
        .unwrap();
    assert!(!rows.is_empty());
    assert!(
        rows.iter()
            .all(|r| !String::from_utf8_lossy(r).contains("alice-secret-background"))
    );

    // Too long, or no CSRF header: refused.
    let long = alice
        .json(
            Method::PUT,
            "/api/me/story",
            json!({ "user": "x".repeat(12_001) }),
        )
        .await;
    assert_eq!(long.status, StatusCode::BAD_REQUEST);
    alice.csrf = false;
    let forged = alice
        .json(Method::PUT, "/api/me/story", json!({ "user": "forged" }))
        .await;
    assert_eq!(forged.status, StatusCode::FORBIDDEN);
    alice.csrf = true;

    // Bob sees only his own; the extension's token can't read anyone's.
    let mut bob = Browser::new(&app);
    bob.sign_in().await;
    assert_eq!(bob.get("/api/me/story").await.json()["user"], "");
    bob.json(
        Method::PUT,
        "/api/me/story",
        json!({ "user": "bob's plan" }),
    )
    .await;
    assert_eq!(
        alice.get("/api/me/story").await.json()["user"],
        story["user"]
    );
    let mut ext = Browser::new(&app);
    ext.bearer = Some(extension_token(&app).await);
    ext.csrf = false;
    assert_eq!(
        ext.get("/api/me/story").await.status,
        StatusCode::UNAUTHORIZED
    );

    // In the account export; four empty documents delete it.
    let export = alice.get("/api/me/export").await;
    assert!(String::from_utf8_lossy(&export.body).contains("alice-secret-background"));
    let cleared = alice
        .json(
            Method::PUT,
            "/api/me/story",
            json!({ "user": " ", "soul": "", "stories": "", "notes": "" }),
        )
        .await;
    assert_eq!(cleared.status, StatusCode::OK);
    assert!(alice.get("/api/me/story").await.json()["updatedAt"].is_null());
}

#[tokio::test]
async fn groq_drafts_first_with_the_story_and_gemini_takes_over_when_it_fails() {
    let (gemini_url, gemini_seen, gemini_reply) = fake_gemini().await;
    let (groq_url, groq_seen, groq_reply) = fake_groq().await;
    let Some(app) = gemini_app(&gemini_url, move |c| {
        c.drafts.groq_key = Some(GROQ_KEY.into());
        c.drafts.groq_base = groq_url;
    }) else {
        return;
    };
    let (mut web, mut ext, _) = drafting_user(&app).await;
    assert_eq!(
        ext.get("/api/health").await.json()["draftProviders"],
        json!(["groq", "gemini"])
    );
    let saved = web
        .json(
            Method::PUT,
            "/api/me/story",
            json!({
                "user": "I want to build developer tools at a payments company.",
                "soul": "Plain and direct.",
                "stories": "## Debugging under pressure\nI traced a night-time outage to a stale cache.",
            }),
        )
        .await;
    assert_eq!(saved.status, StatusCode::OK);

    // Groq answers: its draft is used and Gemini isn't asked.
    *groq_reply.lock().unwrap() = groq_says(json!([{
        "id": "q0", "needsUser": false, "reason": "",
        "answer": "I want to build developer tools at a payments company, and I built payment services in Go."
    }]));
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/groq"),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let body = res.json();
    assert_eq!(
        body["model"],
        format!("groq:{}", accounts::groq::DEFAULT_MODEL)
    );
    assert!(
        body["drafts"][0]["answer"]
            .as_str()
            .unwrap()
            .starts_with("I want to build developer tools")
    );
    assert!(gemini_seen.lock().unwrap().is_empty());
    let calls = groq_seen.lock().unwrap().clone();
    assert_eq!(calls.len(), 1);
    let (path, auth, sent) = &calls[0];
    assert_eq!(path, "/chat/completions");
    assert_eq!(auth.as_deref(), Some(format!("Bearer {GROQ_KEY}").as_str()));
    assert_eq!(sent["model"], accounts::groq::DEFAULT_MODEL);
    assert_eq!(sent["response_format"]["type"], "json_schema");
    let prompt = sent["messages"][1]["content"].as_str().unwrap();
    assert!(
        prompt.contains("Debugging under pressure")
            && prompt.contains("developer tools at a payments company")
    );
    assert!(!prompt.contains("jane.doe@example.com"));

    // Groq rate-limited: Gemini answers instead.
    *groq_reply.lock().unwrap() = (
        429,
        json!({ "error": { "type": "tokens", "code": "rate_limit_exceeded", "message": "slow down" } }),
    );
    answer_with(
        &gemini_reply,
        "",
        gemini_says(
            json!([{ "id": "q0", "needsUser": false, "answer": "I want to build payment services in Go." }]),
        ),
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/fallback"),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["model"], TEST_MODELS[0]);
    assert_eq!(gemini_seen.lock().unwrap().len(), 1);

    // Groq answers something that isn't the JSON asked for: Gemini again.
    *groq_reply.lock().unwrap() = (
        200,
        json!({ "choices": [{ "finish_reason": "stop", "message": { "content": "Sure! Here are your answers." } }] }),
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/not-json"),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["model"], TEST_MODELS[0]);
}

#[tokio::test]
async fn groq_alone_is_enough_and_its_failure_is_a_503() {
    let (groq_url, _, groq_reply) = fake_groq().await;
    let Some(app) = app_with(move |c| {
        c.drafts.groq_key = Some(GROQ_KEY.into());
        c.drafts.groq_base = groq_url;
        c.drafts.research = false;
        c.drafts.board_pages = false;
        c.drafts.per_day = i64::MAX / 2;
    }) else {
        return;
    };
    let (_web, mut ext, _) = drafting_user(&app).await;
    assert_eq!(
        ext.get("/api/health").await.json()["draftProviders"],
        json!(["groq"])
    );
    *groq_reply.lock().unwrap() = groq_says(json!([{
        "id": "q0", "needsUser": false, "reason": "", "answer": "I want to build payment services in Go."
    }]));
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/alone"),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.json()["drafts"][0]["answer"],
        "I want to build payment services in Go."
    );
    *groq_reply.lock().unwrap() = (503, json!({ "error": { "type": "unavailable" } }));
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            one_question("https://x.example/alone2"),
        )
        .await;
    assert_eq!(res.status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(res.json()["error"].as_str().unwrap().contains("busy"));
}

#[tokio::test]
async fn choice_questions_are_answered_with_one_of_their_options() {
    let (url, seen, reply) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |_| {}) else {
        return;
    };
    let (_web, mut ext, _) = drafting_user(&app).await;
    answer_with(
        &reply,
        "",
        gemini_says(json!([
            { "id": "q0", "needsUser": false, "answer": "no" },
            { "id": "q1", "needsUser": false, "answer": "Maybe" },
        ])),
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/draft",
            json!({
                "url": "https://x.example/choice",
                "title": "Backend Engineer",
                "questions": [
                    { "id": "q0", "label": "Have you ever worked for Flatiron Health before?", "kind": "choice", "options": ["Yes", "No"] },
                    { "id": "q1", "label": "Do you have relatives at Flatiron Health?", "kind": "choice", "options": ["Yes", "No"] },
                    { "id": "q2", "label": "Do you require visa sponsorship?", "kind": "choice", "options": ["Yes", "No"] },
                    { "id": "q3", "label": "Pick one", "kind": "choice", "options": ["Only"] },
                ],
            }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let body = res.json();
    assert_eq!(body["drafts"], json!([{ "id": "q0", "answer": "No" }]));
    let skipped = |id: &str| {
        body["skipped"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .map(|s| s["reason"].as_str().unwrap().to_owned())
            .unwrap_or_default()
    };
    assert!(skipped("q1").contains("options"));
    assert!(skipped("q2").contains("Only you"));
    assert!(skipped("q3").contains("two options"));
    let sent = seen.lock().unwrap().last().unwrap().2.clone();
    let sent = sent["contents"][0]["parts"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(sent.contains("\"options\":[\"Yes\",\"No\"]") && sent.contains("\"preferences\""));
    assert!(
        !sent.contains("visa sponsorship"),
        "never sent to the model"
    );
}

// ---------------------------------------------------------------------------
// Talking to the board: Siri and the board's own box (voice.rs, 017)

/// A word no other test's job titles have: letters only, so speech reads
/// it as one word.
fn spoken_tag() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    let letters: String = hex
        .chars()
        .map(|c| match c.to_digit(16) {
            Some(d) => char::from(b'g' + d as u8),
            None => c,
        })
        .take(8)
        .collect();
    format!("zz{letters}")
}

async fn talk(b: &mut Browser<'_>, path: &str, text: &str) -> Value {
    ok_json(&b.json(Method::POST, path, json!({ "text": text })).await)
}

#[tokio::test]
async fn siri_lists_jobs_queues_them_by_time_and_number_and_answers_the_agent() {
    let Some(app) = app_with(|c| c.notify.site_url = "https://board.example".into()) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let made = a
        .json(Method::POST, "/api/me/voice-tokens", json!({}))
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let made = made.json();
    assert_eq!(made["info"]["label"], "Siri");
    assert_eq!(made["info"]["scopes"], json!(["voice"]));
    assert_eq!(made["endpoint"], "https://board.example/api/voice");
    let token = made["token"].as_str().unwrap().to_owned();
    let mut siri = bearer_browser(&app, &token);

    // Opening the conversation.
    let hello = talk(&mut siri, "/api/voice", "").await;
    assert!(
        hello["speech"].as_str().unwrap().starts_with("Hi!"),
        "{hello}"
    );
    assert_eq!(hello["expectsReply"], true);

    // "Show me the … jobs from the past hour": three, newest first.
    let tag = spoken_tag();
    let mut ids = Vec::new();
    for n in 0..3 {
        ids.push(
            insert_job(
                &app.pool,
                &unique("Voiceco"),
                &format!("{tag} Engineer {n}"),
            )
            .await,
        );
    }
    let shown = talk(
        &mut siri,
        "/api/voice",
        &format!("show me {tag} jobs from the past hour"),
    )
    .await;
    let speech = shown["speech"].as_str().unwrap();
    assert!(
        speech.contains(&format!("I found 3 {tag} jobs from the last hour")),
        "{speech}"
    );
    assert!(
        speech.contains("Number 1:") && speech.contains("Number 3:"),
        "{speech}"
    );
    let listed: Vec<i64> = shown["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|j| j["id"].as_i64().unwrap())
        .collect();
    assert_eq!(listed.len(), 3);
    assert!(ids.iter().all(|id| listed.contains(&i64::from(*id))));

    // "Queue number 2": that one, from the list just read out.
    let one = talk(&mut siri, "/api/voice", "queue number two").await;
    assert!(
        one["speech"]
            .as_str()
            .unwrap()
            .starts_with("Done. I queued"),
        "{one}"
    );
    assert!(
        one["speech"]
            .as_str()
            .unwrap()
            .contains("set up the apply agent"),
        "no agent yet: {one}"
    );
    let queue = a.get("/api/me/queue").await.json();
    assert_eq!(queue["items"].as_array().unwrap().len(), 1);
    assert_eq!(queue["items"][0]["jobId"].as_i64(), Some(listed[1]));
    assert_eq!(queue["items"][0]["addedVia"], "voice");

    // "Queue them": the rest; the one already queued is said so.
    let rest = talk(&mut siri, "/api/voice", "queue them").await;
    let speech = rest["speech"].as_str().unwrap();
    assert!(speech.contains("I queued 2 jobs"), "{speech}");
    assert!(speech.contains("1 was already in your queue"), "{speech}");

    // "Queue all … jobs from today": twelve more, so it asks first.
    for n in 0..12 {
        insert_job(
            &app.pool,
            &unique("Batchco"),
            &format!("{tag} Developer {n}"),
        )
        .await;
    }
    let offer = talk(
        &mut siri,
        "/api/voice",
        &format!("Q all the {tag} jobs from today"),
    )
    .await;
    let speech = offer["speech"].as_str().unwrap();
    assert!(speech.contains("that aren't in your queue yet"), "{speech}");
    assert!(speech.contains("Should I queue all 12?"), "{speech}");
    assert_eq!(
        a.get("/api/me/queue").await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        3,
        "nothing queued before the yes"
    );
    let yes = talk(&mut siri, "/api/voice", "yes").await;
    assert!(
        yes["speech"].as_str().unwrap().contains("I queued 12 jobs"),
        "{yes}"
    );
    assert_eq!(
        a.get("/api/me/queue").await.json()["items"]
            .as_array()
            .unwrap()
            .len(),
        15
    );
    let again = talk(&mut siri, "/api/voice", "yes").await;
    assert!(
        again["speech"].as_str().unwrap().starts_with("Okay."),
        "the offer is gone: {again}"
    );

    // The queue, out loud.
    let status = talk(&mut siri, "/api/voice", "what's in my queue").await;
    assert!(
        status["speech"]
            .as_str()
            .unwrap()
            .contains("15 waiting for the apply agent"),
        "{status}"
    );

    // The agent is stuck on one: its question is read out and answered.
    let agent_tok = agent_token(&mut a).await;
    let mut agent = bearer_browser(&app, &agent_tok);
    let item = queue["items"][0]["id"].as_str().unwrap().to_owned();
    ok_json(
        &agent
            .json(
                Method::POST,
                &format!("/api/agent/queue/{item}"),
                json!({
                    "status": "needs_you",
                    "questions": [{ "label": "Are you willing to relocate", "required": true }],
                }),
            )
            .await,
    );
    let asked = talk(&mut siri, "/api/voice", "what questions do you have").await;
    let speech = asked["speech"].as_str().unwrap();
    assert!(speech.contains("Are you willing to relocate?"), "{speech}");
    assert!(speech.contains("say skip"), "{speech}");
    let saved = talk(&mut siri, "/api/voice", "Yes, anywhere in the US").await;
    let speech = saved["speech"].as_str().unwrap();
    assert!(speech.starts_with("Saved."), "{speech}");
    assert!(speech.contains("back with the apply agent"), "{speech}");
    let mine = a.get("/api/me/queue").await.json();
    let back = mine["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == item.as_str())
        .unwrap()
        .clone();
    assert_eq!(back["status"], "queued");
    assert_eq!(back["note"], "Answered by voice");
    let bank = a.get("/api/me/answers").await.json().to_string();
    assert!(bank.contains("Yes, anywhere in the US"), "{bank}");
    let dup = talk(&mut siri, "/api/voice", "queue number 1").await;
    assert!(
        dup["speech"]
            .as_str()
            .unwrap()
            .contains("already in your queue"),
        "{dup}"
    );
    // The agent has called in, so a new job is said to be on its way.
    insert_job(&app.pool, &unique("Lateco"), &format!("{tag} Intern")).await;
    let late = talk(
        &mut siri,
        "/api/voice",
        &format!("queue the {tag} jobs from the past hour"),
    )
    .await;
    let speech = late["speech"].as_str().unwrap();
    assert!(speech.contains("I queued"), "{speech}");
    assert!(speech.contains("Your apply agent is running"), "{speech}");

    // The board's own box talks the same way, with the cookie.
    let help = talk(&mut a, "/api/me/voice", "help").await;
    assert!(
        help["speech"].as_str().unwrap().starts_with("You can say"),
        "{help}"
    );
    let bye = talk(&mut siri, "/api/voice", "that's all").await;
    assert_eq!(bye["expectsReply"], false);

    // Tokens reach only their own routes.
    let mut wrong = bearer_browser(&app, &agent_tok);
    let res = wrong
        .json(Method::POST, "/api/voice", json!({ "text": "show jobs" }))
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert!(
        res.json()["speech"]
            .as_str()
            .unwrap()
            .contains("voice token")
    );
    assert_eq!(
        siri.get("/api/agent/queue").await.status,
        StatusCode::UNAUTHORIZED,
        "a voice token can't act as the agent"
    );
    assert_eq!(
        siri.get("/api/autofill/profile").await.status,
        StatusCode::UNAUTHORIZED,
        "nor read the profile"
    );
    // Someone else's voice token sees only their own queue.
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let b_token = b
        .json(
            Method::POST,
            "/api/me/voice-tokens",
            json!({ "label": "Bob's phone" }),
        )
        .await
        .json()["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut bob = bearer_browser(&app, &b_token);
    let empty = talk(&mut bob, "/api/voice", "status").await;
    assert!(
        empty["speech"].as_str().unwrap().contains("queue is empty"),
        "{empty}"
    );
    let none = talk(&mut bob, "/api/voice", "queue number 1").await;
    assert!(
        none["speech"]
            .as_str()
            .unwrap()
            .starts_with("Ask me for jobs first"),
        "{none}"
    );
}

// ---------------------------------------------------------------------------
// AI resume match (Gemini embeddings in pgvector, and the AI review)

/// A fake Gemini for the AI match. A text's vector says what it's about
/// (payments, PyTorch, and a part every text shares); a review calls the
/// first resume sent the clear fit, quoting it, and invents a quote for it
/// too (which the server must drop).
async fn fake_ai_match() -> (String, GeminiSeen) {
    fake_ai_match_with(false).await
}

/// Like [`fake_ai_match`]; with `gemini_busy`, Gemini answers every review
/// with 429, and Workers AI (`/ai/run/` with `messages`) answers it instead.
async fn fake_ai_match_with(gemini_busy: bool) -> (String, GeminiSeen) {
    let seen: GeminiSeen = Default::default();
    let got = seen.clone();
    let app = Router::new().fallback(
        move |uri: axum::http::Uri, headers: HeaderMap, body: axum::body::Bytes| {
            let got = got.clone();
            async move {
                let key = headers
                    .get("x-goog-api-key")
                    .or_else(|| headers.get("authorization"))
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                got.lock()
                    .unwrap()
                    .push((uri.to_string(), key, json.clone()));
                let vector = |text: &str, dims: usize| {
                    let text = text.to_lowercase();
                    let mut v = vec![0.0f32; dims];
                    v[0] = if text.contains("payment") { 1.0 } else { 0.0 };
                    v[1] = if text.contains("pytorch") { 1.0 } else { 0.0 };
                    v[2] = 0.3;
                    v
                };
                let review = json!({
                    "requirements": [
                        { "id": "q1", "text": "Go payment services", "tier": "must", "weight": 3 },
                        { "id": "q2", "text": "Kafka", "tier": "must", "weight": 2 },
                        { "id": "q3", "text": "Kubernetes", "tier": "nice", "weight": 1 },
                    ],
                    "resumes": [
                        { "id": "r1", "verdict": "A clear fit for the payments work.", "checks": [
                            { "req": "q1", "evidence": "Built payment services in Go handling 2M requests", "status": "met" },
                            { "req": "q2", "evidence": "Ran Kafka clusters at a bank for five years", "status": "met" },
                            { "req": "q3", "evidence": "", "status": "not_met" },
                        ] },
                        { "id": "r2", "verdict": "Mostly machine learning.", "checks": [
                            { "req": "q1", "evidence": "", "status": "not_met" },
                            { "req": "q2", "evidence": "", "status": "not_met" },
                            { "req": "q3", "evidence": "", "status": "not_met" },
                        ] },
                    ],
                    "pick": "r1",
                    "why": "It shows the backend work this job asks for.",
                });
                let reply = if uri.path().contains("/ai/run/") && json.get("messages").is_some() {
                    // Workers AI text generation, JSON mode: an object.
                    json!({ "success": true, "result": { "response": review } })
                } else if uri.path().contains("/ai/run/") {
                    // Cloudflare Workers AI (bge-m3: 1,024 numbers).
                    let texts = json["text"].as_array().cloned().unwrap_or_default();
                    let data: Vec<Value> = texts
                        .iter()
                        .map(|t| json!(vector(t.as_str().unwrap_or(""), 1024)))
                        .collect();
                    json!({ "success": true, "result": { "shape": [texts.len(), 1024], "data": data } })
                } else if uri.path().ends_with(":batchEmbedContents") {
                    let requests = json["requests"].as_array().cloned().unwrap_or_default();
                    let vectors: Vec<Value> = requests
                        .iter()
                        .map(|r| {
                            let text = r["content"]["parts"][0]["text"].as_str().unwrap_or("");
                            let dims = r["outputDimensionality"].as_u64().unwrap_or(1024) as usize;
                            json!({ "values": vector(text, dims) })
                        })
                        .collect();
                    json!({ "embeddings": vectors })
                } else if gemini_busy {
                    let busy = json!({ "error": { "code": 429, "status": "RESOURCE_EXHAUSTED" } });
                    return (StatusCode::TOO_MANY_REQUESTS, axum::Json(busy));
                } else {
                    json!({ "candidates": [{ "finishReason": "STOP",
                        "content": { "parts": [{ "text": review.to_string() }] } }] })
                };
                (StatusCode::OK, axum::Json(reply))
            }
        },
    );
    (serve(app).await, seen)
}

/// The AI match tests take turns: a job has one vector, for one model, and
/// each test's cron embeds the whole board with its own.
static AI_MATCH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn calls(seen: &GeminiSeen, method: &str) -> usize {
    seen.lock()
        .unwrap()
        .iter()
        .filter(|(path, _, _)| path.contains(method))
        .count()
}

#[tokio::test]
async fn the_ai_match_embeds_reviews_and_searches() {
    let _turn = AI_MATCH.lock().await;
    let (url, seen) = fake_ai_match().await;
    let Some(app) = gemini_app(&url, |c| {
        c.cron_secret = Some("a-long-enough-cron-secret".into());
        // The day's count outlives a test run (the local compose volume).
        c.embed.cron_texts_per_day = i64::MAX / 2;
    }) else {
        return;
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let backend = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let ml = upload_id(&mut web, "ml.docx", ML_LINES, "ML Engineer").await;
    let (job, _) = insert_described_job(&app.pool, "Backend Engineer, Payments", BACKEND_JD).await;

    // The match has the semantic part, from one embedding call.
    let res = web.get(&format!("/api/me/jobs/{job}/match")).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let m = res.json();
    assert_eq!(m["ai"]["semantic"], true, "{m:#}");
    assert_eq!(m["ai"]["model"], "gemini-embedding-2");
    assert_eq!(m["resumes"][0]["id"], backend.as_str());
    assert_eq!(m["resumes"][0]["parts"]["semantic"], 1.0);
    let ml_part = m["resumes"][1]["parts"]["semantic"].as_f64().unwrap();
    assert!(ml_part < 1.0, "{m:#}");
    assert_eq!(calls(&seen, ":batchEmbedContents"), 1);
    // The resume was sent without its email, the job as a document.
    {
        let log = seen.lock().unwrap();
        let embed = log
            .iter()
            .find(|(p, _, _)| p.contains(":batchEmbedContents"))
            .unwrap();
        let sent = embed.2.to_string();
        assert!(!sent.contains("jane.doe@example.com"), "{sent}");
        assert!(
            sent.contains("title: Backend Engineer, Payments | text:"),
            "{sent}"
        );
        assert_eq!(embed.1.as_deref(), Some(GEMINI_KEY));
    }
    let job_vectors: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM job_embeddings WHERE job_id = $1")
            .bind(job)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_eq!(job_vectors, 1);
    let resume_vectors: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM resumes WHERE id IN ($1::uuid, $2::uuid) AND embedding IS NOT NULL",
    )
    .bind(&backend)
    .bind(&ml)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(resume_vectors, 2, "resume vectors are stored (encrypted)");

    // A second look reuses every vector.
    let again = web.get(&format!("/api/me/jobs/{job}/match")).await.json();
    assert_eq!(again["resumes"][0]["parts"]["semantic"], 1.0);
    assert_eq!(calls(&seen, ":batchEmbedContents"), 1);

    // The AI review: checked, cached.
    let path = format!("/api/me/jobs/{job}/match/review");
    let res = web.json(Method::POST, &path, json!({})).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let r = res.json();
    assert_eq!(r["status"], "ok", "{r:#}");
    assert_eq!(r["cached"], false);
    assert_eq!(r["pick"], backend.as_str());
    assert_eq!(r["resumes"][0]["id"], backend.as_str());
    assert_eq!(r["resumes"][0]["title"], "Backend SWE");
    // The fit is made from the judgments, not given by the model: one
    // must-have only partly met (its quote was invented) and the years
    // asked (1) not shown keep it well under "good".
    let fit = r["resumes"][0]["fit"].as_u64().unwrap();
    assert!(fit > 0 && fit < 70, "{r:#}");
    assert!(r["resumes"][1]["fit"].as_u64().unwrap() < fit, "{r:#}");
    let reqs = &r["resumes"][0]["requirements"];
    assert_eq!(reqs[0]["status"], "met");
    assert_eq!(
        reqs[0]["evidence"],
        "Built payment services in Go handling 2M requests"
    );
    assert_eq!(reqs[1]["tier"], "must");
    assert_eq!(
        reqs[1]["status"], "partial",
        "an invented quote doesn't count as met"
    );
    assert_eq!(reqs[1]["evidence"], Value::Null);
    assert_eq!(r["resumes"][0]["eligible"], true);
    {
        let log = seen.lock().unwrap();
        let (_, _, body) = log
            .iter()
            .find(|(p, _, _)| p.contains(":generateContent"))
            .unwrap();
        assert!(!body.to_string().contains("jane.doe@example.com"));
    }
    let r2 = web.json(Method::POST, &path, json!({})).await.json();
    assert_eq!(r2["cached"], true);
    assert_eq!(calls(&seen, ":generateContent"), 1);

    // Jobs that fit the resume, by the vector index.
    let res = web.get(&format!("/api/me/resumes/{backend}/jobs")).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let near = res.json();
    let found = near["jobs"].as_array().unwrap();
    let hit = found
        .iter()
        .find(|j| j["id"] == job)
        .expect("the job is found");
    assert_eq!(hit["fit"], 100);
    assert!(near["searched"].as_i64().unwrap() >= 1);
    let mut eve = Browser::new(&app);
    eve.sign_in().await;
    assert_eq!(
        eve.get(&format!("/api/me/resumes/{backend}/jobs"))
            .await
            .status,
        StatusCode::NOT_FOUND,
        "someone else's resume"
    );

    // New jobs get embedded by the cron.
    let (other, _) = insert_described_job(&app.pool, "ML Engineer", ML_JD).await;
    let mut cron = Browser::new(&app);
    cron.csrf = false;
    assert_eq!(
        cron.json(Method::POST, "/api/cron/embed", json!({}))
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    cron.bearer = Some("a-long-enough-cron-secret".into());
    let res = cron.json(Method::POST, "/api/cron/embed", json!({})).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert!(res.json()["embedded"].as_u64().unwrap() >= 1);
    let embedded: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM job_embeddings WHERE job_id = $1")
        .bind(other)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(embedded, 1);

    // The job list: the reviewed job shows its AI fit, the other the rule
    // score; nothing new goes to the AI.
    let before = seen.lock().unwrap().len();
    let list = web
        .get(&format!("/api/me/jobs/fit?ids={job},{other},999999999"))
        .await;
    assert_eq!(
        list.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&list.body)
    );
    let list = list.json();
    let scores = &list["scores"];
    assert_eq!(scores[job.to_string()]["source"], "ai", "{list:#}");
    assert_eq!(scores[job.to_string()]["score"].as_u64(), Some(fit));
    assert_eq!(scores[other.to_string()]["source"], "rules", "{list:#}");
    assert!(scores["999999999"].is_null());
    assert_eq!(seen.lock().unwrap().len(), before);

    // Replacing a resume's text forgets its vector and the reviews.
    let reviews: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM match_reviews r JOIN resumes s ON s.user_id = r.user_id WHERE s.id = $1::uuid",
    )
    .bind(&backend)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(reviews, 1);
    let res = web
        .json(
            Method::POST,
            &format!("/api/me/resumes/{backend}/reparse"),
            json!({}),
        )
        .await;
    assert!(
        res.status.is_success(),
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let (vector, reviews): (bool, i64) = sqlx::query_as(
        "SELECT s.embedding IS NULL,
                (SELECT COUNT(*) FROM match_reviews r WHERE r.user_id = s.user_id)
         FROM resumes s WHERE s.id = $1::uuid",
    )
    .bind(&backend)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert!(
        vector && reviews == 0,
        "vector cleared: {vector}, reviews left: {reviews}"
    );

    // Turned off on the Profile: rules only, nothing sent.
    let mut profile = web.get("/api/me/profile").await.json();
    assert_eq!(profile["profile"]["ai"]["resumeMatch"], Value::Null);
    profile["profile"]["ai"]["resumeMatch"] = json!(false);
    let version = profile["version"].clone();
    let saved = web
        .json(
            Method::PUT,
            "/api/me/profile",
            json!({ "profile": profile["profile"], "version": version }),
        )
        .await;
    assert_eq!(
        saved.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    let before = seen.lock().unwrap().len();
    let off = web.get(&format!("/api/me/jobs/{job}/match")).await.json();
    assert_eq!(off["ai"]["allowed"], false);
    assert_eq!(off["ai"]["semantic"], false);
    assert_eq!(off["resumes"][0]["parts"]["semantic"], Value::Null);
    assert_eq!(
        web.json(Method::POST, &path, json!({})).await.json()["status"],
        "off"
    );
    assert_eq!(seen.lock().unwrap().len(), before, "nothing went to Gemini");
}

const CF_ACCOUNT: &str = "0123456789abcdef0123456789abcdef";
const CF_TOKEN: &str = "test-cloudflare-token-not-real";

#[tokio::test]
async fn the_ai_match_embeds_with_cloudflare_when_set() {
    let _turn = AI_MATCH.lock().await;
    // Gemini is busy: the review falls back to Workers AI.
    let (url, seen) = fake_ai_match_with(true).await;
    let cf = url.clone();
    let Some(app) = gemini_app(&url, move |c| {
        c.cron_secret = Some("a-long-enough-cron-secret".into());
        c.embed.cf_account = Some(CF_ACCOUNT.into());
        c.embed.cf_token = Some(CF_TOKEN.into());
        c.embed.cf_base = cf;
        c.embed.cron_chars_per_day = i64::MAX / 2;
    }) else {
        return;
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let backend = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    upload_id(&mut web, "ml.docx", ML_LINES, "ML Engineer").await;
    let (job, _) = insert_described_job(&app.pool, "Backend Engineer, Payments", BACKEND_JD).await;

    let m = web.get(&format!("/api/me/jobs/{job}/match")).await.json();
    assert_eq!(m["ai"]["semantic"], true, "{m:#}");
    assert_eq!(m["ai"]["model"], "@cf/baai/bge-m3");
    assert_eq!(m["resumes"][0]["id"], backend.as_str());
    assert_eq!(m["resumes"][0]["parts"]["semantic"], 1.0);
    assert_eq!(calls(&seen, ":batchEmbedContents"), 0, "Gemini isn't asked");
    {
        let log = seen.lock().unwrap();
        let (path, auth, body) = log
            .iter()
            .find(|(p, _, _)| p.contains("/ai/run/"))
            .expect("Cloudflare was asked");
        assert_eq!(
            path,
            &format!("/client/v4/accounts/{CF_ACCOUNT}/ai/run/@cf/baai/bge-m3")
        );
        assert_eq!(auth.as_deref(), Some(format!("Bearer {CF_TOKEN}").as_str()));
        let sent = body.to_string();
        assert!(!sent.contains("jane.doe@example.com"), "{sent}");
        // Plain text: no Gemini task prefix.
        assert!(
            !sent.contains("title: ") && !sent.contains("query: "),
            "{sent}"
        );
        assert_eq!(
            body["text"].as_array().unwrap().len(),
            3,
            "the job and both resumes"
        );
    }

    // The cron embeds with Cloudflare too, and says how long to wait.
    insert_described_job(&app.pool, "ML Engineer", ML_JD).await;
    let mut cron = Browser::new(&app);
    cron.csrf = false;
    cron.bearer = Some("a-long-enough-cron-secret".into());
    let res = cron.json(Method::POST, "/api/cron/embed", json!({})).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let r = res.json();
    assert_eq!(r["provider"], "cloudflare", "{r:#}");
    assert_eq!(r["model"], "@cf/baai/bge-m3");
    assert_eq!(r["wait"], 30);
    assert!(r["embedded"].as_u64().unwrap() >= 1, "{r:#}");
    assert_eq!(r["error"], Value::Null);
    assert_eq!(calls(&seen, ":batchEmbedContents"), 0);

    // Jobs that fit the resume, searched with the 1,024-number vectors.
    let near = web
        .get(&format!("/api/me/resumes/{backend}/jobs"))
        .await
        .json();
    assert!(
        near["jobs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|j| j["id"] == job),
        "{near:#}"
    );

    // Gemini answers 429 to the review; Cloudflare's Llama writes it, in
    // the same checked shape.
    let path = format!("/api/me/jobs/{job}/match/review");
    let res = web.json(Method::POST, &path, json!({})).await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let r = res.json();
    assert_eq!(r["status"], "ok", "{r:#}");
    assert_eq!(
        r["model"],
        "cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast"
    );
    assert_eq!(r["pick"], backend.as_str());
    assert_eq!(r["resumes"][0]["requirements"][1]["status"], "partial");
    assert!(
        calls(&seen, ":generateContent") >= 1,
        "Gemini was asked first"
    );
    {
        let log = seen.lock().unwrap();
        let (path, _, body) = log
            .iter()
            .find(|(_, _, b)| b.get("messages").is_some())
            .expect("Workers AI was asked for the review");
        assert!(path.ends_with("/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast"));
        assert_eq!(body["response_format"]["type"], "json_schema");
        let sent = body.to_string();
        assert!(!sent.contains("jane.doe@example.com"), "{sent}");
        assert!(sent.contains("not_met"), "the reply's shape is spelled out");
    }
}

#[tokio::test]
async fn the_ai_match_is_left_out_without_a_key() {
    let Some(app) = app() else { return };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let backend = upload_id(&mut web, "backend.docx", BACKEND_LINES, "Backend SWE").await;
    let (job, _) = insert_described_job(&app.pool, "Backend Engineer", BACKEND_JD).await;
    let m = web.get(&format!("/api/me/jobs/{job}/match")).await.json();
    assert_eq!(m["ai"]["allowed"], false);
    assert_eq!(m["ai"]["semantic"], false);
    assert!(m["resumes"][0]["score"].as_u64().unwrap() > 0);
    let review = web
        .json(
            Method::POST,
            &format!("/api/me/jobs/{job}/match/review"),
            json!({}),
        )
        .await;
    assert_eq!(review.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        web.get(&format!("/api/me/resumes/{backend}/jobs"))
            .await
            .status,
        StatusCode::SERVICE_UNAVAILABLE
    );
}

// ---------------------------------------------------------------------------
// The board's AI check (POST /api/cron/board-check, migrations/022)

/// A fake Groq that answers the board check for every posting it is sent:
/// `verdicts` by id, "unsure" for the rest (other tests' jobs share the
/// database). Records each request's body. Requests naming `refuse` as
/// their model get a 429, as a model out of quota would.
async fn fake_board_groq(
    verdicts: std::collections::HashMap<i64, Value>,
    refuse: &'static str,
) -> (String, std::sync::Arc<std::sync::Mutex<Vec<Value>>>) {
    let seen: std::sync::Arc<std::sync::Mutex<Vec<Value>>> = Default::default();
    let got = seen.clone();
    let verdicts = std::sync::Arc::new(verdicts);
    let app = Router::new().fallback(move |body: axum::body::Bytes| {
        let (got, verdicts) = (got.clone(), verdicts.clone());
        async move {
            let sent: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let user = sent["messages"][1]["content"].as_str().unwrap_or("").to_owned();
            let refused = sent["model"] == json!(refuse);
            got.lock().unwrap().push(sent);
            if refused {
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    axum::Json(json!({ "error": { "code": "rate_limit_exceeded" } })),
                );
            }
            let jobs: Vec<Value> = user
                .lines()
                .filter_map(|l| l.strip_prefix("### id "))
                .filter_map(|n| n.trim().parse::<i64>().ok())
                .map(|id| {
                    verdicts.get(&id).cloned().unwrap_or_else(|| {
                        json!({ "id": id, "us_ok": "unsure", "country": "", "sponsorship": "unstated", "citizenship": false, "evidence": "" })
                    })
                })
                .collect();
            (
                StatusCode::OK,
                axum::Json(json!({
                    "choices": [{
                        "finish_reason": "stop",
                        "message": { "role": "assistant", "content": json!({ "jobs": jobs }).to_string() },
                    }],
                    "usage": { "prompt_tokens": 10, "completion_tokens": 5 },
                })),
            )
        }
    });
    (serve(app).await, seen)
}

/// ai_key, ai_us, ai_country, ai_restriction, ai_note.
type AiRow = (
    Option<String>,
    Option<i16>,
    Option<String>,
    String,
    Option<String>,
);

#[tokio::test]
async fn the_board_check_reads_postings_with_groq_and_keeps_quoted_verdicts() {
    let Some(probe) = app() else { return };
    let (abroad, _) = insert_described_job(
        &probe.pool,
        "Backend Engineer",
        "You will build payment services in Go. This role is fully remote within India.",
    )
    .await;
    // A bare "Remote": the description decides where it is.
    sqlx::query("UPDATE jobs SET location = 'Remote' WHERE id = $1")
        .bind(abroad)
        .execute(&probe.pool)
        .await
        .unwrap();
    let (refuses, _) = insert_described_job(
        &probe.pool,
        "Data Engineer",
        "You will own our pipelines. We are not in a position to offer visa support for this role.",
    )
    .await;
    let (made_up, _) = insert_described_job(
        &probe.pool,
        "Platform Engineer",
        "You will run Kubernetes. Candidates must be authorized to work in the United States.",
    )
    .await;
    let mut verdicts = std::collections::HashMap::new();
    verdicts.insert(
        i64::from(abroad),
        json!({ "id": abroad, "us_ok": "no", "country": "IN", "sponsorship": "unstated", "citizenship": false, "evidence": "fully remote within India" }),
    );
    verdicts.insert(
        i64::from(refuses),
        json!({ "id": refuses, "us_ok": "yes", "country": "US", "sponsorship": "no", "citizenship": false, "evidence": "not in a position to offer visa support" }),
    );
    // A verdict whose quote isn't in the posting hides nothing.
    verdicts.insert(
        i64::from(made_up),
        json!({ "id": made_up, "us_ok": "no", "country": "CA", "sponsorship": "no", "citizenship": true, "evidence": "must live in Toronto, Canada" }),
    );
    // One of the two models is out of quota: the other reads its share.
    let (groq_url, seen) = fake_board_groq(verdicts, "openai/gpt-oss-20b").await;
    let Some(app) = app_with(move |c| {
        c.cron_secret = Some("a-long-enough-cron-secret".into());
        c.drafts.groq_key = Some(GROQ_KEY.into());
        c.drafts.groq_base = groq_url;
    }) else {
        return;
    };

    // Without the secret: refused.
    let mut anon = Browser::new(&app);
    anon.csrf = false;
    let res = anon
        .json(Method::POST, "/api/cron/board-check", json!({}))
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);

    let mut cron = Browser::new(&app);
    cron.csrf = false;
    cron.bearer = Some("a-long-enough-cron-secret".into());
    let read = |id: i32| {
        let pool = app.pool.clone();
        async move {
            sqlx::query_as::<_, AiRow>(
                "SELECT ai_key, ai_us, ai_country, ai_restriction, ai_note FROM jobs WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    // Newest first, 8 a call: a few calls reach this test's jobs whatever
    // other tests added.
    for _ in 0..12 {
        let res = cron
            .json(Method::POST, "/api/cron/board-check", json!({}))
            .await;
        assert_eq!(
            res.status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&res.body)
        );
        assert_eq!(res.json()["error"], Value::Null, "{}", res.json());
        for e in res.json()["errors"].as_array().unwrap() {
            assert!(
                e.as_str().unwrap().starts_with("openai/gpt-oss-20b: "),
                "{e}"
            );
        }
        if read(abroad).await.0.is_some()
            && read(refuses).await.0.is_some()
            && read(made_up).await.0.is_some()
        {
            break;
        }
    }
    let (key, us, country, restriction, note) = read(abroad).await;
    assert!(key.is_some());
    assert_eq!(
        (us, country.as_deref(), restriction.as_str()),
        (Some(0), Some("IN"), "")
    );
    assert_eq!(note.as_deref(), Some("fully remote within India"));
    let (_, us, _, restriction, _) = read(refuses).await;
    assert_eq!((us, restriction.as_str()), (Some(1), "NO_SPONSORSHIP"));
    let (key, us, _, restriction, note) = read(made_up).await;
    assert!(key.is_some());
    assert_eq!((us, restriction.as_str(), note), (None, "", None));

    // Only excerpts were sent, never the whole posting.
    let sent = seen.lock().unwrap().clone();
    let all = sent.iter().map(|b| b.to_string()).collect::<String>();
    assert!(all.contains("fully remote within India"), "{all}");
    assert!(!all.contains("build payment services in Go"), "{all}");
    assert_eq!(
        sent[0]["response_format"]["json_schema"]["strict"],
        json!(true)
    );
    // Spread over the check's models; GPT-OSS without `reasoning_format`.
    // GPT-OSS 120B is reserved for resume tailoring: never sent here.
    let models: std::collections::HashSet<&str> =
        sent.iter().filter_map(|b| b["model"].as_str()).collect();
    for m in &models {
        assert!(
            ["qwen/qwen3.8-27b", "openai/gpt-oss-20b"].contains(m),
            "{m}"
        );
    }
    for b in sent
        .iter()
        .filter(|b| b["model"].as_str().unwrap().contains("gpt-oss"))
    {
        assert!(b.get("reasoning_format").is_none(), "{b}");
        assert_eq!(b["include_reasoning"], json!(false));
    }
    let (abroad_model,): (Option<String>,) =
        sqlx::query_as("SELECT ai_model FROM jobs WHERE id = $1")
            .bind(abroad)
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert_ne!(abroad_model.as_deref(), Some("openai/gpt-oss-20b"));
    assert!(abroad_model.is_some());

    // Read once: a second pass sends nothing new about these jobs.
    let before = seen.lock().unwrap().len();
    cron.json(Method::POST, "/api/cron/board-check", json!({}))
        .await;
    let after = seen.lock().unwrap().clone();
    let again = after[before..]
        .iter()
        .map(|b| b.to_string())
        .collect::<String>();
    assert!(!again.contains(&format!("### id {abroad}\n")), "{again}");
}

/// A fake Groq that answers each request with the next of `replies` (a
/// status and the chat completion's text), and records every request body.
async fn fake_groq_script(
    replies: Vec<(u16, String)>,
) -> (String, std::sync::Arc<std::sync::Mutex<Vec<Value>>>) {
    let seen: std::sync::Arc<std::sync::Mutex<Vec<Value>>> = Default::default();
    let queue = std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(
        replies,
    )));
    let got = seen.clone();
    let app = Router::new().fallback(move |body: axum::body::Bytes| {
        let (got, queue) = (got.clone(), queue.clone());
        async move {
            got.lock()
                .unwrap()
                .push(serde_json::from_slice(&body).unwrap_or(Value::Null));
            let (status, content) = queue
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or((500, String::new()));
            let reply = json!({
                "choices": [{
                    "finish_reason": "stop",
                    "message": { "role": "assistant", "content": content },
                }],
                "usage": { "prompt_tokens": 10, "completion_tokens": 5 },
            });
            (StatusCode::from_u16(status).unwrap(), axum::Json(reply))
        }
    });
    (serve(app).await, seen)
}

#[tokio::test]
async fn siri_with_the_ai_reads_loose_sentences_and_answers_questions_about_a_job() {
    let tag = spoken_tag();
    let (groq_url, seen) = fake_groq_script(vec![
        (
            200,
            json!({ "action": "show", "search": { "minutes": 60, "words": [tag] } }).to_string(),
        ),
        (
            200,
            json!({
                "action": "ask", "target": "numbers", "numbers": [1],
                "question": "Does number 1 need Rust?",
            })
            .to_string(),
        ),
        (
            200,
            "**Yes.** Number 1 asks for three years of Rust.".into(),
        ),
        (200, json!({ "action": "other" }).to_string()),
        // Both voice models fail: the keyword rules answer.
        (500, String::new()),
        (500, String::new()),
    ])
    .await;
    let Some(app) = app_with(|c| {
        c.notify.site_url = "https://board.example".into();
        c.drafts.groq_key = Some(GROQ_KEY.into());
        c.drafts.groq_base = groq_url;
    }) else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let made = a
        .json(Method::POST, "/api/me/voice-tokens", json!({}))
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let token = made.json()["token"].as_str().unwrap().to_owned();
    let mut siri = bearer_browser(&app, &token);
    let rust = insert_job(
        &app.pool,
        &unique("Voiceai"),
        &format!("{tag} Platform Engineer"),
    )
    .await;
    sqlx::query("UPDATE jobs SET description = $1 WHERE id = $2")
        .bind("<p>You have 3+ years of <b>Rust</b>.</p>")
        .bind(rust)
        .execute(&app.pool)
        .await
        .unwrap();

    // A loose sentence: the AI reads it as a search.
    let shown = talk(
        &mut siri,
        "/api/voice",
        &format!("could you pull up the {tag} roles from the past hour for me"),
    )
    .await;
    let speech = shown["speech"].as_str().unwrap();
    assert!(
        speech.contains(&format!("I found 1 {tag} job from the last hour")),
        "{speech}"
    );

    // A question about a job: answered from its posting.
    let answer = talk(&mut siri, "/api/voice", "does the first one need rust").await;
    assert_eq!(
        answer["speech"],
        "Yes. Number 1 asks for three years of Rust. Say queue it to add it, or ask me \
         something else.",
        "{answer}"
    );
    assert_eq!(answer["jobs"][0]["id"], rust);
    {
        let sent = seen.lock().unwrap();
        assert_eq!(sent.len(), 3);
        assert_eq!(
            sent[0]["model"],
            api::voice_ai::DEFAULT_MODELS[0],
            "the first voice model"
        );
        let context = sent[1]["messages"][1]["content"].as_str().unwrap();
        assert!(
            context.contains(&format!("1. {tag} Platform Engineer at Voiceai"))
                && context.ends_with("\"does the first one need rust\""),
            "{context}"
        );
        let posting = sent[2]["messages"][1]["content"].as_str().unwrap();
        assert!(
            posting.contains("3+ years of") && posting.contains("Rust") && !posting.contains("<b>"),
            "{posting}"
        );
    }

    // "Queue it": the job just asked about, and the AI isn't asked.
    let queued = talk(&mut siri, "/api/voice", "queue it").await;
    let speech = queued["speech"].as_str().unwrap();
    assert!(speech.contains("I queued"), "{speech}");
    assert_eq!(seen.lock().unwrap().len(), 3, "a short sure reply");

    // Off topic: no search for "weather".
    let other = talk(&mut siri, "/api/voice", "what's the weather like tomorrow").await;
    assert!(
        other["speech"]
            .as_str()
            .unwrap()
            .starts_with("Sorry, I can only help"),
        "{other}"
    );
    assert_eq!(other["expectsReply"], true);

    // Every voice model failing: the keyword rules answer.
    let help = talk(&mut siri, "/api/voice", "what can you do for me today").await;
    assert!(
        help["speech"].as_str().unwrap().starts_with("You can say"),
        "{help}"
    );
    assert_eq!(seen.lock().unwrap().len(), 6);
}

#[tokio::test]
async fn siri_reads_loose_bodies_and_says_when_no_words_come() {
    let Some(app) = app() else { return };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let made = a
        .json(Method::POST, "/api/me/voice-tokens", json!({}))
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let token = made.json()["token"].as_str().unwrap().to_owned();
    let mut siri = bearer_browser(&app, &token);

    // Greeting, then an empty sentence again right away: the Shortcut
    // isn't passing on what was said. Say so and stop, don't greet again.
    let hello = talk(&mut siri, "/api/voice", "").await;
    assert!(
        hello["speech"].as_str().unwrap().starts_with("Hi!"),
        "{hello}"
    );
    let empty = talk(&mut siri, "/api/voice", "").await;
    let speech = empty["speech"].as_str().unwrap();
    assert!(speech.starts_with("I didn't get any words"), "{speech}");
    assert!(speech.ends_with("It sent these fields: text."), "{speech}");
    assert_eq!(empty["next"], "done");
    // That ended the conversation: the next run is greeted.
    let again = talk(&mut siri, "/api/voice", "").await;
    assert!(
        again["speech"].as_str().unwrap().starts_with("Hi!"),
        "{again}"
    );

    // The words under another name, as a form, or as plain text.
    let help = |res: &Res| {
        let v = ok_json(res);
        assert!(
            v["speech"].as_str().unwrap().starts_with("You can say"),
            "{v}"
        );
    };
    help(
        &siri
            .json(
                Method::POST,
                "/api/voice",
                json!({ "Text": "help", "now": "2026-12-09T10:00:00Z" }),
            )
            .await,
    );
    help(
        &siri
            .send(
                Method::POST,
                "/api/voice",
                Some("application/x-www-form-urlencoded"),
                b"Provided+Input=help".to_vec(),
            )
            .await,
    );
    help(
        &siri
            .send(
                Method::POST,
                "/api/voice",
                Some("text/plain"),
                b"help".to_vec(),
            )
            .await,
    );
}

// ---------------------------------------------------------------------------
// Auto-apply (migrations/023_auto_apply.sql)

/// A board job whose apply link is a Greenhouse application page.
async fn insert_greenhouse_job(pool: &sqlx::PgPool, company: &str) -> i32 {
    let id = insert_job(pool, company, "Software Engineer").await;
    sqlx::query("UPDATE jobs SET apply_url = $2 WHERE id = $1")
        .bind(id)
        .bind(format!(
            "https://job-boards.greenhouse.io/{}/jobs/{id}",
            unique("acme")
        ))
        .execute(pool)
        .await
        .unwrap();
    id
}

/// A signed-in user and their extension.
async fn auto_user(app: &TestApp) -> (Browser<'_>, Browser<'_>) {
    let mut web = Browser::new(app);
    web.sign_in().await;
    let token = autofill_token(&mut web).await;
    let mut ext = Browser::new(app);
    ext.bearer = Some(token);
    ext.csrf = false;
    (web, ext)
}

async fn status_of(pool: &sqlx::PgPool, item: &str) -> String {
    sqlx::query_scalar("SELECT status FROM apply_queue WHERE id = $1::uuid")
        .bind(item)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn a_summary(missing: &[&str]) -> Value {
    json!({
        "version": 1,
        "fields": [
            { "label": "First name", "value": "Jane", "group": "filled", "required": true },
            { "label": "Why do you want to work here?", "value": "I build payment services.", "group": "drafted" },
        ],
        "agreements": [{ "label": "I certify that the information above is true.", "required": true }],
        "missing": missing,
    })
}

#[tokio::test]
async fn fills_reuse_answers_from_work_history_and_lists_without_ai() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let mut profile = web.get("/api/me/profile").await.json();
    profile["profile"]["experience"] = json!([{
        "company": "Acme Corp", "title": "Engineer", "location": "", "startDate": "2022-01",
        "endDate": "", "current": true, "description": ""
    }]);
    let saved = web
        .json(
            Method::PUT,
            "/api/me/profile",
            json!({ "profile": profile["profile"], "version": profile["version"] }),
        )
        .await;
    assert_eq!(
        saved.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    let res = ext
        .json(
            Method::POST,
            "/api/autofill/match-answers",
            json!({
                "company": "Citigroup",
                "questions": [
                    { "id": "m0", "label": "Have you ever been employed by KPMG LLP in the last three years?", "options": ["Yes", "No"] },
                    { "id": "m1", "label": "Have you previously worked for Acme Corp?", "options": ["Yes", "No"] },
                    { "id": "m2", "label": "How did you hear about us?", "options": ["Social Media - LinkedIn", "Referral"], "intended": "LinkedIn" },
                    { "id": "m3", "label": "Will you require visa sponsorship?", "options": ["Yes", "No"] }
                ]
            }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let answers = res.json()["answers"].as_array().unwrap().clone();
    // KPMG isn't in the history: No. Acme is, as the current job: Yes. The
    // list's choice meaning "LinkedIn". Sponsorship: nothing saved, no AI here.
    assert_eq!(answers.len(), 3, "{answers:?}");
    assert_eq!(answers[0]["id"], "m0");
    assert_eq!(answers[0]["value"], "No");
    assert_eq!(answers[0]["how"], "history");
    assert!(answers[0]["note"].as_str().unwrap().contains("KPMG"));
    assert_eq!(answers[1]["id"], "m1");
    assert_eq!(answers[1]["value"], "Yes");
    assert!(answers[1]["note"].as_str().unwrap().contains("current job"));
    assert_eq!(answers[2]["id"], "m2");
    assert_eq!(answers[2]["value"], "Social Media - LinkedIn");
    // Only the extension's token.
    assert_eq!(
        web.json(
            Method::POST,
            "/api/autofill/match-answers",
            json!({ "questions": [] })
        )
        .await
        .status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn the_stuck_page_helper_needs_an_agent_token_and_gemini() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let job = insert_job(&app.pool, &unique("Acme"), "Engineer").await;
    let res = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": job }))
        .await;
    let item = res.json()["item"]["id"].as_str().unwrap().to_owned();
    let body = json!({ "itemId": item, "screenshot": "/9j/AAAA", "problem": "stuck", "fields": [], "buttons": ["Next"] });
    assert_eq!(
        ext.json(Method::POST, "/api/agent/assist", body.clone())
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    let token = agent_token(&mut web).await;
    let mut agent = bearer_browser(&app, &token);
    // No Gemini key on this board: the page goes to the user.
    assert_eq!(
        agent
            .json(Method::POST, "/api/agent/assist", body)
            .await
            .status,
        StatusCode::SERVICE_UNAVAILABLE
    );
}

#[tokio::test]
async fn add_to_queue_is_enough_for_auto_apply_on_a_ready_system() {
    let Some(app) = app_with(|c| c.auto_apply_per_day = 1) else {
        return;
    };
    let (mut web, mut ext) = auto_user(&app).await;
    let ready = insert_greenhouse_job(&app.pool, &unique("Acme")).await;
    let other = insert_job(&app.pool, &unique("Initech"), "Software Engineer").await;
    sqlx::query("UPDATE jobs SET apply_url = $2 WHERE id = $1")
        .bind(other)
        .bind(format!(
            "https://careers.{}.example/jobs/{other}",
            unique("initech")
        ))
        .execute(&app.pool)
        .await
        .unwrap();

    // Plain "Add to queue", no auto: true.
    let mut items = vec![];
    for job in [other, ready] {
        let res = web
            .json(Method::POST, "/api/me/queue", json!({ "jobId": job }))
            .await;
        assert_eq!(res.status, StatusCode::CREATED);
        assert_eq!(res.json()["item"]["autoApply"], false);
        items.push(res.json()["item"]["id"].as_str().unwrap().to_owned());
    }
    let (other_item, ready_item) = (items[0].clone(), items[1].clone());

    // The extension takes the Greenhouse one, which becomes auto-apply's;
    // the other site stays for the apply agent.
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    assert_eq!(next.status, StatusCode::OK);
    assert_eq!(next.json()["item"]["id"], ready_item.as_str());
    assert_eq!(next.json()["item"]["task"], "fill");
    assert_eq!(status_of(&app.pool, &ready_item).await, "filling");
    let auto: bool = sqlx::query_scalar("SELECT auto_apply FROM apply_queue WHERE id = $1::uuid")
        .bind(&ready_item)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(auto);
    assert!(
        ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]
            .is_null()
    );
    assert_eq!(status_of(&app.pool, &other_item).await, "queued");

    // It counts against the day's auto-apply limit (1 here): a second ready
    // job waits in the queue until tomorrow.
    let second = insert_greenhouse_job(&app.pool, &unique("Globex")).await;
    let res = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": second }))
        .await;
    let second_item = res.json()["item"]["id"].as_str().unwrap().to_owned();
    assert!(
        ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]
            .is_null()
    );
    assert_eq!(status_of(&app.pool, &second_item).await, "queued");
}

#[tokio::test]
async fn autofill_profile_reports_agent_connection_and_extension_queue_routes_by_host() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let gh_job = insert_greenhouse_job(&app.pool, &unique("Acme")).await;
    let gh_url: String = sqlx::query_scalar("SELECT apply_url FROM jobs WHERE id = $1")
        .bind(gh_job)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let wd_url = format!(
        "https://{}.wd1.myworkdayjobs.com/en-US/Careers/job/SWE_1",
        unique("acme")
    );

    // No agent token yet: profile reports agent.connected = false.
    let prof = ext.get("/api/autofill/profile").await;
    assert_eq!(prof.status, StatusCode::OK);
    assert_eq!(prof.json()["agent"]["connected"], false);

    // Blocked sites are always refused.
    let blocked = ext
        .json(
            Method::POST,
            "/api/autofill/queue",
            json!({ "url": "https://www.linkedin.com/jobs/view/123", "title": "SWE", "company": "Acme" }),
        )
        .await;
    assert_eq!(blocked.status, StatusCode::BAD_REQUEST);

    // Non-ready site without a connected agent is refused.
    let no_agent = ext
        .json(
            Method::POST,
            "/api/autofill/queue",
            json!({ "url": wd_url, "title": "SWE", "company": "Acme" }),
        )
        .await;
    assert_eq!(no_agent.status, StatusCode::BAD_REQUEST);

    // Ready ATS host queues for extension auto-apply even without an agent.
    let gh = ext
        .json(
            Method::POST,
            "/api/autofill/queue",
            json!({ "url": gh_url, "title": "SWE", "company": "Acme" }),
        )
        .await;
    assert_eq!(gh.status, StatusCode::CREATED);
    assert_eq!(gh.json()["mode"], "extension");
    assert_eq!(gh.json()["item"]["autoApply"], true);

    // Creating an agent token makes agent.connected = true and lets non-ready sites queue for it.
    let tok = web
        .json(
            Method::POST,
            "/api/me/agent-tokens",
            json!({ "label": "PC agent" }),
        )
        .await;
    assert_eq!(tok.status, StatusCode::CREATED);

    let prof2 = ext.get("/api/autofill/profile").await;
    assert_eq!(prof2.status, StatusCode::OK);
    assert_eq!(prof2.json()["agent"]["connected"], true);

    let wd = ext
        .json(
            Method::POST,
            "/api/autofill/queue",
            json!({ "url": wd_url, "title": "SWE", "company": "Acme" }),
        )
        .await;
    assert_eq!(wd.status, StatusCode::CREATED);
    assert_eq!(wd.json()["mode"], "agent");
    assert_eq!(wd.json()["item"]["autoApply"], false);
}

#[tokio::test]
async fn the_agent_hears_how_many_auto_apply_jobs_wait_but_never_which() {
    let Some(app) = app_with(|c| c.auto_apply_per_day = 1) else {
        return;
    };
    let (mut web, mut ext) = auto_user(&app).await;
    let agent = agent_token(&mut web).await;
    let mut pc = bearer_browser(&app, &agent);
    let counts = |listed: &Value| {
        (
            listed["autoApply"]["ready"].as_i64().unwrap(),
            listed["autoApply"]["moving"].as_i64().unwrap(),
        )
    };
    let listed = pc.get("/api/agent/queue").await.json();
    assert_eq!(counts(&listed), (0, 0), "{listed}");

    // A Greenhouse job queued: one for the extension to take, while the
    // agent's list still shows nothing about it.
    let company = unique("Wakeful");
    let ready = insert_greenhouse_job(&app.pool, &company).await;
    let item = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": ready }))
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let listed = pc.get("/api/agent/queue").await;
    let text = String::from_utf8_lossy(&listed.body).to_string();
    assert_eq!(counts(&listed.json()), (1, 1), "{text}");
    assert!(
        !text.contains(&item) && !text.contains(&company) && !text.contains("greenhouse"),
        "{text}"
    );

    // The extension takes it: nothing more to hand out, one under way.
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    assert_eq!(next.json()["item"]["id"], item.as_str());
    assert_eq!(counts(&pc.get("/api/agent/queue").await.json()), (0, 1));

    // Over the day's limit (1 here) another ready job waits for tomorrow:
    // neither ready nor under way, so nothing is woken for it.
    let second = insert_greenhouse_job(&app.pool, &unique("Tomorrow")).await;
    web.json(Method::POST, "/api/me/queue", json!({ "jobId": second }))
        .await;
    assert_eq!(counts(&pc.get("/api/agent/queue").await.json()), (0, 1));

    // Another user's agent hears nothing of them.
    let mut b = Browser::new(&app);
    b.sign_in().await;
    let other = agent_token(&mut b).await;
    let listed = bearer_browser(&app, &other)
        .get("/api/agent/queue")
        .await
        .json();
    assert_eq!(counts(&listed), (0, 0), "{listed}");
}

#[tokio::test]
async fn auto_apply_fills_waits_for_approval_and_submits_only_what_was_approved() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let job = insert_greenhouse_job(&app.pool, &unique("Acme")).await;

    let res = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let item = res.json()["item"]["id"].as_str().unwrap().to_owned();
    assert_eq!(res.json()["item"]["autoApply"], true);
    assert_eq!(res.json()["item"]["status"], "queued");

    // The extension takes it to fill.
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    assert_eq!(next.status, StatusCode::OK);
    assert_eq!(next.json()["item"]["id"], item.as_str());
    assert_eq!(next.json()["item"]["task"], "fill");
    assert!(
        next.json()["item"]["url"]
            .as_str()
            .unwrap()
            .contains("greenhouse.io")
    );
    assert_eq!(status_of(&app.pool, &item).await, "filling");
    // One at a time: nothing else to do.
    assert!(
        ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]
            .is_null()
    );

    // It can't submit what nobody approved.
    let early = ext
        .json(
            Method::POST,
            &format!("/api/autofill/autoapply/{item}/result"),
            json!({ "outcome": "submitted" }),
        )
        .await;
    assert_eq!(early.status, StatusCode::FORBIDDEN);

    // The summary: waiting for the user's approval.
    let saved = ext
        .json(
            Method::PUT,
            &format!("/api/autofill/autoapply/{item}/summary"),
            json!({ "summary": a_summary(&[]) }),
        )
        .await;
    assert_eq!(
        saved.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    assert_eq!(saved.json()["status"], "prepared");
    assert_eq!(saved.json()["hasSummary"], true);
    assert!(
        ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]
            .is_null(),
        "prepared waits for the user"
    );

    // The user reads it; the summary is stored encrypted.
    let shown = web.get(&format!("/api/me/queue/{item}/summary")).await;
    assert_eq!(shown.status, StatusCode::OK);
    assert_eq!(shown.json()["summary"]["fields"][0]["value"], "Jane");
    let sha = shown.json()["summarySha"].as_str().unwrap().to_owned();
    let raw: Vec<u8> = sqlx::query_scalar("SELECT summary FROM apply_queue WHERE id = $1::uuid")
        .bind(&item)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(
        !String::from_utf8_lossy(&raw).contains("Jane"),
        "the summary is encrypted"
    );

    // Neither the user by hand nor the extension can approve.
    let by_hand = web
        .json(
            Method::PATCH,
            &format!("/api/me/queue/{item}"),
            json!({ "status": "approved" }),
        )
        .await;
    assert_eq!(by_hand.status, StatusCode::FORBIDDEN);
    let wrong = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": "0".repeat(64) }),
        )
        .await;
    assert_eq!(
        wrong.status,
        StatusCode::CONFLICT,
        "a summary the user didn't read"
    );
    let approved = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": sha }),
        )
        .await;
    assert_eq!(approved.status, StatusCode::OK);
    assert_eq!(approved.json()["status"], "approved");

    // The extension takes it to submit, with the approved summary.
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    assert_eq!(next.json()["item"]["task"], "submit");
    assert_eq!(next.json()["item"]["summarySha"], sha.as_str());
    assert_eq!(
        next.json()["item"]["summary"]["fields"][1]["value"],
        "I build payment services."
    );
    assert_eq!(status_of(&app.pool, &item).await, "submitting");
    let done = ext
        .json(
            Method::POST,
            &format!("/api/autofill/autoapply/{item}/result"),
            json!({ "outcome": "submitted" }),
        )
        .await;
    assert_eq!(
        done.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&done.body)
    );
    assert_eq!(done.json()["status"], "submitted");

    // Every step is in the history.
    let events = web
        .get(&format!("/api/me/queue/{item}/events"))
        .await
        .json();
    let actions: Vec<&str> = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["action"].as_str().unwrap())
        .collect();
    for want in ["auto", "claim", "summary", "approve", "status"] {
        assert!(actions.contains(&want), "{want} in {actions:?}");
    }
    assert!(
        actions.contains(&"refused"),
        "the early submit was logged as refused"
    );
}

#[tokio::test]
async fn auto_apply_stops_for_missing_answers_a_stopped_browser_and_the_daily_limit() {
    let Some(app) = app_with(|c| c.auto_apply_per_day = 2) else {
        return;
    };
    let (mut web, mut ext) = auto_user(&app).await;

    // Never through the job boards that forbid it.
    let plain = insert_job(&app.pool, &unique("Plain"), "Engineer").await;
    sqlx::query("UPDATE jobs SET apply_url = $2 WHERE id = $1")
        .bind(plain)
        .bind(format!(
            "https://www.linkedin.com/jobs/view/{}",
            unique("li")
        ))
        .execute(&app.pool)
        .await
        .unwrap();
    let refused = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": plain, "auto": true }),
        )
        .await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    assert!(
        refused.json()["error"]
            .as_str()
            .unwrap()
            .contains("LinkedIn")
    );

    // A required question it couldn't answer: needs you, with the question.
    let job = insert_greenhouse_job(&app.pool, &unique("Missing")).await;
    let item = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    let saved = ext
        .json(
            Method::PUT,
            &format!("/api/autofill/autoapply/{item}/summary"),
            json!({ "summary": a_summary(&["What is your notice period?"]) }),
        )
        .await;
    assert_eq!(saved.json()["status"], "needs_you");
    assert!(
        saved.json()["note"]
            .as_str()
            .unwrap()
            .contains("notice period")
    );

    // Moved back to "prepared" by hand, it still can't be approved.
    let sha = web
        .get(&format!("/api/me/queue/{item}/summary"))
        .await
        .json()["summarySha"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        web.json(
            Method::PATCH,
            &format!("/api/me/queue/{item}"),
            json!({ "status": "prepared" })
        )
        .await
        .status,
        StatusCode::OK
    );
    let refused = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": sha }),
        )
        .await;
    assert_eq!(refused.status, StatusCode::CONFLICT);
    assert!(
        refused.json()["error"]
            .as_str()
            .unwrap()
            .contains("still empty")
    );

    // Retry: queued again, filled again.
    let retry = web
        .json(
            Method::PATCH,
            &format!("/api/me/queue/{item}"),
            json!({ "status": "queued" }),
        )
        .await;
    assert_eq!(retry.status, StatusCode::OK);
    assert_eq!(
        ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]["task"],
        "fill"
    );

    // A browser that took it and stopped: needs you after a while.
    sqlx::query(
        "UPDATE apply_queue SET claimed_at = now() - interval '40 minutes' WHERE id = $1::uuid",
    )
    .bind(&item)
    .execute(&app.pool)
    .await
    .unwrap();
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    assert!(next.json()["item"].is_null());
    assert_eq!(status_of(&app.pool, &item).await, "needs_you");
    let note = web.get("/api/me/queue").await.json()["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == item.as_str())
        .unwrap()["note"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(note.contains("browser stopped"), "{note}");

    // Two starts a day here: the third is refused.
    let second = insert_greenhouse_job(&app.pool, &unique("Second")).await;
    assert_eq!(
        web.json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": second, "auto": true })
        )
        .await
        .status,
        StatusCode::CREATED
    );
    let third = insert_greenhouse_job(&app.pool, &unique("Third")).await;
    let capped = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": third, "auto": true }),
        )
        .await;
    assert_eq!(capped.status, StatusCode::TOO_MANY_REQUESTS);
    // Adding it without auto-apply still works.
    assert_eq!(
        web.json(Method::POST, "/api/me/queue", json!({ "jobId": third }))
            .await
            .status,
        StatusCode::CREATED
    );
}

#[tokio::test]
async fn auto_apply_is_private_to_its_owner() {
    let Some(app) = app() else { return };
    let (mut alice, mut alice_ext) = auto_user(&app).await;
    let (mut bob, mut bob_ext) = auto_user(&app).await;
    let job = insert_greenhouse_job(&app.pool, &unique("Private")).await;
    let item = alice
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    // Bob's browser never gets Alice's work.
    assert!(
        bob_ext
            .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]
            .is_null()
    );
    alice_ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    alice_ext
        .json(
            Method::PUT,
            &format!("/api/autofill/autoapply/{item}/summary"),
            json!({ "summary": a_summary(&[]) }),
        )
        .await;
    let sha = alice
        .get(&format!("/api/me/queue/{item}/summary"))
        .await
        .json()["summarySha"]
        .as_str()
        .unwrap()
        .to_owned();
    for res in [
        bob.get(&format!("/api/me/queue/{item}/summary")).await,
        bob.json(
            Method::POST,
            &format!("/api/me/queue/{item}/approve"),
            json!({ "summarySha": sha }),
        )
        .await,
        bob.json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({}),
        )
        .await,
        bob_ext
            .json(
                Method::PUT,
                &format!("/api/autofill/autoapply/{item}/summary"),
                json!({ "summary": a_summary(&[]) }),
            )
            .await,
        bob_ext
            .json(
                Method::POST,
                &format!("/api/autofill/autoapply/{item}/result"),
                json!({ "outcome": "needs_you" }),
            )
            .await,
        bob_ext
            .get(&format!("/api/autofill/autoapply/{item}"))
            .await,
        bob.json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "answers": [{ "label": "Q", "value": "A" }] }),
        )
        .await,
    ] {
        assert_eq!(
            res.status,
            StatusCode::NOT_FOUND,
            "{}",
            String::from_utf8_lossy(&res.body)
        );
    }
    assert_eq!(status_of(&app.pool, &item).await, "prepared");
}

#[tokio::test]
async fn answers_typed_on_the_queue_page_go_to_the_next_fill_and_to_open_and_fill() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let job = insert_greenhouse_job(&app.pool, &unique("Answers")).await;
    let item = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let question = "Do you have work authorization to work in that country?";
    ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    let saved = ext
        .json(
            Method::PUT,
            &format!("/api/autofill/autoapply/{item}/summary"),
            json!({ "summary": a_summary(&[question]) }),
        )
        .await;
    assert_eq!(saved.json()["status"], "needs_you");

    // Answered on the Queue page, then filled again with it.
    let retry = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "answers": [{ "label": question, "value": "Yes" }] }),
        )
        .await;
    assert_eq!(
        retry.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&retry.body)
    );
    assert_eq!(retry.json()["status"], "queued");
    let raw: Vec<u8> = sqlx::query_scalar("SELECT answers FROM apply_queue WHERE id = $1::uuid")
        .bind(&item)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(
        !String::from_utf8_lossy(&raw).contains("authorization"),
        "kept encrypted"
    );
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(next["item"]["task"], "fill");
    assert_eq!(
        next["item"]["answers"],
        json!([{ "label": question, "value": "Yes" }, { "label": "Why do you want to work here?", "value": "I build payment services.", "ai": true }])
    );

    // "Open and fill" reads the job and its answers, and changes nothing.
    let open = ext.get(&format!("/api/autofill/autoapply/{item}")).await;
    assert_eq!(open.status, StatusCode::OK);
    assert!(
        open.json()["item"]["url"]
            .as_str()
            .unwrap()
            .contains("greenhouse.io")
    );
    assert_eq!(open.json()["item"]["answers"][0]["value"], "Yes");
    assert_eq!(
        open.json()["item"]["status"],
        "filling",
        "so the extension sees a stopped job"
    );
    assert_eq!(status_of(&app.pool, &item).await, "filling");

    // The same question again replaces it; an empty answer takes it away.
    let answers =
        |v: &str| json!({ "answers": [{ "label": format!("  {question} "), "value": v }] });
    web.json(
        Method::POST,
        &format!("/api/me/queue/{item}/auto"),
        answers("No"),
    )
    .await;
    assert_eq!(
        ext.get(&format!("/api/autofill/autoapply/{item}"))
            .await
            .json()["item"]["answers"],
        json!([{ "label": "Why do you want to work here?", "value": "I build payment services.", "ai": true }, { "label": question, "value": "No" }])
    );
    web.json(
        Method::POST,
        &format!("/api/me/queue/{item}/auto"),
        answers(""),
    )
    .await;
    assert_eq!(
        ext.get(&format!("/api/autofill/autoapply/{item}"))
            .await
            .json()["item"]["answers"],
        json!([{ "label": "Why do you want to work here?", "value": "I build payment services.", "ai": true }])
    );
    let unlabelled = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "answers": [{ "label": " ", "value": "x" }] }),
        )
        .await;
    assert_eq!(unlabelled.status, StatusCode::BAD_REQUEST);
    let many: Vec<Value> = (0..31)
        .map(|i| json!({ "label": format!("Question {i}"), "value": "x" }))
        .collect();
    let too_many = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "answers": many }),
        )
        .await;
    assert_eq!(too_many.status, StatusCode::BAD_REQUEST);

    // "Fill again" from "Approval needed" starts over.
    ext.json(
        Method::PUT,
        &format!("/api/autofill/autoapply/{item}/summary"),
        json!({ "summary": a_summary(&[]) }),
    )
    .await;
    assert_eq!(status_of(&app.pool, &item).await, "prepared");
    let again = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({}),
        )
        .await;
    assert_eq!(again.json()["status"], "queued");
    assert_eq!(again.json()["hasSummary"], false);
}

#[tokio::test]
async fn auto_apply_uses_the_picked_resume_and_keeps_ai_drafts_across_refills() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let file = docx_resume(RESUME);
    let res = web.upload("cv.docx", &file, "Backend", "").await;
    assert_eq!(
        res.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let resume = res.json()["resume"]["id"].as_str().unwrap().to_owned();
    let job = insert_greenhouse_job(&app.pool, &unique("Resume")).await;

    // Someone else's resume can't be picked.
    let (mut other, _) = auto_user(&app).await;
    let theirs = other.upload("cv.docx", &file, "Theirs", "").await.json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let refused = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true, "resumeId": theirs }),
        )
        .await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);

    let added = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true, "resumeId": resume }),
        )
        .await;
    assert_eq!(
        added.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&added.body)
    );
    assert_eq!(added.json()["item"]["resumeId"], resume.as_str());
    let item = added.json()["item"]["id"].as_str().unwrap().to_owned();
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(next["item"]["resumeId"], resume.as_str());

    // The fill drafted one answer and couldn't answer another.
    let summary = |draft: &str, missing: bool| {
        json!({ "fields": [
            { "label": "Why Acme?", "value": draft, "group": "drafted", "type": "textarea", "n": 0 },
            { "label": "Notice period", "value": if missing { "" } else { "Two weeks" }, "group": if missing { "needs" } else { "filled" }, "type": "text", "n": 0, "required": true },
        ], "missing": if missing { json!(["Notice period"]) } else { json!([]) } })
    };
    let saved = ext
        .json(
            Method::PUT,
            &format!("/api/autofill/autoapply/{item}/summary"),
            json!({ "summary": summary("Because payments.", true) }),
        )
        .await;
    assert_eq!(saved.json()["status"], "needs_you");

    // Answered and filled again, now with the best match: the AI draft is
    // kept for the next fill instead of asking the AI again.
    let retry = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "answers": [{ "label": "Notice period", "value": "Two weeks" }], "resumeId": "" }),
        )
        .await;
    assert_eq!(
        retry.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&retry.body)
    );
    assert_eq!(retry.json()["resumeId"], Value::Null);
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(next["item"]["resumeId"], Value::Null);
    assert_eq!(
        next["item"]["answers"],
        json!([
            { "label": "Notice period", "value": "Two weeks" },
            { "label": "Why Acme?", "value": "Because payments.", "ai": true },
        ])
    );

    // "New AI answers": the kept drafts go, your own answers stay.
    ext.json(
        Method::PUT,
        &format!("/api/autofill/autoapply/{item}/summary"),
        json!({ "summary": summary("Because payments.", false) }),
    )
    .await;
    assert_eq!(status_of(&app.pool, &item).await, "prepared");
    let redraft = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "redraft": true }),
        )
        .await;
    assert_eq!(redraft.json()["status"], "queued");
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(
        next["item"]["answers"],
        json!([{ "label": "Notice period", "value": "Two weeks" }])
    );
}

#[tokio::test]
async fn the_auto_apply_steps_resume_reaches_both_fillers_and_a_tailored_one_stays_on_device() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let file = docx_resume(RESUME);
    let resume = web.upload("cv.docx", &file, "Backend", "").await.json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let find = |rows: &Value, id: &str| {
        rows["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == id)
            .cloned()
            .unwrap_or(Value::Null)
    };

    // Auto-apply (a Greenhouse job) with the tailored resume the user
    // approved: the server keeps only that choice, and the extension is told
    // to attach the copy in its own storage, by the company's key.
    let gh = insert_greenhouse_job(&app.pool, &unique("Tailored Co")).await;
    let added = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": gh, "auto": true, "resumeId": resume, "resumeTailored": true }),
        )
        .await;
    assert_eq!(
        added.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&added.body)
    );
    let item = added.json()["item"].clone();
    assert_eq!(item["resumeTailored"], true);
    assert_eq!(
        item["resumeId"],
        resume.as_str(),
        "the one it was made from"
    );
    let id = item["id"].as_str().unwrap().to_owned();
    let company: String = sqlx::query_scalar("SELECT company FROM apply_queue WHERE id = $1::uuid")
        .bind(&id)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let local = format!("local:{}", api::tailor::company_key(&company));

    // Changed to the resume as it is, and back, before the extension takes it.
    let plain = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{id}/auto"),
            json!({ "resumeId": resume }),
        )
        .await;
    assert_eq!(plain.json()["resumeTailored"], false);
    let back = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{id}/auto"),
            json!({ "resumeId": resume, "resumeTailored": true }),
        )
        .await;
    assert_eq!(back.json()["resumeTailored"], true);
    let opened = ext
        .get(&format!("/api/autofill/autoapply/{id}"))
        .await
        .json();
    assert_eq!(opened["item"]["resumeId"], local.as_str());
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(next["item"]["id"], id.as_str());
    assert_eq!(next["item"]["resumeId"], local.as_str());

    // The apply agent's job (not a ready system): the picked resume goes
    // with it too (before, only auto-apply kept one).
    let other = insert_job(&app.pool, &unique("Agent Co"), "Backend Engineer").await;
    let theirs = {
        let (mut eve, _) = auto_user(&app).await;
        eve.upload("cv.docx", &file, "Theirs", "").await.json()["resume"]["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let refused = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": other, "resumeId": theirs }),
        )
        .await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    let added = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": other, "resumeId": resume }),
        )
        .await;
    assert_eq!(
        added.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&added.body)
    );
    let agent_item = added.json()["item"].clone();
    let aid = agent_item["id"].as_str().unwrap().to_owned();
    assert_eq!(agent_item["resumeId"], resume.as_str());
    assert_eq!(agent_item["resumeTailored"], false);
    assert_eq!(agent_item["forAutoApply"], false);
    let token = agent_token(&mut web).await;
    let mut pc = bearer_browser(&app, &token);
    let listed = find(&pc.get("/api/agent/queue").await.json(), &aid);
    assert_eq!(listed["resumeId"], resume.as_str());
    assert_eq!(listed["resumeTailored"], false);

    // Picked again, now the tailored one (still queued, nobody filling it).
    let again = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": other, "resumeId": resume, "resumeTailored": true }),
        )
        .await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.json()["item"]["resumeTailored"], true);
    // A plain "Add to queue" (no resume named) keeps the choice.
    let kept = web
        .json(Method::POST, "/api/me/queue", json!({ "jobId": other }))
        .await;
    assert_eq!(kept.json()["item"]["resumeTailored"], true);

    // Once the agent is filling it, the resume can't change under it.
    let claim = pc
        .json(
            Method::POST,
            &format!("/api/agent/queue/{aid}/claim"),
            json!({}),
        )
        .await;
    assert_eq!(claim.status, StatusCode::OK);
    let busy = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": other, "resumeId": "" }),
        )
        .await;
    assert_eq!(busy.status, StatusCode::CONFLICT);
    let listed = find(&pc.get("/api/agent/queue").await.json(), &aid);
    assert_eq!(listed["resumeTailored"], true);
}

#[tokio::test]
async fn a_link_from_anywhere_joins_the_queue_and_greenhouse_lever_ashby_links_auto_apply() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let link = format!(
        "https://job-boards.greenhouse.io/{}/jobs/8968702002",
        unique("flagship-labs")
    );

    // Not on the board: added as it is, named from the link, and auto-applied.
    let added = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "url": link, "auto": true }),
        )
        .await;
    assert_eq!(
        added.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&added.body)
    );
    let item = added.json()["item"].clone();
    assert_eq!(item["jobId"], Value::Null);
    assert_eq!(item["applyUrl"], link.as_str());
    assert_eq!(item["title"], "Job application");
    assert!(
        item["company"]
            .as_str()
            .unwrap()
            .starts_with("Flagship Labs"),
        "{}",
        item["company"]
    );
    assert_eq!(item["status"], "queued");
    assert_eq!(item["autoApply"], true);
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(next["item"]["url"], link.as_str());

    // The same link again is the same item.
    let again = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "url": format!(" {link} ") }),
        )
        .await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.json()["item"]["id"], item["id"]);

    // Any other site's link joins the queue, but can't be auto-applied.
    let other = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "url": "https://careers.example-corp.com/jobs/42" }),
        )
        .await;
    assert_eq!(other.status, StatusCode::CREATED);
    assert_eq!(other.json()["item"]["company"], "Example Corp");
    let refused = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "url": "https://www.linkedin.com/jobs/view/43", "auto": true }),
        )
        .await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    for bad in [
        "http://jobs.lever.co/acme/1",
        "javascript:alert(1)",
        "not a link",
        "",
    ] {
        let res = web
            .json(Method::POST, "/api/me/queue", json!({ "url": bad }))
            .await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{bad}");
    }

    // The board's own button, for a job this database doesn't have: its
    // link, title and company come along.
    let from_board = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({
                "jobId": 2_000_000_000,
                "url": format!("https://jobs.ashbyhq.com/{}/450adff0", unique("clera")),
                "title": "Software Engineer, Video Pipeline",
                "company": "Clera",
                "auto": true,
            }),
        )
        .await;
    assert_eq!(
        from_board.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&from_board.body)
    );
    assert_eq!(
        from_board.json()["item"]["title"],
        "Software Engineer, Video Pipeline"
    );
    assert_eq!(from_board.json()["item"]["company"], "Clera");
    let missing = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": 2_000_000_001 }),
        )
        .await;
    assert_eq!(missing.status, StatusCode::BAD_REQUEST);

    // A board job pasted by its link is still that job.
    let job = insert_greenhouse_job(&app.pool, &unique("Board")).await;
    let url: String = sqlx::query_scalar("SELECT apply_url FROM jobs WHERE id = $1")
        .bind(job)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let board = web
        .json(Method::POST, "/api/me/queue", json!({ "url": url }))
        .await;
    assert_eq!(board.json()["item"]["jobId"], job);
}

#[tokio::test]
async fn edits_on_the_approval_page_are_kept_per_field_for_the_next_fill() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let job = insert_greenhouse_job(&app.pool, &unique("Edits")).await;
    let item = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    ext.json(
        Method::PUT,
        &format!("/api/autofill/autoapply/{item}/summary"),
        json!({ "summary": a_summary(&[]) }),
    )
    .await;
    let edit = |answers: Value| json!({ "answers": answers });
    // Two jobs in a work history share their labels: each edit keeps its place.
    let res = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            edit(json!([
                { "label": "Company name", "type": "text", "n": 0, "value": "Old Co" },
                { "label": "Company name", "type": "text", "n": 1, "value": "Acme" },
            ])),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let answers = |v: Value| {
        v["item"]["answers"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|a| a["ai"] != true)
            .cloned()
            .collect::<Vec<_>>()
    };
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert_eq!(
        answers(next),
        vec![
            json!({ "label": "Company name", "type": "text", "n": 0, "value": "Old Co" }),
            json!({ "label": "Company name", "type": "text", "n": 1, "value": "Acme" }),
        ]
    );
    // Changing the second one leaves the first alone.
    web.json(
        Method::POST,
        &format!("/api/me/queue/{item}/auto"),
        edit(json!([{ "label": "Company name", "type": "text", "n": 1, "value": "Acme Labs" }])),
    )
    .await;
    let open = ext
        .get(&format!("/api/autofill/autoapply/{item}"))
        .await
        .json();
    assert_eq!(
        answers(open),
        vec![
            json!({ "label": "Company name", "type": "text", "n": 0, "value": "Old Co" }),
            json!({ "label": "Company name", "type": "text", "n": 1, "value": "Acme Labs" }),
        ]
    );
}

#[tokio::test]
async fn a_failed_submit_keeps_what_went_wrong_per_field_for_the_queue_page() {
    let Some(app) = app() else { return };
    let (mut web, mut ext) = auto_user(&app).await;
    let job = insert_greenhouse_job(&app.pool, &unique("Failed")).await;
    let item = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "jobId": job, "auto": true }),
        )
        .await
        .json()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await;
    ext.json(
        Method::PUT,
        &format!("/api/autofill/autoapply/{item}/summary"),
        json!({ "summary": a_summary(&[]) }),
    )
    .await;
    let sha = web
        .get(&format!("/api/me/queue/{item}/summary"))
        .await
        .json()["summarySha"]
        .as_str()
        .unwrap()
        .to_owned();
    web.json(
        Method::POST,
        &format!("/api/me/queue/{item}/approve"),
        json!({ "summarySha": sha }),
    )
    .await;
    assert_eq!(
        ext.json(Method::POST, "/api/autofill/autoapply/next", json!({}))
            .await
            .json()["item"]["task"],
        "submit"
    );

    // The site turned it down: the reason, and each field with its message.
    let failed = ext
        .json(
            Method::POST,
            &format!("/api/autofill/autoapply/{item}/result"),
            json!({
                "outcome": "needs_you",
                "reason": "The site didn't take the application: Enter a valid email address",
                "problems": [
                    { "label": "Email", "type": "email", "n": 0, "error": "Enter a valid email address", "value": "jane@" },
                    { "label": " ", "error": "no label: dropped" },
                ],
            }),
        )
        .await;
    assert_eq!(
        failed.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&failed.body)
    );
    assert_eq!(failed.json()["status"], "needs_you");
    let shown = web
        .get(&format!("/api/me/queue/{item}/summary"))
        .await
        .json();
    assert_eq!(
        shown["summary"]["problems"],
        json!([{ "label": "Email", "type": "email", "n": 0, "error": "Enter a valid email address", "value": "jane@" }])
    );
    assert_eq!(
        shown["summary"]["fields"][0]["value"], "Jane",
        "the rest of the summary is as it was"
    );
    assert_ne!(shown["summarySha"], sha.as_str());

    // Fixed on the Queue page: filled again with the answer.
    let fixed = web
        .json(
            Method::POST,
            &format!("/api/me/queue/{item}/auto"),
            json!({ "answers": [{ "label": "Email", "type": "email", "n": 0, "value": "jane@example.com" }] }),
        )
        .await;
    assert_eq!(fixed.json()["status"], "queued");
    let next = ext
        .json(Method::POST, "/api/autofill/autoapply/next", json!({}))
        .await
        .json();
    assert!(
        next["item"]["answers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["value"] == "jane@example.com")
    );
}

/// A Groq chat completion holding these AI resume scores.
fn groq_scores(list: Value) -> (u16, Value) {
    (
        200,
        json!({
            "choices": [{
                "finish_reason": "stop",
                "message": { "role": "assistant", "content": json!({ "scores": list }).to_string() },
            }],
            "usage": { "prompt_tokens": 10, "completion_tokens": 5 },
        }),
    )
}

#[tokio::test]
async fn ai_scores_score_every_resume_once_per_job_and_again_when_resumes_change() {
    let (groq_url, groq_seen, groq_reply) = fake_groq().await;
    let Some(app) = app_with(move |c| {
        c.drafts.groq_key = Some(GROQ_KEY.into());
        c.drafts.groq_base = groq_url;
        c.drafts.research = false;
        c.drafts.board_pages = false;
        c.drafts.per_day = i64::MAX / 2;
    }) else {
        return;
    };
    let mut web = Browser::new(&app);
    web.sign_in().await;
    let job = insert_job(&app.pool, &unique("Scored"), "Backend Engineer").await;

    // No resumes yet: nothing to score, and the AI isn't asked.
    let none = web.get(&format!("/api/me/jobs/{job}/ai-scores")).await;
    assert_eq!(none.status, StatusCode::OK);
    assert_eq!(none.json()["noResumes"], true);

    let file = docx_resume(RESUME);
    let backend = web
        .upload("backend.docx", &file, "Backend", "")
        .await
        .json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let ml = web.upload("ml.pdf", &pdf_v("ml"), "ML", "").await.json()["resume"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // A job with no description: nothing to score against.
    let bare = web.get(&format!("/api/me/jobs/{job}/ai-scores")).await;
    assert_eq!(bare.status, StatusCode::BAD_REQUEST);
    assert!(groq_seen.lock().unwrap().is_empty());
    sqlx::query("UPDATE jobs SET description = $2 WHERE id = $1")
        .bind(job)
        .bind("We build payment services in Rust and Postgres. You have 2+ years of backend experience, care about reliability, and like owning services end to end. ".repeat(3))
        .execute(&app.pool)
        .await
        .unwrap();

    *groq_reply.lock().unwrap() = groq_scores(json!([
        { "id": ml, "score": 61, "verdict": "Some backend work, mostly ML.", "strengths": ["Python"], "gaps": ["Little Rust"] },
        { "id": backend, "score": 86, "verdict": "Strong Rust and Postgres fit.", "strengths": ["Rust", "Postgres"], "gaps": [] },
        { "id": "someone-else", "score": 99, "verdict": "not asked", "strengths": [], "gaps": [] },
    ]));
    let first = web.get(&format!("/api/me/jobs/{job}/ai-scores")).await;
    assert_eq!(
        first.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&first.body)
    );
    let got = first.json();
    assert_eq!(got["cached"], false);
    assert_eq!(got["provider"], "groq");
    let rows = got["scores"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "only the user's own resumes");
    assert_eq!(
        (
            rows[0]["resumeId"].as_str().unwrap(),
            rows[0]["score"].as_i64().unwrap()
        ),
        (backend.as_str(), 86),
        "best first"
    );
    assert_eq!(rows[0]["strengths"], json!(["Rust", "Postgres"]));
    assert_eq!(rows[1]["verdict"], "Some backend work, mostly ML.");
    {
        let seen = groq_seen.lock().unwrap();
        assert_eq!(seen.len(), 1, "one request for all the resumes");
        let sent = seen[0].2["messages"][1]["content"].as_str().unwrap();
        assert!(sent.contains("payment services in Rust"));
        assert!(
            !sent.contains("jane.doe@example.com") && !sent.contains("@example."),
            "no email in what's sent"
        );
    }
    // Stored encrypted.
    let raw: Vec<u8> = sqlx::query_scalar("SELECT scores FROM resume_ai_scores WHERE job_id = $1")
        .bind(job)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("Postgres fit"));

    // Opened again: the same scores, the AI not asked.
    let again = web
        .get(&format!("/api/me/jobs/{job}/ai-scores"))
        .await
        .json();
    assert_eq!(again["cached"], true);
    assert_eq!(again["scores"], got["scores"]);
    assert_eq!(groq_seen.lock().unwrap().len(), 1);

    // "Score again", and a new resume: asked again.
    assert_eq!(
        web.json(
            Method::POST,
            &format!("/api/me/jobs/{job}/ai-scores"),
            json!({})
        )
        .await
        .json()["cached"],
        false
    );
    assert_eq!(groq_seen.lock().unwrap().len(), 2);
    let third = web.upload("pm.docx", &pdf_v("v3"), "PM", "").await;
    assert_eq!(
        third.status,
        StatusCode::CREATED,
        "{}",
        String::from_utf8_lossy(&third.body)
    );
    let changed = web
        .get(&format!("/api/me/jobs/{job}/ai-scores"))
        .await
        .json();
    assert_eq!(changed["cached"], false);
    assert_eq!(changed["scores"].as_array().unwrap().len(), 3);
    assert_eq!(
        changed["scores"][2]["score"],
        Value::Null,
        "a resume the AI left out has no score"
    );

    // Someone else gets their own (none), never these.
    let mut bob = Browser::new(&app);
    bob.sign_in().await;
    assert_eq!(
        bob.get(&format!("/api/me/jobs/{job}/ai-scores"))
            .await
            .json()["noResumes"],
        true
    );
    // Signed out: no scores.
    assert_eq!(
        Browser::new(&app)
            .get(&format!("/api/me/jobs/{job}/ai-scores"))
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

// ---------------------------------------------------------------------------
// Who works which job (owner's call, 2026-12-10): auto-apply in the
// extension on the systems it's ready for, the apply agent on every other
// site.

#[tokio::test]
async fn the_agent_leaves_auto_apply_jobs_alone() {
    let Some(app) = app() else { return };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    // A Greenhouse job (auto-apply's, though auto-apply wasn't started) is
    // queued first, so it's the oldest; then a job on a company's own site.
    let greenhouse = insert_greenhouse_job(&app.pool, &unique("Ready")).await;
    let own_site = insert_job(&app.pool, &unique("Elsewhere"), "Engineer").await;
    let mut items = Vec::new();
    for job in [greenhouse, own_site] {
        let res = a
            .json(Method::POST, "/api/me/queue", json!({ "jobId": job }))
            .await;
        assert_eq!(res.status, StatusCode::CREATED);
        let item = res.json()["item"].clone();
        items.push(item);
    }
    assert_eq!(items[0]["forAutoApply"], true, "{}", items[0]);
    assert_eq!(items[1]["forAutoApply"], false, "{}", items[1]);
    let (gh, own) = (
        items[0]["id"].as_str().unwrap().to_owned(),
        items[1]["id"].as_str().unwrap().to_owned(),
    );

    // The computer's agent doesn't see it, can't claim it, can't move it.
    let agent = agent_token(&mut a).await;
    let mut pc = bearer_browser(&app, &agent);
    let listed = pc.get("/api/agent/queue").await.json();
    let ids: Vec<&str> = listed["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap())
        .collect();
    assert!(
        ids.contains(&own.as_str()) && !ids.contains(&gh.as_str()),
        "{listed}"
    );
    let claim = pc
        .json(
            Method::POST,
            &format!("/api/agent/queue/{gh}/claim"),
            json!({}),
        )
        .await;
    assert_eq!(claim.status, StatusCode::CONFLICT);
    assert!(String::from_utf8_lossy(&claim.body).contains("Auto-apply"));
    let moved = pc
        .json(
            Method::POST,
            &format!("/api/agent/queue/{gh}"),
            json!({ "status": "needs_you" }),
        )
        .await;
    assert_eq!(moved.status, StatusCode::FORBIDDEN);
    let claim = pc
        .json(
            Method::POST,
            &format!("/api/agent/queue/{own}/claim"),
            json!({}),
        )
        .await;
    assert_eq!(
        claim.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&claim.body)
    );
    // The Queue page shows it as being filled by the apply agent.
    let mine = a.get("/api/me/queue").await.json();
    let shown = |id: &str| {
        mine["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == id)
            .unwrap()["fillingBy"]
            .clone()
    };
    assert_eq!(shown(own.as_str()), "pc");
    assert!(shown(gh.as_str()).is_null());
}

/// Muse (Meta's cloud agent, reached over MCP) was retired on 2026-12-20:
/// its routes are gone, so an old `muse` token reaches nothing.
#[tokio::test]
async fn muse_is_retired() {
    let Some(app) = app() else { return };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    for (method, path) in [
        (Method::POST, "/api/me/muse-tokens"),
        (Method::PUT, "/api/me/workday-muse"),
        (Method::POST, "/api/mcp"),
    ] {
        let res = a.json(method, path, json!({})).await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{path}");
    }
    for path in ["/api/me/workday-muse", "/api/mcp", "/api/muse/resume"] {
        assert_eq!(a.get(path).await.status, StatusCode::NOT_FOUND, "{path}");
    }
}

// ---------------------------------------------------------------------------
// Alexa: account linking (OAuth) and the skill

const ALEXA_SECRET: &str = "test-alexa-client-secret";
const ALEXA_REDIRECT: &str = "https://pitangui.amazon.com/api/skill/link/M2TESTVENDOR";

fn alexa_app() -> Option<TestApp> {
    app_with(|c| {
        c.notify.site_url = "https://board.example".into();
        c.alexa.client_secret = Some(ALEXA_SECRET.into());
        // Amazon's signature can't be made in a test (alexa_verify.rs has
        // its own tests with a test root).
        c.alexa.verify_requests = false;
    })
}

fn link_request(state: &str) -> Value {
    json!({
        "clientId": "job-board-alexa",
        "redirectUri": ALEXA_REDIRECT,
        "state": state,
        "responseType": "code",
    })
}

/// Amazon's side of linking: the code from the redirect, traded for tokens.
async fn alexa_token(app: &TestApp, form: &str, secret: &str) -> Res {
    let mut amazon = Browser::new(app);
    amazon.csrf = false;
    let basic = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("job-board-alexa:{secret}")
        )
    );
    amazon
        .send_with(
            Method::POST,
            "/api/alexa/token",
            Some("application/x-www-form-urlencoded"),
            form.as_bytes().to_vec(),
            &[("authorization", basic.as_str())],
        )
        .await
}

fn code_of(redirect: &str, state: &str) -> String {
    let url = url::Url::parse(redirect).unwrap();
    assert_eq!(url.host_str(), Some("pitangui.amazon.com"));
    let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(q["state"], state);
    q["code"].clone()
}

/// What Alexa sends for a request, with the linked access token (if any).
fn alexa_body(token: Option<&str>, request: Value) -> Value {
    json!({
        "version": "1.0",
        "session": { "new": false, "sessionId": "s", "attributes": { "utcOffsetMinutes": -300 } },
        "context": { "System": {
            "application": { "applicationId": "amzn1.ask.skill.test" },
            "user": { "userId": "amzn1.ask.account.test", "accessToken": token },
        } },
        "request": request,
    })
}

async fn alexa_says(app: &TestApp, token: Option<&str>, request: Value) -> Value {
    let mut alexa = Browser::new(app);
    alexa.csrf = false;
    ok_json(
        &alexa
            .json(Method::POST, "/api/alexa", alexa_body(token, request))
            .await,
    )
}

fn intent(name: &str, slot: &str, value: &str) -> Value {
    json!({
        "type": "IntentRequest", "timestamp": "2026-12-10T12:00:00Z",
        "intent": { "name": name, "slots": { slot: { "name": slot, "value": value } } },
    })
}

fn speech(res: &Value) -> &str {
    res["response"]["outputSpeech"]["text"]
        .as_str()
        .unwrap_or("")
}

#[tokio::test]
async fn alexa_links_with_oauth_talks_and_refreshes() {
    let Some(app) = alexa_app() else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;

    // The Alexa page: the user's links, and nothing about the skill's client.
    let page = ok_json(&a.get("/api/me/alexa").await);
    assert_eq!(page["links"], json!([]));
    assert_eq!(page["ready"], true);
    assert_eq!(page["invocationName"], "job board");
    assert!(page.get("skill").is_none(), "{page}");
    assert!(
        !String::from_utf8_lossy(&a.get("/api/me/alexa").await.body).contains(ALEXA_SECRET),
        "the client secret must never reach the page"
    );

    // Before linking, the skill asks for it.
    let unlinked = alexa_says(&app, None, json!({ "type": "LaunchRequest" })).await;
    assert_eq!(unlinked["response"]["card"]["type"], "LinkAccount");
    assert_eq!(unlinked["response"]["shouldEndSession"], true);

    // A request that doesn't come from the skill, or doesn't go back to Alexa.
    let mut wrong = link_request("st1");
    wrong["redirectUri"] = json!("https://evil.example/api/skill/link/M2");
    let res = a.json(Method::POST, "/api/me/alexa/authorize", wrong).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let mut wrong = link_request("st1");
    wrong["clientId"] = json!("someone-else");
    let res = a.json(Method::POST, "/api/me/alexa/authorize", wrong).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);

    // Allowed: back to Amazon with a code and the same state.
    let allowed = ok_json(
        &a.json(Method::POST, "/api/me/alexa/authorize", link_request("st1"))
            .await,
    );
    let code = code_of(allowed["redirect"].as_str().unwrap(), "st1");

    // Amazon trades it: the wrong secret is refused, the right one gets tokens.
    let form = format!(
        "grant_type=authorization_code&code={code}&redirect_uri={}",
        url::form_urlencoded::byte_serialize(ALEXA_REDIRECT.as_bytes()).collect::<String>()
    );
    let res = alexa_token(&app, &form, "wrong-secret").await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.json()["error"], "invalid_client");
    let tokens = ok_json(&alexa_token(&app, &form, ALEXA_SECRET).await);
    assert_eq!(tokens["token_type"], "Bearer");
    assert_eq!(tokens["expires_in"], 86400);
    let access = tokens["access_token"].as_str().unwrap().to_owned();
    let refresh = tokens["refresh_token"].as_str().unwrap().to_owned();
    assert!(access.starts_with("jbt_") && refresh.starts_with("jbr_"));
    // A code works once.
    let again = alexa_token(&app, &form, ALEXA_SECRET).await;
    assert_eq!(again.status, StatusCode::BAD_REQUEST);
    assert_eq!(again.json()["error"], "invalid_grant");

    // The page lists the link; Settings lists its token as "Alexa".
    let page = ok_json(&a.get("/api/me/alexa").await);
    assert_eq!(page["links"].as_array().unwrap().len(), 1);
    let tokens_list = ok_json(&a.get("/api/me/tokens").await);
    assert!(
        tokens_list["tokens"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["label"] == "Alexa" && t["scopes"] == json!(["alexa"])),
        "{tokens_list}"
    );

    // "Alexa, open Job Board": the greeting, and it keeps listening.
    let hello = alexa_says(&app, Some(&access), json!({ "type": "LaunchRequest" })).await;
    assert!(speech(&hello).starts_with("Hi!"), "{hello}");
    assert_eq!(hello["response"]["shouldEndSession"], false);
    assert!(hello["response"]["reprompt"]["outputSpeech"]["text"].is_string());
    assert_eq!(hello["sessionAttributes"]["utcOffsetMinutes"], -300);
    // Opening again right away is still a greeting, not "no words".
    let hello = alexa_says(&app, Some(&access), json!({ "type": "LaunchRequest" })).await;
    assert!(speech(&hello).starts_with("Hi!"), "{hello}");

    // Jobs, then "queue number two" (a phrase after a fixed start).
    let tag = spoken_tag();
    for n in 0..3 {
        insert_job(
            &app.pool,
            &unique("Alexaco"),
            &format!("{tag} Engineer {n}"),
        )
        .await;
    }
    let shown = alexa_says(
        &app,
        Some(&access),
        intent(
            "TalkIntent",
            "said",
            &format!("show me {tag} jobs from the past hour"),
        ),
    )
    .await;
    assert!(
        speech(&shown).contains(&format!("I found 3 {tag} jobs from the last hour")),
        "{shown}"
    );
    let queued = alexa_says(
        &app,
        Some(&access),
        intent("QueueIntent", "query", "number two"),
    )
    .await;
    assert!(speech(&queued).starts_with("Done. I queued"), "{queued}");
    let queue = a.get("/api/me/queue").await.json();
    assert_eq!(queue["items"].as_array().unwrap().len(), 1);
    // Words Alexa couldn't place, and "stop".
    let unclear = alexa_says(
        &app,
        Some(&access),
        json!({ "type": "IntentRequest", "intent": { "name": "AMAZON.FallbackIntent" } }),
    )
    .await;
    assert!(speech(&unclear).starts_with("Sorry, I didn't catch that"));
    assert_eq!(unclear["response"]["shouldEndSession"], false);
    let bye = alexa_says(
        &app,
        Some(&access),
        json!({ "type": "IntentRequest", "intent": { "name": "AMAZON.StopIntent" } }),
    )
    .await;
    assert_eq!(bye["response"]["shouldEndSession"], true);
    // The end of a session takes an empty answer.
    let ended = alexa_says(
        &app,
        Some(&access),
        json!({ "type": "SessionEndedRequest" }),
    )
    .await;
    assert_eq!(ended["response"], json!({}));

    // A refresh: new tokens, the old access token stops working.
    let refreshed = ok_json(
        &alexa_token(
            &app,
            &format!("grant_type=refresh_token&refresh_token={refresh}"),
            ALEXA_SECRET,
        )
        .await,
    );
    let access2 = refreshed["access_token"].as_str().unwrap().to_owned();
    let refresh2 = refreshed["refresh_token"].as_str().unwrap().to_owned();
    assert_ne!(access2, access);
    assert_ne!(refresh2, refresh);
    let old = alexa_says(&app, Some(&access), json!({ "type": "LaunchRequest" })).await;
    assert_eq!(old["response"]["card"]["type"], "LinkAccount");
    let new = alexa_says(&app, Some(&access2), json!({ "type": "LaunchRequest" })).await;
    assert!(speech(&new).starts_with("Hi!"), "{new}");
    // Amazon retrying a refresh whose answer it lost still works once more…
    let retried = ok_json(
        &alexa_token(
            &app,
            &format!("grant_type=refresh_token&refresh_token={refresh}"),
            ALEXA_SECRET,
        )
        .await,
    );
    let refresh3 = retried["refresh_token"].as_str().unwrap().to_owned();
    // …and a refresh token two back doesn't.
    let ok = ok_json(
        &alexa_token(
            &app,
            &format!("grant_type=refresh_token&refresh_token={refresh3}"),
            ALEXA_SECRET,
        )
        .await,
    );
    let refresh4 = ok["refresh_token"].as_str().unwrap().to_owned();
    let stale = alexa_token(
        &app,
        &format!("grant_type=refresh_token&refresh_token={refresh}"),
        ALEXA_SECRET,
    )
    .await;
    assert_eq!(stale.status, StatusCode::BAD_REQUEST);
    // Still one link, still one live Alexa token.
    let page = ok_json(&a.get("/api/me/alexa").await);
    assert_eq!(page["links"].as_array().unwrap().len(), 1);
    let live = ok_json(&a.get("/api/me/tokens").await)["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| t["label"] == "Alexa")
        .count();
    assert_eq!(live, 1);

    // Unlinking on the page ends it: the token and the refresh token.
    let id = page["links"][0]["id"].as_str().unwrap().to_owned();
    let res = a
        .send(
            Method::DELETE,
            &format!("/api/me/alexa/links/{id}"),
            None,
            Vec::new(),
        )
        .await;
    assert_eq!(res.status, StatusCode::NO_CONTENT);
    let gone = alexa_token(
        &app,
        &format!("grant_type=refresh_token&refresh_token={refresh4}"),
        ALEXA_SECRET,
    )
    .await;
    assert_eq!(gone.status, StatusCode::BAD_REQUEST);
    assert_eq!(gone.json()["error"], "invalid_grant");
    let page = ok_json(&a.get("/api/me/alexa").await);
    assert_eq!(page["links"], json!([]));
}

#[tokio::test]
async fn alexa_links_with_a_typed_code_and_ends_when_settings_revoke_it() {
    let Some(app) = alexa_app() else {
        return;
    };
    let mut a = Browser::new(&app);
    a.sign_in().await;
    let made = a
        .json(Method::POST, "/api/me/alexa/link-code", json!({}))
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let typed = made.json()["code"].as_str().unwrap().to_lowercase();

    // The Alexa app's browser, not signed in: the code instead.
    let mut phone = Browser::new(&app);
    let mut req = link_request("st2");
    req["linkCode"] = json!("ZZZZ-ZZZZ");
    let res = phone.json(Method::POST, "/api/alexa/authorize", req).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let mut req = link_request("st2");
    req["linkCode"] = json!(typed);
    let allowed = ok_json(
        &phone
            .json(Method::POST, "/api/alexa/authorize", req.clone())
            .await,
    );
    let code = code_of(allowed["redirect"].as_str().unwrap(), "st2");
    // A typed code works once.
    let res = phone.json(Method::POST, "/api/alexa/authorize", req).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);

    let tokens = ok_json(
        &alexa_token(
            &app,
            &format!("grant_type=authorization_code&code={code}"),
            ALEXA_SECRET,
        )
        .await,
    );
    let access = tokens["access_token"].as_str().unwrap().to_owned();
    let refresh = tokens["refresh_token"].as_str().unwrap().to_owned();
    let hello = alexa_says(&app, Some(&access), json!({ "type": "LaunchRequest" })).await;
    assert!(speech(&hello).starts_with("Hi!"), "{hello}");

    // Revoking the "Alexa" token in Settings ends the link for good.
    let list = ok_json(&a.get("/api/me/tokens").await);
    let id = list["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["label"] == "Alexa")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let res = a
        .send(
            Method::DELETE,
            &format!("/api/me/tokens/{id}"),
            None,
            Vec::new(),
        )
        .await;
    assert!(res.status.is_success(), "{}", res.status);
    let after = alexa_says(&app, Some(&access), json!({ "type": "LaunchRequest" })).await;
    assert_eq!(after["response"]["card"]["type"], "LinkAccount");
    let res = alexa_token(
        &app,
        &format!("grant_type=refresh_token&refresh_token={refresh}"),
        ALEXA_SECRET,
    )
    .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let page = ok_json(&a.get("/api/me/alexa").await);
    assert_eq!(page["links"], json!([]));
}

#[tokio::test]
async fn alexa_without_a_secret_links_nobody_and_refuses_other_skills() {
    let Some(app) = app_with(|c| {
        c.notify.site_url = "https://board.example".into();
        c.alexa.verify_requests = false;
        c.alexa.skill_id = Some("amzn1.ask.skill.mine".into());
        c.owner_subs = vec!["alexa-owner".into()];
    }) else {
        return;
    };
    // Even the owner sees no secret: without ALEXA_CLIENT_SECRET there is none.
    let mut owner = Browser::new(&app);
    let res = owner.sign_in_as("alexa-owner").await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    let page = ok_json(&owner.get("/api/me/alexa").await);
    assert_eq!(page["ready"], false);
    assert!(page.get("skill").is_none(), "{page}");
    // So Amazon's token requests are refused, whatever they send.
    for secret in ["", "anything-at-all-long-enough"] {
        let res = alexa_token(&app, "grant_type=authorization_code&code=x", secret).await;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED);
        assert_eq!(res.json()["error"], "invalid_client");
    }

    // A request from another skill is refused outright.
    let mut alexa = Browser::new(&app);
    alexa.csrf = false;
    let res = alexa
        .json(
            Method::POST,
            "/api/alexa",
            alexa_body(None, json!({ "type": "LaunchRequest" })),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
}

/// The test site (`read_only`) shares production's database: it signs people
/// in and shows their data, but refuses every change and every cron route.
#[tokio::test]
async fn read_only_server_signs_in_but_changes_nothing() {
    let Some(app) = app_with(|c| c.read_only = true) else {
        return;
    };
    let mut b = Browser::new(&app);
    assert_eq!(b.get("/api/health").await.json()["readOnly"], true);
    assert_eq!(b.get("/api/auth/config").await.json()["readOnly"], true);
    b.sign_in().await;
    let profile = b.get("/api/me/profile").await;
    assert_eq!(profile.status, StatusCode::OK);
    let version = profile.json()["version"].clone();

    let saved = b
        .json(
            Method::PUT,
            "/api/me/profile",
            json!({"profile": profile.json()["profile"], "version": version}),
        )
        .await;
    assert_eq!(saved.status, StatusCode::FORBIDDEN);
    assert!(
        saved.json()["error"]
            .as_str()
            .unwrap_or("")
            .contains("test site"),
        "{}",
        String::from_utf8_lossy(&saved.body)
    );
    assert_eq!(b.get("/api/me/profile").await.json()["version"], version);
    let upload = b
        .upload("r.txt", RESUME.join("\n").as_bytes(), "R", "")
        .await;
    assert_eq!(upload.status, StatusCode::FORBIDDEN);
    assert_eq!(
        b.json(Method::DELETE, "/api/me", json!({})).await.status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        b.get("/api/cron/cleanup").await.status,
        StatusCode::FORBIDDEN
    );
    let out = b.json(Method::POST, "/api/auth/logout", json!({})).await;
    assert_eq!(out.status, StatusCode::OK);
}

/// The test site offers email-only sign-in to separate `dev:` accounts. A
/// server without it (production, sharing the database) refuses their
/// sessions, so a test-site cookie can't be used on the real site.
#[tokio::test]
async fn test_site_dev_accounts_never_work_on_production() {
    let Some(test_site) = app_with(|c| {
        c.read_only = true;
        c.dev_login = true;
    }) else {
        return;
    };
    let mut b = Browser::new(&test_site);
    assert_eq!(b.get("/api/auth/config").await.json()["devLogin"], true);
    let email = format!("{}@example.com", unique("anyone"));
    let res = b
        .json(
            Method::POST,
            "/api/auth/dev-login",
            json!({ "email": email }),
        )
        .await;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&res.body)
    );
    assert_eq!(b.get("/api/auth/me").await.json()["user"]["email"], email);
    let saved = b
        .json(Method::PUT, "/api/me/answers", json!({"answers": []}))
        .await;
    assert_eq!(saved.status, StatusCode::FORBIDDEN);

    let production = app().unwrap();
    let mut stolen = Browser::new(&production);
    stolen.jar = b.jar.clone();
    assert!(stolen.get("/api/auth/me").await.json()["user"].is_null());
    assert_eq!(
        stolen.get("/api/me/profile").await.status,
        StatusCode::UNAUTHORIZED
    );
}

// ---------------------------------------------------------------------------
// Pairing the apply agent (migration 027): its install command carries no
// keys. The installer gets a code and a secret, the user approves the code,
// the installer trades the secret for both keys once.

#[tokio::test]
async fn agent_installer_pairs_and_collects_its_keys_once() {
    let Some(app) = app() else { return };
    // The installer: no cookie, no key, no CSRF header.
    let mut installer = Browser::new(&app);
    installer.csrf = false;
    let started = installer
        .json(Method::POST, "/api/agent/pair", json!({}))
        .await;
    assert_eq!(started.status, StatusCode::CREATED);
    let code = started.json()["code"].as_str().unwrap().to_owned();
    let secret = started.json()["secret"].as_str().unwrap().to_owned();
    assert_eq!(code.len(), 9, "ABCD-EFGH");
    let claim = |s: &str| json!({ "secret": s });
    // Not approved yet: it waits.
    let res = installer
        .json(Method::POST, "/api/agent/pair/claim", claim(&secret))
        .await;
    assert_eq!(res.status, StatusCode::ACCEPTED);
    // A made-up or malformed secret is unknown.
    for bad in ["A".repeat(43), "short".to_owned()] {
        let res = installer
            .json(Method::POST, "/api/agent/pair/claim", claim(&bad))
            .await;
        assert_eq!(res.status, StatusCode::NOT_FOUND);
    }

    // Alice, signed in, with an older agent key; Bob with his own.
    let mut alice = Browser::new(&app);
    alice.sign_in().await;
    let old = agent_token(&mut alice).await;
    let mut bob = Browser::new(&app);
    bob.sign_in().await;
    let bobs = agent_token(&mut bob).await;
    // The approval is a cookie route: no CSRF header, refused.
    alice.csrf = false;
    let res = alice
        .json(Method::POST, "/api/me/agent-pair", json!({ "code": code }))
        .await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    alice.csrf = true;
    // A wrong code isn't approved; the code as shown, any case, is; once.
    let res = alice
        .json(
            Method::POST,
            "/api/me/agent-pair",
            json!({ "code": "ZZZZ-ZZZZ" }),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let res = alice
        .json(
            Method::POST,
            "/api/me/agent-pair",
            json!({ "code": code.to_lowercase() }),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    let res = bob
        .json(Method::POST, "/api/me/agent-pair", json!({ "code": code }))
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST, "already approved");

    // The installer collects both keys, once.
    let keys = installer
        .json(Method::POST, "/api/agent/pair/claim", claim(&secret))
        .await;
    assert_eq!(keys.status, StatusCode::OK);
    let agent = keys.json()["agent"].as_str().unwrap().to_owned();
    let extension = keys.json()["extension"].as_str().unwrap().to_owned();
    let res = installer
        .json(Method::POST, "/api/agent/pair/claim", claim(&secret))
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND, "a secret works once");

    // Each key reaches its own routes only, as Alice.
    let mut a_agent = bearer_browser(&app, &agent);
    assert_eq!(a_agent.get("/api/agent/queue").await.status, StatusCode::OK);
    assert_eq!(
        a_agent.get("/api/autofill/resumes").await.status,
        StatusCode::UNAUTHORIZED
    );
    let mut a_ext = bearer_browser(&app, &extension);
    assert_eq!(
        a_ext.get("/api/autofill/resumes").await.status,
        StatusCode::OK
    );
    assert_eq!(
        a_ext.get("/api/agent/queue").await.status,
        StatusCode::UNAUTHORIZED
    );
    // Alice's older agent key is off; Bob's is untouched.
    assert_eq!(
        bearer_browser(&app, &old)
            .get("/api/agent/queue")
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        bearer_browser(&app, &bobs)
            .get("/api/agent/queue")
            .await
            .status,
        StatusCode::OK
    );
    // Settings lists one agent and its browser, as the page names them.
    let tokens = ok_json(&alice.get("/api/me/tokens").await)["tokens"].clone();
    let labels: Vec<&str> = tokens
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["label"].as_str().unwrap())
        .collect();
    assert_eq!(labels.iter().filter(|l| **l == "Apply agent").count(), 1);
    assert_eq!(
        labels
            .iter()
            .filter(|l| **l == "Apply agent\u{2019}s browser")
            .count(),
        1
    );
}

#[tokio::test]
async fn browser_error_reports_are_taken_signed_out_and_bounded() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    let one = json!({ "kind": "error", "message": "TypeError: x is undefined", "page": "/queue?token=abc" });
    let res = b
        .json(
            Method::POST,
            "/api/telemetry/browser",
            json!({ "errors": [one] }),
        )
        .await;
    assert_eq!(res.status, StatusCode::NO_CONTENT, "no sign-in needed");

    let many: Vec<Value> = (0..11).map(|_| one.clone()).collect();
    let res = b
        .json(
            Method::POST,
            "/api/telemetry/browser",
            json!({ "errors": many }),
        )
        .await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST, "at most 10 per report");
}

#[tokio::test]
async fn an_api_error_still_answers_json_through_the_trace_layer() {
    let Some(app) = app() else { return };
    let mut b = Browser::new(&app);
    // The trace middleware wraps every route, the fallback included.
    let res = b.get("/api/no-such-route").await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(res.json()["code"], "not_found");
    let res = b.get("/api/me/profile").await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.json()["code"], "unauthorized");
}

/// A link that isn't on the board: looked up before it's added, then scored
/// and tailored to by the description kept with it.
#[tokio::test]
async fn a_pasted_link_is_looked_up_scored_and_tailored_to_like_a_board_job() {
    let (url, seen, reply) = fake_gemini().await;
    let Some(app) = gemini_app(&url, |c| c.drafts.research = false) else {
        return;
    };
    let (mut web, _, resume) = drafting_user(&app).await;
    let slug = unique("acme");
    let link = format!("https://job-boards.greenhouse.io/{slug}/jobs/123");
    let look = "/api/me/queue/look";

    // Nothing is fetched in tests: named from the link, and said so.
    let res = web.json(Method::POST, look, json!({ "url": link })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.json());
    let seen_link = res.json();
    assert_eq!(seen_link["jobId"], Value::Null);
    assert_eq!(seen_link["read"], "");
    assert_eq!(seen_link["description"], "");
    assert!(
        seen_link["match"]["resumes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == resume.as_str())
    );
    for bad in ["http://acme.example/1", "https://127.0.0.1/x y", "acme"] {
        let res = web.json(Method::POST, look, json!({ "url": bad })).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{bad}");
    }
    // The board's own job is recognised by its link.
    let job = insert_job(&app.pool, &unique("Board"), "Backend Engineer").await;
    let theirs: String = sqlx::query_scalar("SELECT apply_url FROM jobs WHERE id = $1")
        .bind(job)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let on_board = web
        .json(Method::POST, look, json!({ "url": theirs }))
        .await
        .json();
    assert_eq!(on_board["jobId"], job);
    assert_eq!(on_board["read"], "board");

    // Added with the resume picked and the description (here pasted).
    let company = unique("Acme");
    let description = "Requirements\n- 3+ years of Go and PostgreSQL\n- You run payment services";
    let added = web
        .json(
            Method::POST,
            "/api/me/queue",
            json!({ "url": link, "company": company, "title": "Payments Engineer",
                    "description": description, "resumeId": resume }),
        )
        .await;
    assert_eq!(added.status, StatusCode::CREATED, "{}", added.json());
    let item = added.json()["item"].clone();
    assert_eq!(item["resumeId"], resume.as_str());
    assert_eq!(item["company"], company);
    let id = item["id"].as_str().unwrap().to_owned();
    let raw: Vec<u8> =
        sqlx::query_scalar("SELECT posting_data FROM queue_postings WHERE queue_id = $1")
            .bind(Uuid::parse_str(&id).unwrap())
            .fetch_one(&app.pool)
            .await
            .unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("PostgreSQL"));

    // Scored from it, with the keywords tailoring works in.
    let score = web.get(&format!("/api/me/queue/{id}/match")).await.json();
    assert_eq!(score["job"]["company"], company);
    assert_eq!(score["job"]["id"], Value::Null);
    let keywords = score["job"]["keywords"].to_string();
    assert!(keywords.contains("PostgreSQL"), "{keywords}");

    // Tailored to it.
    answer_with(
        &reply,
        "",
        gemini_says(
            json!({ "stackMap": [], "units": [{ "id": "u1", "text": "Built payment services in Go" }], "order": ["u1"] }),
        ),
    );
    let ask = json!({ "queueId": id, "resumeId": resume, "mode": "honest",
        "units": [{ "id": "u1", "kind": "bullet", "section": "Work", "text": "Built services in Go" }] });
    let res = web.json(Method::POST, "/api/me/tailor", ask.clone()).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.json());
    assert_eq!(res.json()["company"], company);
    assert_eq!(res.json()["title"], "Payments Engineer");
    let sent = format!("{:?}", seen.lock().unwrap().last().unwrap());
    assert!(sent.contains("You run payment services"), "{sent}");

    // Someone else's item, a board job's item, or none at all: not found.
    let (mut other, _, others_resume) = drafting_user(&app).await;
    let mut theirs = ask.clone();
    theirs["resumeId"] = json!(others_resume);
    let mut nothing = ask.clone();
    nothing.as_object_mut().unwrap().remove("queueId");
    for (res, what) in [
        (
            other.json(Method::POST, "/api/me/tailor", theirs).await,
            "another's",
        ),
        (
            other.get(&format!("/api/me/queue/{id}/match")).await,
            "score",
        ),
        (
            web.json(Method::POST, "/api/me/tailor", nothing).await,
            "no job",
        ),
    ] {
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{what}");
    }

    // In the export, and gone with the item.
    let export = web.get("/api/me/export").await.json();
    assert_eq!(export["queuePostings"][0]["description"], description);
    web.json(Method::DELETE, &format!("/api/me/queue/{id}"), json!({}))
        .await;
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM queue_postings WHERE queue_id = $1")
        .bind(Uuid::parse_str(&id).unwrap())
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
}
