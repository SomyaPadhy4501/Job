//! Where resume files live. Chosen explicitly with `STORAGE_DRIVER`:
//!
//! - `r2`: a private Cloudflare R2 bucket (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
//!   `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`; `R2_ENDPOINT` overrides the endpoint
//!   for an S3-compatible test server).
//! - `s3`: any other S3-compatible private bucket, such as Backblaze B2
//!   (`S3_ENDPOINT` like `https://s3.us-west-004.backblazeb2.com`,
//!   `S3_REGION` like `us-west-004`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
//!   `S3_SECRET_ACCESS_KEY`).
//!
//! For both, requests are signed here and sent from here: no signed URL ever
//! reaches a browser.
//! - `fs`: a local folder (`STORAGE_FS_ROOT`, default `data/blobs`) for
//!   development and tests. Refused on Vercel, whose disk is temporary.
//!
//! Anything else, or a missing setting, disables uploads (503) without
//! affecting the rest of the API.
//!
//! **A fallback bucket** (another account, for when the first one is full):
//! `STORAGE_FALLBACK_DRIVER` (`r2`, `s3` or `fs`) with the same settings under
//! a `FALLBACK_` prefix (`FALLBACK_S3_ENDPOINT`, `FALLBACK_S3_REGION`,
//! `FALLBACK_S3_BUCKET`, `FALLBACK_S3_ACCESS_KEY_ID`,
//! `FALLBACK_S3_SECRET_ACCESS_KEY`; `FALLBACK_R2_*`;
//! `FALLBACK_STORAGE_FS_ROOT`). The API decides where a new file goes (the
//! main bucket while its budget lasts, then this one) and names files in the
//! fallback bucket with keys under [`FALLBACK_PREFIX`]. The key is kept with
//! the resume, so reads and deletes always reach the bucket that holds the
//! file. Keep the fallback settings while any file is there. A fallback whose
//! settings are incomplete is left out (`fallback_driver()` is `None`).

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};

/// Files are at most 4 MB; refuse to read more back than this.
const MAX_OBJECT_BYTES: usize = 5 * 1024 * 1024;
const SIGNATURE_TTL: Duration = Duration::from_secs(60);

/// Keys of files kept in the fallback bucket start with this; every other
/// key is in the main bucket.
pub const FALLBACK_PREFIX: &str = "fallback/";

/// Whether a stored key names a file in the fallback bucket.
pub fn is_fallback_key(key: &str) -> bool {
    key.starts_with(FALLBACK_PREFIX)
}

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("file storage isn't configured: {0}")]
    Disabled(String),
    #[error("file not found")]
    NotFound,
    #[error("invalid object key")]
    BadKey,
    #[error("file storage failed: {0}")]
    Backend(String),
}

pub enum Storage {
    R2(Box<R2Store>),
    Fs(FsStore),
    /// The main store and a fallback one (another account): keys under
    /// [`FALLBACK_PREFIX`] are in `fallback`, every other key in `main`.
    /// Both are single stores, never another `Split`.
    Split {
        main: Box<Storage>,
        fallback: Box<Storage>,
    },
    Disabled(String),
}

impl Storage {
    pub fn from_env() -> Self {
        let main = Self::one_from_env("STORAGE_DRIVER", "");
        match env_var("STORAGE_FALLBACK_DRIVER") {
            Some(_) => Self::split(
                main,
                Self::one_from_env("STORAGE_FALLBACK_DRIVER", "FALLBACK_"),
            ),
            None => main,
        }
    }

