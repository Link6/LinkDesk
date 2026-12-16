//! In-process Node-API binding for the LinkDesk main process. A handle owns
//! exactly one desktop. No global registry or child process is involved.
mod clipboard;
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use zdesk::clipboard_files::{Receiver, Request, Source};
use zdesk::desktop::{self, DesktopTarget};

#[napi]
pub struct ClipboardSelection {
    source: Arc<Source>,
    changes: Receiver,
}

#[napi]
impl ClipboardSelection {
    #[napi]
    pub fn current(&self) -> bool {
        matches!(self.changes.has_changed(), Ok(false))
    }

    #[napi]
    pub fn urls(&self) -> Option<Vec<String>> {
        match &*self.source {
            Source::Apple(urls) => Some(urls.clone()),
            _ => None,
        }
    }

    #[napi]
    pub fn descriptors(&self) -> Option<Buffer> {
        match &*self.source {
            Source::Rdp(data, _) => Some(data.clone().into()),
            _ => None,
        }
    }

    #[napi]
    pub async fn read_file(&self, index: u32, offset: u32, count: u32) -> Option<Buffer> {
        let Source::Rdp(_, tx) = &*self.source else {
            return None;
        };
        if !self.current() || count > 512 * 1024 {
            return None;
        }
        let (reply, rx) = tokio::sync::oneshot::channel();
        tx.try_send(Request {
            index,
            offset: offset.into(),
            count,
            reply,
        })
        .ok()?;
        let data = tokio::time::timeout(Duration::from_secs(30), rx)
            .await
            .ok()?
            .ok()?;
        self.current().then(|| data.into())
    }
}

#[napi]
pub struct FileCopy {
    port: zdesk::vnc::FilePort,
}

#[napi]
impl FileCopy {
    #[napi]
    pub fn take_offer(&self) -> Option<Buffer> {
        self.port.take_offer().map(Buffer::from)
    }
    #[napi]
    pub async fn drop_at(&self, x: f64, y: f64, raw: u32, data: Buffer) -> napi::Result<()> {
        self.port
            .drop_at(x, y, raw, &data)
            .await
            .map_err(|_| napi::Error::from_reason("无法在此位置放置文件。"))
    }
    #[napi]
    pub async fn write(&self, command: u16, data: Buffer) -> napi::Result<()> {
        self.port
            .write(command, &data)
            .await
            .map_err(|_| napi::Error::from_reason("file transfer unavailable"))
    }
    #[napi]
    pub async fn receive(&self) -> Option<Buffer> {
        self.port.receive().await.map(Buffer::from)
    }
    #[napi]
    pub fn close(&self) {
        self.port.close();
    }
}

#[napi]
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

// Input only. Never serialize a target back to the application or log an
// error carrying its address, user-supplied fields or credentials.
#[napi(object, object_to_js = false)]
pub struct Connection {
    pub name: String,
    pub mode: String,
    pub host: String,
    pub port: u32,
    pub username: String,
    pub password: String,
    pub virtual_display: Option<bool>,
    pub logo: String,
}

#[napi]
pub struct Gateway {
    apple: bool,
    sessions: Arc<zdesk::session::SessionManager>,
    origin: String,
    cookie: String,
    stop: watch::Sender<bool>,
    done: watch::Receiver<Option<bool>>,
}

#[napi]
impl Gateway {
    #[napi]
    pub fn clipboard_version(&self) -> u32 {
        clipboard::version()
    }
    #[napi]
    pub fn write_clipboard_files(&self, version: u32, files: Vec<String>) -> bool {
        clipboard::write(version, files)
    }
    #[napi]
    pub async fn finder_selection(&self, since: i64) -> Option<ClipboardSelection> {
        if !self.apple || since < 0 {
            return None;
        }
        let (urls, changes) = tokio::time::timeout(
            Duration::from_secs(2),
            self.sessions.finder_selection(since as u64),
        )
        .await
        .ok()??;
        Some(ClipboardSelection {
            source: Arc::new(Source::Apple(urls)),
            changes,
        })
    }

