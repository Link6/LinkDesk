//! In-process Node-API binding for the LinkDesk main process. A handle owns
//! exactly one desktop. No global registry or child process is involved.
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use std::sync::Arc;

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
use tokio::sync::watch;
use zdesk::desktop::{self, DesktopTarget};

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
    sessions: Arc<zdesk::session::SessionManager>,
    origin: String,
    cookie: String,
    stop: watch::Sender<bool>,
    done: watch::Receiver<Option<bool>>,
}

#[napi]
impl Gateway {
    #[napi]
    pub async fn open_file_copy(&self, id: u32, upload: bool) -> Option<FileCopy> {
        self.sessions
            .open_file_copy(id, upload)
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