    /// One store from `driver_var` and the settings named with `prefix`
    /// (`""` for the main store, `"FALLBACK_"` for the fallback one).
    fn one_from_env(driver_var: &str, prefix: &str) -> Self {
        let on_vercel = std::env::var_os("VERCEL").is_some();
        match env_var(driver_var).as_deref() {
            Some("r2") => match R2Store::from_env(prefix) {
                Ok(store) => Storage::R2(Box::new(store)),
                Err(why) => Storage::Disabled(why),
            },
            Some("s3") => match R2Store::from_s3_env(prefix) {
                Ok(store) => Storage::R2(Box::new(store)),
                Err(why) => Storage::Disabled(why),
            },
            Some("fs") if on_vercel => {
                Storage::Disabled(format!("{driver_var}=fs isn't allowed on Vercel"))
            }
            Some("fs") => {
                let root = env_var(&format!("{prefix}STORAGE_FS_ROOT"))
                    .unwrap_or_else(|| "data/blobs".into());
                Storage::Fs(FsStore::new(root))
            }
            Some(other) => {
                Storage::Disabled(format!("unknown {driver_var} {other:?}; use r2, s3 or fs"))
            }
            None => Storage::Disabled(format!("{driver_var} isn't set")),
        }
    }

    /// The main store with a fallback one. Without a working main store
    /// nothing is stored at all; a fallback that can't be used (missing
    /// settings) is left out, so only the main store is used.
    pub fn split(main: Storage, fallback: Storage) -> Self {
        let single = |s: &Storage| matches!(s, Storage::R2(_) | Storage::Fs(_));
        if single(&main) && single(&fallback) {
            Storage::Split {
                main: Box::new(main),
                fallback: Box::new(fallback),
            }
        } else {
            main
        }
    }

    pub fn is_enabled(&self) -> bool {
        !matches!(self, Storage::Disabled(_))
    }

    pub fn driver(&self) -> &'static str {
        match self {
            Storage::R2(s) => s.driver,
            Storage::Fs(_) => "fs",
            Storage::Split { main, .. } => main.driver(),
            Storage::Disabled(_) => "disabled",
        }
    }

    /// The fallback store's driver, when there is one.
    pub fn fallback_driver(&self) -> Option<&'static str> {
        match self {
            Storage::Split { fallback, .. } => Some(fallback.driver()),
            _ => None,
        }
    }

    pub fn has_fallback(&self) -> bool {
        matches!(self, Storage::Split { .. })
    }

    /// The single store that holds `key`.
    fn route(&self, key: &str) -> &Storage {
        match self {
            Storage::Split { main, fallback } => {
                if is_fallback_key(key) {
                    fallback.as_ref()
                } else {
                    main.as_ref()
                }
            }
            single => single,
        }
    }

    pub async fn put(
        &self,
        key: &str,
        bytes: Vec<u8>,
        content_type: &str,
    ) -> Result<(), StorageError> {
        check_key(key)?;
        match self.route(key) {
            Storage::R2(s) => s.put(key, bytes, content_type).await,
            Storage::Fs(s) => s.put(key, &bytes).await,
            Storage::Split { .. } => Err(nested()),
            Storage::Disabled(why) => Err(StorageError::Disabled(why.clone())),
        }
    }

    pub async fn get(&self, key: &str) -> Result<Vec<u8>, StorageError> {
        check_key(key)?;
        match self.route(key) {
            Storage::R2(s) => s.get(key).await,
            Storage::Fs(s) => s.get(key).await,
            Storage::Split { .. } => Err(nested()),
            Storage::Disabled(why) => Err(StorageError::Disabled(why.clone())),
        }
    }

    /// Deleting something that is already gone succeeds.
    pub async fn delete(&self, key: &str) -> Result<(), StorageError> {
        check_key(key)?;
        match self.route(key) {
            Storage::R2(s) => s.delete(key).await,
            Storage::Fs(s) => s.delete(key).await,
            Storage::Split { .. } => Err(nested()),
            Storage::Disabled(why) => Err(StorageError::Disabled(why.clone())),
        }
    }
}

/// `split` never nests; a hand-built nested store fails closed.
fn nested() -> StorageError {
    StorageError::Backend("a fallback store can't have its own fallback".into())
}

/// Keys are generated by the API (`resumes/<user id>/<uuid>`), never taken
/// from a request; this is a second line of defence for the folder driver.
pub fn check_key(key: &str) -> Result<(), StorageError> {
    let ok = !key.is_empty()
        && key.len() <= 200
        && !key.starts_with('/')
        && key
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.'));
    if ok {
        Ok(())
    } else {
        Err(StorageError::BadKey)
    }
}

