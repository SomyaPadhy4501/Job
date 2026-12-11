//! Checks that a request to `/api/alexa` really comes from Alexa, as Amazon
//! requires of a skill hosted outside AWS Lambda:
//!
//! 1. `SignatureCertChainUrl` is `https://s3.amazonaws.com/echo.api/…`
//!    (port 443 only, path compared after `..` is resolved).
//! 2. The certificate chain it serves is valid now, chains to a trusted root
//!    and names `echo-api.amazon.com`.
//! 3. `Signature-256` is that certificate's RSA SHA-256 signature of the raw
//!    request body.
//! 4. The request's `timestamp` is within 150 seconds of now (no replays).
//!
//! Chains are kept for an hour per URL, so a warm function checks a
//! request without fetching anything.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, ServerName, TrustAnchor, UnixTime};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

/// The name Amazon's signing certificate must carry.
const SIGNER: &str = "echo-api.amazon.com";
/// How far a request's timestamp may be from now.
pub const MAX_SKEW_SECONDS: i64 = 150;
/// How long a fetched chain is trusted before it's fetched again.
const CHAIN_TTL: Duration = Duration::from_secs(3600);
const FETCH_TIME: Duration = Duration::from_secs(3);
/// Amazon's chains are a few kilobytes.
const MAX_CHAIN_BYTES: usize = 64 * 1024;

type Chains = HashMap<String, (Vec<CertificateDer<'static>>, Instant)>;

fn chains() -> &'static Mutex<Chains> {
    static CHAINS: OnceLock<Mutex<Chains>> = OnceLock::new();
    CHAINS.get_or_init(Default::default)
}

/// Whether a `SignatureCertChainUrl` is one Amazon would sign with.
pub fn cert_url_ok(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    // The parser lower-cases the scheme and host, drops the default port
    // and resolves "..", as Amazon's rules ask.
    url.scheme() == "https"
        && url.host_str() == Some("s3.amazonaws.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path().starts_with("/echo.api/")
}

/// Whether an Alexa request's `timestamp` is close enough to `now`.
pub fn timestamp_ok(stamp: &str, now: OffsetDateTime) -> bool {
    OffsetDateTime::parse(stamp.trim(), &Rfc3339)
        .is_ok_and(|t| (now - t).whole_seconds().abs() <= MAX_SKEW_SECONDS)
}

/// Checks the request's signature and timestamp. The error says which check
/// failed (for the log; it holds nothing personal).
pub async fn check(
    http: &reqwest::Client,
    headers: &HeaderMap,
    body: &[u8],
    timestamp: &str,
) -> Result<(), String> {
    if !timestamp_ok(timestamp, OffsetDateTime::now_utc()) {
        return Err("the request's timestamp is too old or in the future".into());
    }
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .unwrap_or("")
    };
    let url = header("signaturecertchainurl");
    if !cert_url_ok(url) {
        return Err("SignatureCertChainUrl isn't Amazon's".into());
    }
    let signature = STANDARD
        .decode(header("signature-256"))
        .map_err(|_| "Signature-256 is missing or isn't base64".to_owned())?;
    if signature.is_empty() {
        return Err("Signature-256 is missing".into());
    }
    let chain = chain(http, url).await?;
    verify(
        &chain,
        body,
        &signature,
        webpki_roots::TLS_SERVER_ROOTS,
        UnixTime::now(),
    )
}

/// The chain at `url`, from the cache or fetched.
async fn chain(http: &reqwest::Client, url: &str) -> Result<Vec<CertificateDer<'static>>, String> {
    if let Some((certs, at)) = chains().lock().ok().and_then(|c| c.get(url).cloned())
        && at.elapsed() < CHAIN_TTL
    {
        return Ok(certs);
    }
    let res = http
        .get(url)
        .timeout(FETCH_TIME)
        .send()
        .await
        .map_err(|e| format!("fetching the certificate chain: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("fetching the certificate chain: {}", res.status()));
    }
    let pem = res
        .bytes()
        .await
        .map_err(|e| format!("reading the certificate chain: {e}"))?;
    if pem.len() > MAX_CHAIN_BYTES {
        return Err("the certificate chain is too large".into());
    }
    let certs = parse_chain(&pem)?;
    if let Ok(mut c) = chains().lock() {
        c.retain(|_, (_, at)| at.elapsed() < CHAIN_TTL);
        c.insert(url.to_owned(), (certs.clone(), Instant::now()));
    }
    Ok(certs)
}

fn parse_chain(pem: &[u8]) -> Result<Vec<CertificateDer<'static>>, String> {
    let certs = CertificateDer::pem_slice_iter(pem)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "the certificate chain isn't PEM".to_owned())?;
    if certs.is_empty() {
        return Err("the certificate chain is empty".into());
    }
    Ok(certs)
}

