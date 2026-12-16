//! Native-only clipboard selections. Replacing the clipboard invalidates every
//! outstanding handle, including reads still waiting for a file contents PDU.
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, watch};

pub struct Request {
    pub index: u32,
    pub offset: u64,
    pub count: u32,
    pub reply: oneshot::Sender<Vec<u8>>,
}

pub enum Source {
    Apple(Vec<String>),
    Rdp(Vec<u8>, mpsc::Sender<Request>),
}

#[derive(Default, Clone)]
pub struct Snapshot {
    pub changed: u64,
    pub source: Option<Arc<Source>>,
}
pub type Receiver = watch::Receiver<Snapshot>;

// A pathname is only valid for the one native request which issued the
// Finder shortcut. Do not publish it as a reusable clipboard offer.
pub type FinderReply = mpsc::Sender<(Vec<String>, Receiver)>;

impl std::fmt::Debug for Offers {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Offers")
    }
}

#[derive(Default)]
pub(crate) struct Offers(watch::Sender<Snapshot>);

impl Offers {
    pub fn subscribe(&self) -> Receiver {
        self.0.subscribe()
    }

    // A refresh of the same Mac pasteboard must not invalidate the handle
    // currently downloading it. A real change notification always wins.
    pub fn apple_matches(&self, urls: Option<&[String]>) -> bool {
        match (self.0.borrow().source.as_deref(), urls) {
            (Some(Source::Apple(old)), Some(new)) => old == new,
            (None, None) => true,
            _ => false,
        }
    }

    pub fn set(&self, changed: u64, source: Option<Source>) {
        self.0.send_replace(Snapshot {
            changed,
            source: source.map(Arc::new),
        });
    }
}