pub struct FsStore {
    root: PathBuf,
}

impl FsStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    fn path(&self, key: &str) -> PathBuf {
        self.root.join(Path::new(key))
    }

    async fn put(&self, key: &str, bytes: &[u8]) -> Result<(), StorageError> {
        let path = self.path(key);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(io)?;
        }
        // Write then rename, so a reader never sees half a file.
        let tmp = path.with_extension(format!(
            "tmp-{}",
            crate::token::hex(&crate::token::random_bytes::<6>())
        ));
        tokio::fs::write(&tmp, bytes).await.map_err(io)?;
        tokio::fs::rename(&tmp, &path).await.map_err(io)
    }

    async fn get(&self, key: &str) -> Result<Vec<u8>, StorageError> {
        match tokio::fs::read(self.path(key)).await {
            Ok(bytes) => Ok(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(StorageError::NotFound),
            Err(e) => Err(io(e)),
        }
    }

    async fn delete(&self, key: &str) -> Result<(), StorageError> {
        match tokio::fs::remove_file(self.path(key)).await {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io(e)),
        }
    }
}

fn io(e: std::io::Error) -> StorageError {
    StorageError::Backend(e.to_string())
}

/// An environment variable, trimmed; `None` when unset or blank.
fn env_var(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

/// An S3-compatible bucket: Cloudflare R2 (`r2`) or any other (`s3`).
pub struct R2Store {
    driver: &'static str,
    bucket: Bucket,
    credentials: Credentials,
    http: reqwest::Client,
}

/// Reads `{prefix}{name}` for each name: every value, or which are missing.
fn env_vars<const N: usize>(prefix: &str, names: [&str; N]) -> Result<[String; N], String> {
    let full = names.map(|n| format!("{prefix}{n}"));
    let missing: Vec<&str> = full
        .iter()
        .filter(|n| env_var(n).is_none())
        .map(String::as_str)
        .collect();
    if !missing.is_empty() {
        return Err(format!("missing {}", missing.join(", ")));
    }
    Ok(full.map(|n| env_var(&n).unwrap_or_default()))
}

impl R2Store {
    /// `r2`: settings `{prefix}R2_*` (`prefix` is `""` for the main store,
    /// `"FALLBACK_"` for the fallback one).
    pub fn from_env(prefix: &str) -> Result<Self, String> {
        let [key_id, secret, bucket] = env_vars(
            prefix,
            ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"],
        )?;
        let endpoint = match (
            env_var(&format!("{prefix}R2_ENDPOINT")),
            env_var(&format!("{prefix}R2_ACCOUNT_ID")),
        ) {
            (Some(endpoint), _) => endpoint,
            (None, Some(account)) => format!("https://{account}.r2.cloudflarestorage.com"),
            (None, None) => {
                return Err(format!(
                    "missing {prefix}R2_ACCOUNT_ID (or {prefix}R2_ENDPOINT)"
                ));
            }
        };
        Self::new(&endpoint, &bucket, &key_id, &secret)
    }

    /// `s3`: Backblaze B2 or another S3-compatible service, settings
    /// `{prefix}S3_*`.
    pub fn from_s3_env(prefix: &str) -> Result<Self, String> {
        let [endpoint, region, bucket, key_id, secret] = env_vars(
            prefix,
            [
                "S3_ENDPOINT",
                "S3_REGION",
                "S3_BUCKET",
                "S3_ACCESS_KEY_ID",
                "S3_SECRET_ACCESS_KEY",
            ],
        )?;
        if !endpoint.starts_with("https://") {
            return Err(format!("{prefix}S3_ENDPOINT must start with https://"));
        }
        let mut store = Self::with_region(&endpoint, &bucket, &key_id, &secret, &region)?;
        store.driver = "s3";
        Ok(store)
    }

    pub fn new(endpoint: &str, bucket: &str, key_id: &str, secret: &str) -> Result<Self, String> {
        Self::with_region(endpoint, bucket, key_id, secret, "auto")
    }

    /// `region` is what requests are signed for: `auto` on R2, the bucket's
    /// region elsewhere (e.g. `us-west-004` on Backblaze B2).
    pub fn with_region(
        endpoint: &str,
        bucket: &str,
        key_id: &str,
        secret: &str,
        region: &str,
    ) -> Result<Self, String> {
        let url = endpoint
            .parse()
            .map_err(|e| format!("bad storage endpoint: {e}"))?;
        let bucket = Bucket::new(url, UrlStyle::Path, bucket.to_owned(), region.to_owned())
            .map_err(|e| format!("bad storage bucket: {e}"))?;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            driver: "r2",
            bucket,
            credentials: Credentials::new(key_id, secret),
            http,
        })
    }

    async fn put(&self, key: &str, bytes: Vec<u8>, content_type: &str) -> Result<(), StorageError> {
        let url = self
            .bucket
            .put_object(Some(&self.credentials), key)
            .sign(SIGNATURE_TTL);
        let res = self
            .http
            .put(url)
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .body(bytes)
            .send()
            .await
            .map_err(backend)?;
        check_status(res.status())
    }

    async fn get(&self, key: &str) -> Result<Vec<u8>, StorageError> {
        let url = self
            .bucket
            .get_object(Some(&self.credentials), key)
            .sign(SIGNATURE_TTL);
        let mut res = self.http.get(url).send().await.map_err(backend)?;
        if res.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(StorageError::NotFound);
        }
        check_status(res.status())?;
        let mut body = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(backend)? {
            if body.len() + chunk.len() > MAX_OBJECT_BYTES {
                return Err(StorageError::Backend(
                    "object is larger than any upload".into(),
                ));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }

    async fn delete(&self, key: &str) -> Result<(), StorageError> {
        let url = self
            .bucket
            .delete_object(Some(&self.credentials), key)
            .sign(SIGNATURE_TTL);
        let res = self.http.delete(url).send().await.map_err(backend)?;
        if res.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        check_status(res.status())
    }
}