/// The signing certificate (the chain's first) is valid at `now`, chains to
/// one of `roots` through the rest, names Amazon's signer and signed `body`.
fn verify(
    chain: &[CertificateDer<'static>],
    body: &[u8],
    signature: &[u8],
    roots: &[TrustAnchor<'_>],
    now: UnixTime,
) -> Result<(), String> {
    let (leaf, intermediates) = chain
        .split_first()
        .ok_or_else(|| "the certificate chain is empty".to_owned())?;
    let cert = webpki::EndEntityCert::try_from(leaf)
        .map_err(|e| format!("the signing certificate can't be read: {e}"))?;
    cert.verify_for_usage(
        webpki::ALL_VERIFICATION_ALGS,
        roots,
        intermediates,
        now,
        webpki::KeyUsage::server_auth(),
        None,
        None,
    )
    .map_err(|e| format!("the signing certificate isn't trusted: {e}"))?;
    let signer = ServerName::try_from(SIGNER).map_err(|_| "bad signer name".to_owned())?;
    cert.verify_is_valid_for_subject_name(&signer)
        .map_err(|e| format!("the signing certificate isn't Amazon's: {e}"))?;
    cert.verify_signature(webpki::ring::RSA_PKCS1_2048_8192_SHA256, body, signature)
        .map_err(|_| "the signature doesn't match the body".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_amazons_cert_urls_pass() {
        // Amazon's own examples of valid and invalid URLs.
        for ok in [
            "https://s3.amazonaws.com/echo.api/echo-api-cert.pem",
            "https://s3.amazonaws.com:443/echo.api/echo-api-cert.pem",
            "https://s3.amazonaws.com/echo.api/../echo.api/echo-api-cert.pem",
            "HTTPS://s3.amazonaws.com/echo.api/echo-api-cert.pem",
            "https://S3.AMAZONAWS.COM/echo.api/echo-api-cert.pem",
        ] {
            assert!(cert_url_ok(ok), "{ok} should pass");
        }
        for bad in [
            "http://s3.amazonaws.com/echo.api/echo-api-cert.pem",
            "https://notamazon.com/echo.api/echo-api-cert.pem",
            "https://s3.amazonaws.com/EcHo.aPi/echo-api-cert.pem",
            "https://s3.amazonaws.com/invalid.path/echo-api-cert.pem",
            "https://s3.amazonaws.com:563/echo.api/echo-api-cert.pem",
            "https://s3.amazonaws.com/echo.api/../evil/echo-api-cert.pem",
            "https://user@s3.amazonaws.com/echo.api/echo-api-cert.pem",
            "https://s3.amazonaws.com.evil.example/echo.api/echo-api-cert.pem",
            "",
            "not a url",
        ] {
            assert!(!cert_url_ok(bad), "{bad} should fail");
        }
    }

    #[test]
    fn timestamps_must_be_fresh() {
        let now = OffsetDateTime::parse("2026-12-10T12:00:00Z", &Rfc3339).unwrap();
        assert!(timestamp_ok("2026-12-10T12:00:00Z", now));
        assert!(timestamp_ok("2026-12-10T11:57:40Z", now));
        assert!(timestamp_ok("2026-12-10T12:02:00Z", now));
        assert!(!timestamp_ok("2026-12-10T11:57:00Z", now));
        assert!(!timestamp_ok("2026-12-10T12:03:00Z", now));
        assert!(!timestamp_ok("", now));
        assert!(!timestamp_ok("yesterday", now));
    }

    #[test]
    fn a_chain_must_be_pem() {
        assert!(parse_chain(b"").is_err());
        assert!(parse_chain(b"not a certificate").is_err());
    }

    // tests/fixtures/alexa: a test root, a certificate it issued for
    // echo-api.amazon.com and one for another name, and a body signed by
    // each (made with openssl; the keys aren't kept).
    const ROOT: &str = include_str!("../tests/fixtures/alexa/root.pem");
    const SIGNER_CERT: &str = include_str!("../tests/fixtures/alexa/signer.pem");
    const OTHER_CERT: &str = include_str!("../tests/fixtures/alexa/other-signer.pem");
    const SELF_SIGNED: &str = include_str!("../tests/fixtures/alexa/self-signed.pem");
    const BODY: &str = include_str!("../tests/fixtures/alexa/body.json");
    const SIGNATURE: &str = include_str!("../tests/fixtures/alexa/body.sig.b64");
    const OTHER_SIGNATURE: &str = include_str!("../tests/fixtures/alexa/other.sig.b64");

    fn check_with(cert: &str, body: &[u8], signature_b64: &str) -> Result<(), String> {
        let root = parse_chain(ROOT.as_bytes()).unwrap().remove(0);
        let anchor = webpki::anchor_from_trusted_cert(&root).unwrap();
        let chain = parse_chain(cert.as_bytes())?;
        let signature = STANDARD.decode(signature_b64.trim()).unwrap();
        verify(&chain, body, &signature, &[anchor], UnixTime::now())
    }

    #[test]
    fn a_body_signed_by_the_signer_passes() {
        check_with(SIGNER_CERT, BODY.as_bytes(), SIGNATURE).unwrap();
    }

    #[test]
    fn a_changed_body_fails() {
        let changed = BODY.replace("LaunchRequest", "IntentRequest");
        let err = check_with(SIGNER_CERT, changed.as_bytes(), SIGNATURE).unwrap_err();
        assert!(err.contains("doesn't match"), "{err}");
    }

    #[test]
    fn a_certificate_for_another_name_fails() {
        let err = check_with(OTHER_CERT, BODY.as_bytes(), OTHER_SIGNATURE).unwrap_err();
        assert!(err.contains("isn't Amazon's"), "{err}");
    }

    #[test]
    fn a_certificate_from_another_root_fails() {
        let err = check_with(SELF_SIGNED, BODY.as_bytes(), SIGNATURE).unwrap_err();
        assert!(err.contains("isn't trusted"), "{err}");
        // Nor does the real list of roots trust the test root.
        let chain = parse_chain(SIGNER_CERT.as_bytes()).unwrap();
        let signature = STANDARD.decode(SIGNATURE.trim()).unwrap();
        let err = verify(
            &chain,
            BODY.as_bytes(),
            &signature,
            webpki_roots::TLS_SERVER_ROOTS,
            UnixTime::now(),
        )
        .unwrap_err();
        assert!(err.contains("isn't trusted"), "{err}");
    }
}