    #[napi]
    pub async fn clipboard_files(&self, since: i64) -> napi::Result<Option<ClipboardSelection>> {
        let since = since as u64;
        let read = async {
            let Some(mut changes) = self.sessions.clipboard_files(false).await else {
                if self.apple {
                    return Err(napi::Error::from_reason(
                        "当前 Mac 屏幕共享会话未提供文件传输通道。",
                    ));
                }
                return Ok(None);
            };
            if self.apple {
                // Prefer the notification. A missing push must not turn the
                // manual button or a real copy into a read of stale cache.
                let refresh = since == 0
                    || tokio::time::timeout(
                        Duration::from_millis(450),
                        changes.wait_for(|s| s.changed >= since && s.source.is_some()),
                    )
                    .await
                    .is_err();
                if refresh {
                    let Some(fresh) = self.sessions.clipboard_files(true).await else {
                        return Err(napi::Error::from_reason(
                            "Mac 未返回剪贴板内容，请重新复制。",
                        ));
                    };
                    if !fresh.same_channel(&changes) {
                        return Ok(None);
                    }
                    changes = fresh;
                }
            } else if changes.wait_for(|s| s.changed >= since).await.is_err() {
                return Ok(None);
            }
            let snapshot = changes.borrow_and_update().clone();
            if snapshot.changed < since {
                return Ok(None);
            }
            Ok(snapshot
                .source
                .map(|source| ClipboardSelection { source, changes }))
        };
        match tokio::time::timeout(Duration::from_secs(5), read).await {
            Ok(result) => result,
            Err(_) if self.apple => Err(napi::Error::from_reason(
                "等待 Mac 剪贴板回复超时，请重试。",
            )),
            Err(_) => Ok(None),
        }
    }

    #[napi]
    pub async fn open_file_copy(
        &self,
        id: u32,
        upload: bool,
        clipboard: Option<bool>,
    ) -> Option<FileCopy> {
        self.sessions
            .open_file_copy(id, upload, clipboard.unwrap_or(false))
            .await
            .map(|port| FileCopy { port })
    }
    #[napi(getter)]
    pub fn origin(&self) -> &str {
        &self.origin
    }

    #[napi]
    pub fn take_cookie(&mut self) -> String {
        std::mem::take(&mut self.cookie)
    }

    #[napi]
    pub fn stop(&self) {
        self.stop.send_replace(true);
    }

    /// Also resolves if a server terminates independently of a stop request.
    #[napi]
    pub async fn closed(&self) -> bool {
        let mut done = self.done.clone();
        match done.wait_for(Option::is_some).await {
            Ok(result) => *result == Some(true),
            Err(_) => false,
        }
    }
}

#[napi]
pub async fn start(input: Connection) -> napi::Result<Gateway> {
    let apple = matches!(input.mode.as_str(), "ard" | "ard-high-performance");
    let target = DesktopTarget {
        name: input.name,
        mode: input.mode,
        host: input.host,
        port: u16::try_from(input.port)
            .map_err(|_| napi::Error::from_status(napi::Status::InvalidArg))?,
        username: input.username,
        password: input.password,
        virtual_display: input.virtual_display.unwrap_or(false),
        logo: input.logo.into(),
    };
    let mut server = desktop::start(target)
        .await
        .map_err(|_| napi::Error::from_status(napi::Status::GenericFailure))?;
    let (stop, mut stopping) = watch::channel(false);
    let (complete, done) = watch::channel(None);
    let gateway = Gateway {
        apple,
        sessions: Arc::clone(&server.sessions),
        origin: server.origin().to_owned(),
        cookie: server.cookie().to_owned(),
        stop,
        done,
    };
    tokio::spawn(async move {
        let result = tokio::select! {
            // Closing the JS handle also drops the only sender.
            _ = stopping.changed() => server.shutdown().await,
            result = server.finished() => result,
        };
        complete.send_replace(Some(result.is_ok()));
    });
    Ok(gateway)
}
