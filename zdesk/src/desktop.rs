//! One in-process gateway for one desktop connection. All state belongs to the
//! returned handle and its router. No command line, config file or worker
//! process is involved. The normal SPA, claim and WebSocket routes are shared
//! with a standalone gateway.

use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, Result, ensure};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use crate::auth::{GatewayAuth, WorkerToken};
use crate::config::{
    AppConfig, Branding, ListenAddr, Logo, LogoSource, Protocol, Subtype, TargetConfig,
};
use crate::language::Language;
use crate::session::SessionManager;
use crate::{server, throughput};

/// A single device chosen by the desktop application. Intentionally neither
/// Debug nor Serialize. The icon is supplied by the native host, never the page.
pub struct DesktopTarget {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub mode: String,
    pub username: String,
    pub password: String,
    pub virtual_display: bool,
    pub logo: PathBuf,
}

impl DesktopTarget {
    /// Keep the desktop API narrower than a config file. There is no field
    /// for changing the listener, selecting a relay, or adding another target.
    fn into_target(self) -> Result<(TargetConfig, Branding)> {
        let (protocol, subtype) = match self.mode.as_str() {
            "rdp" => (Protocol::Rdp, None),
            "vnc" => (Protocol::Vnc, None),
            "ard" => (Protocol::Vnc, Some(Subtype::Ard)),
            "ard-high-performance" => (Protocol::Vnc, Some(Subtype::ArdHighPerformance)),
            _ => anyhow::bail!("unknown desktop protocol"),
        };
        ensure!(!self.name.trim().is_empty(), "missing device name");
        ensure!(
            self.port != 0
                && !self.host.is_empty()
                && self.host.chars().count() <= 253
                && !self.host.contains(['/', '\\', '?', '#', '@'])
                && !self
                    .host
                    .chars()
                    .any(|c| c.is_control() || c.is_whitespace()),
            "invalid device address"
        );
        ensure!(
            !self.password.contains(['\r', '\n', '\0']),
            "invalid desktop password"
        );
        ensure!(
            self.logo.is_absolute() && self.logo.file_name().is_some_and(|f| f == "brand.svg"),
            "expected the application's brand.svg"
        );
        let plain_vnc = protocol == Protocol::Vnc && subtype.is_none();
        if plain_vnc {
            ensure!(self.username.is_empty(), "unexpected VNC account");
        } else {
            ensure!(
                !self.username.trim().is_empty() && !self.password.is_empty(),
                "missing desktop account credentials"
            );
        }
        let mut target = TargetConfig {
            name: self.name,
            host: self.host,
            port: self.port,
            protocol,
            subtype,
            username: self.username,
            password: Default::default(),
            password_ref: None,
            vnc_password: Default::default(),
            vnc_password_ref: None,
            relay: None,
            domain: None,
            size: None,
            virtual_display: subtype == Some(Subtype::Ard) && self.virtual_display,
            egfx: None,
            virtual_displays: 1,
        };
        // VNC uses the presence of a reference when choosing a security type.
        // The reference identifies the slot only. The secret moves directly
        // into the same redacted type a gateway uses after opening its vault.
        if !self.password.is_empty() {
            if plain_vnc {
                target.vnc_password_ref = Some("remote".into());
                target.vnc_password = self.password.into();
            } else {
                target.password_ref = Some("remote".into());
                target.password = self.password.into();
            }
        }
        let branding = Branding {
            text: "LinkDesk".into(),
            logo: Some(Logo {
                source: LogoSource::File(self.logo),
                mime: "image/svg+xml",
            }),
        };
        Ok((target, branding))
    }
}

/// Dropping the only stop sender also closes the server. An explicit shutdown
/// waits for the engine to end before the owner can start a replacement.
pub struct DesktopGateway {
    pub sessions: Arc<SessionManager>,
    origin: String,
    token: WorkerToken,
    stop: oneshot::Sender<()>,
    task: JoinHandle<Result<()>>,
}

impl DesktopGateway {
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// The owner installs this value as an HttpOnly cookie in the isolated
    /// browser session for this gateway only.
    pub fn cookie(&self) -> &str {
        self.token.as_str()
    }

    pub fn is_finished(&self) -> bool {
        self.task.is_finished()
    }

    /// Cancellation-safe when racing an explicit shutdown request. Once
    /// completed, drop this handle without awaiting the task a second time.
    pub async fn finished(&mut self) -> Result<()> {
        (&mut self.task)
            .await
            .context("desktop server task failed")?
    }

    pub async fn shutdown(self) -> Result<()> {
        let _ = self.stop.send(());
        self.task.await.context("desktop server task failed")?
    }
}

