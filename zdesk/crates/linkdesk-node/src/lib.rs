//! In-process Node-API binding for the LinkDesk main process. A handle owns
//! exactly one desktop. No global registry or child process is involved.
use napi_derive::napi;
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
    pub logo: String,
}

#[napi]
pub struct Gateway {
    origin: String,
    cookie: String,
    stop: watch::Sender<bool>,
    done: watch::Receiver<Option<bool>>,
}

#[napi]
impl Gateway {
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
        logo: input.logo.into(),
    };
    let mut server = desktop::start(target)
        .await
        .map_err(|_| napi::Error::from_status(napi::Status::GenericFailure))?;
    let (stop, mut stopping) = watch::channel(false);
    let (complete, done) = watch::channel(None);
    let gateway = Gateway {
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