fn backend(e: reqwest::Error) -> StorageError {
    // Without the URL: it carries a signature.
    StorageError::Backend(e.without_url().to_string())
}

fn check_status(status: reqwest::StatusCode) -> Result<(), StorageError> {
    if status.is_success() {
        Ok(())
    } else {
        Err(StorageError::Backend(format!("storage answered {status}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_checked() {
        assert!(check_key("resumes/5c1e/9f2a-1b").is_ok());
        for bad in [
            "",
            "/abs",
            "a/../b",
            "a//b",
            "a/./b",
            "sp ace",
            "semi;colon",
            "dots/..",
        ] {
            assert!(check_key(bad).is_err(), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn folder_driver_round_trips() {
        let dir = std::env::temp_dir().join(format!("jobboard-test-{}", uuid::Uuid::new_v4()));
        let store = Storage::Fs(FsStore::new(&dir));
        store
            .put("resumes/u/f", b"%PDF-".to_vec(), "application/pdf")
            .await
            .unwrap();
        assert_eq!(store.get("resumes/u/f").await.unwrap(), b"%PDF-");
        store.delete("resumes/u/f").await.unwrap();
        assert!(matches!(
            store.get("resumes/u/f").await,
            Err(StorageError::NotFound)
        ));
        store.delete("resumes/u/f").await.unwrap(); // already gone
        assert!(matches!(
            store.put("../escape", vec![1], "x").await,
            Err(StorageError::BadKey)
        ));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_fallback_store_holds_the_fallback_keys_and_the_main_one_the_rest() {
        let base = std::env::temp_dir().join(format!("jobboard-test-{}", uuid::Uuid::new_v4()));
        let (main_dir, fallback_dir) = (base.join("main"), base.join("fallback"));
        let store = Storage::split(
            Storage::Fs(FsStore::new(&main_dir)),
            Storage::Fs(FsStore::new(&fallback_dir)),
        );
        assert!(store.has_fallback());
        assert_eq!(store.driver(), "fs");
        assert_eq!(store.fallback_driver(), Some("fs"));

        store
            .put("resumes/u/a", b"%PDF-a".to_vec(), "application/pdf")
            .await
            .unwrap();
        let key = format!("{FALLBACK_PREFIX}resumes/u/b");
        assert!(is_fallback_key(&key) && !is_fallback_key("resumes/u/a"));
        store
            .put(&key, b"%PDF-b".to_vec(), "application/pdf")
            .await
            .unwrap();
        // Each file is in its own bucket only.
        assert!(main_dir.join("resumes/u/a").exists());
        assert!(!fallback_dir.join("resumes/u/a").exists());
        assert!(fallback_dir.join("fallback/resumes/u/b").exists());
        assert!(!main_dir.join("fallback/resumes/u/b").exists());
        assert_eq!(store.get("resumes/u/a").await.unwrap(), b"%PDF-a");
        assert_eq!(store.get(&key).await.unwrap(), b"%PDF-b");

        store.delete(&key).await.unwrap();
        assert!(matches!(store.get(&key).await, Err(StorageError::NotFound)));
        assert_eq!(store.get("resumes/u/a").await.unwrap(), b"%PDF-a");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_fallback_that_cant_be_used_is_left_out() {
        let dir = std::env::temp_dir().join("jobboard-test-unused");
        let store = Storage::split(
            Storage::Fs(FsStore::new(&dir)),
            Storage::Disabled("missing FALLBACK_S3_BUCKET".into()),
        );
        assert!(store.is_enabled() && !store.has_fallback());
        assert_eq!(store.fallback_driver(), None);
        // No main store: nothing is stored, not even in the fallback.
        let store = Storage::split(
            Storage::Disabled("STORAGE_DRIVER isn't set".into()),
            Storage::Fs(FsStore::new(&dir)),
        );
        assert!(!store.is_enabled());
        // Its settings are named with the prefix.
        let why = R2Store::from_s3_env("FALLBACK_TEST_").err().unwrap();
        assert!(why.contains("FALLBACK_TEST_S3_ENDPOINT"), "{why}");
    }

    #[tokio::test]
    async fn disabled_storage_fails_closed() {
        let store = Storage::Disabled("STORAGE_DRIVER isn't set".into());
        assert!(!store.is_enabled());
        assert!(matches!(
            store.put("k", vec![], "x").await,
            Err(StorageError::Disabled(_))
        ));
    }

    #[test]
    fn r2_signs_requests_locally() {
        let store = R2Store::new(
            "https://acct.r2.cloudflarestorage.com",
            "resumes",
            "id",
            "secret",
        )
        .unwrap();
        let url = store
            .bucket
            .get_object(Some(&store.credentials), "resumes/u/f")
            .sign(SIGNATURE_TTL);
        assert_eq!(url.host_str(), Some("acct.r2.cloudflarestorage.com"));
        assert!(url.path().starts_with("/resumes/resumes/u/f"));
        assert!(url.query().unwrap().contains("X-Amz-Signature="));
    }

    #[test]
    fn s3_compatible_buckets_sign_for_their_region() {
        let mut store = R2Store::with_region(
            "https://s3.us-west-004.backblazeb2.com",
            "job-board-resumes",
            "keyid",
            "secret",
            "us-west-004",
        )
        .unwrap();
        store.driver = "s3";
        let url = store
            .bucket
            .put_object(Some(&store.credentials), "resumes/u/f")
            .sign(SIGNATURE_TTL);
        assert_eq!(url.host_str(), Some("s3.us-west-004.backblazeb2.com"));
        assert!(url.path().starts_with("/job-board-resumes/resumes/u/f"));
        let query = url.query().unwrap();
        assert!(query.contains("us-west-004%2Fs3%2Faws4_request"), "{query}");
        assert_eq!(Storage::R2(Box::new(store)).driver(), "s3");
    }
}