/// Bind the ephemeral port before handing it to the caller. Each launch
/// mints an independent token and owns an independent session slot.
pub async fn start(target: DesktopTarget) -> Result<DesktopGateway> {
    let (target, branding) = target.into_target()?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .context("cannot bind desktop loopback listener")?;
    let address = listener.local_addr()?;
    let token = WorkerToken::generate();
    let throughput = throughput::start(None, vec![target.name.clone()])?;
    let config = AppConfig {
        listen: ListenAddr::Tcp(address.to_string()),
        targets: vec![target],
        auth: GatewayAuth::Token(token.clone()),
        branding,
        meter: None,
        hevc_wasm: None,
        base_path: String::new(),
        language: Language::ZhCn,
    };
    let sessions = Arc::new(SessionManager::new(config.targets.clone()));
    let app = server::router_with_sessions(config, Arc::clone(&sessions), throughput, None);
    let (stop, stopping) = oneshot::channel();
    let owner = Arc::clone(&sessions);
    let task = tokio::spawn(async move {
        let (drain, draining) = oneshot::channel::<()>();
        let serving = axum::serve(server::NodelayListener(listener), app)
            .with_graceful_shutdown(async move {
                let _ = draining.await;
            })
            .into_future();
        tokio::pin!(serving);
        let result = tokio::select! {
            result = &mut serving => result,
            _ = stopping => {
                // Stop accepting and close HTTP keepalives. A client that
                // never finishes an HTTP request must not hold a window open.
                let _ = drain.send(());
                tokio::time::timeout(Duration::from_secs(1), serving)
                    .await
                    .unwrap_or(Ok(()))
            }
        };
        // Upgraded WebSockets outlive the HTTP server. End their claim and
        // engine explicitly, including when the page was already detached.
        sessions.log_out();
        sessions
            .await_engine_exit()
            .await
            .context("desktop engine did not stop within its shutdown deadline")?;
        result.context("desktop listener failed")
    });
    Ok(DesktopGateway {
        sessions: owner,
        origin: format!("http://{address}"),
        token,
        stop,
        task,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt as _;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio::net::TcpStream;

    fn device(mode: &str) -> DesktopTarget {
        DesktopTarget {
            name: "fixture".into(),
            host: "127.0.0.1".into(),
            port: 5900,
            mode: mode.into(),
            username: if mode == "vnc" { "" } else { "fixture-user" }.into(),
            password: "fixture-password".into(),
            virtual_display: false,
            logo: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tmp/brand.svg"),
        }
    }

    #[test]
    fn device_credentials_stay_in_the_correct_slot() {
        for (mode, protocol, subtype) in [
            ("rdp", Protocol::Rdp, None),
            ("ard", Protocol::Vnc, Some(Subtype::Ard)),
            (
                "ard-high-performance",
                Protocol::Vnc,
                Some(Subtype::ArdHighPerformance),
            ),
            ("vnc", Protocol::Vnc, None),
        ] {
            let mut device = device(mode);
            device.virtual_display = true;
            let (target, _) = device.into_target().unwrap();
            assert_eq!((target.protocol, target.subtype), (protocol, subtype));
            assert_eq!(target.virtual_display, mode == "ard");
            assert_eq!(target.password_ref.is_some(), mode != "vnc");
            assert_eq!(target.vnc_password_ref.is_some(), mode == "vnc");
            assert_eq!(target.password.is_empty(), mode == "vnc");
            assert_eq!(target.vnc_password.is_empty(), mode != "vnc");
            assert!(!format!("{target:?}").contains("fixture-password"));
        }
        let mut plain = device("vnc");
        plain.password.clear();
        let (target, _) = plain.into_target().unwrap();
        assert!(target.password_ref.is_none() && target.vnc_password_ref.is_none());
    }

    #[test]
    fn bad_device_options_are_rejected_before_binding() {
        assert!(device("unexpected").into_target().is_err());
        let mut target = device("ard");
        target.password.clear();
        assert!(target.into_target().is_err());
        let mut target = device("rdp");
        target.username.clear();
        assert!(target.into_target().is_err());
        let mut target = device("vnc");
        target.host = "http://example.invalid".into();
        assert!(target.into_target().is_err());
        let mut target = device("vnc");
        target.port = 0;
        assert!(target.into_target().is_err());
    }

    async fn get(address: &str, path: &str, cookie: &str) -> String {
        let mut socket = TcpStream::connect(address).await.unwrap();
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\nCookie: {}={cookie}\r\n\r\n",
            crate::auth::COOKIE_NAME
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).await.unwrap();
        response
    }

    #[tokio::test]
    async fn parallel_gateways_have_separate_listeners_and_logins() {
        let mut first = start(device("ard")).await.unwrap();
        let second = start(device("rdp")).await.unwrap();
        let a = first.origin().strip_prefix("http://").unwrap();
        let b = second.origin().strip_prefix("http://").unwrap();
        assert!(a.starts_with("127.0.0.1:") && b.starts_with("127.0.0.1:"));
        assert_ne!(a, b);
        let page = get(a, "/", "").await;
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("<html"));
        for cookie in ["", second.cookie()] {
            assert!(
                get(a, "/api/targets", cookie)
                    .await
                    .starts_with("HTTP/1.1 401")
            );
        }
        let targets = get(a, "/api/targets", first.cookie()).await;
        assert!(targets.starts_with("HTTP/1.1 200") && targets.contains("\"ard\""));
        assert!(!targets.contains("fixture-user") && !targets.contains("fixture-password"));
        let mut idle = TcpStream::connect(a).await.unwrap();
        assert!(!first.is_finished() && first.finished().now_or_never().is_none());
        first.shutdown().await.unwrap();
        // An idle keepalive must be closed as well as the listener. Windows
        // can report a reset in place of EOF when closing an unaccepted socket.
        let closed = tokio::time::timeout(Duration::from_secs(2), idle.read(&mut [0]))
            .await
            .expect("idle HTTP connection survived gateway shutdown");
        assert!(!matches!(closed, Ok(1..)));
        let still_running = get(b, "/api/targets", second.cookie()).await;
        assert!(still_running.starts_with("HTTP/1.1 200") && still_running.contains("\"rdp\""));
        second.shutdown().await.unwrap();
    }
}
