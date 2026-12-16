//! FileCopy lives on the same ordered stream as the desktop. Only the native
//! host can claim a transfer. Never expose this port to a web client.
use super::{Backlog, Shared, Uplink, discard, pointer_event, send};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::mpsc;

const MAX_COPY: usize = 1 << 20;
const MAX_DRAG: usize = 8 << 20;

#[derive(Default)]
pub(super) struct Files {
    pub(super) offer: Option<Vec<u8>>,
    active: Option<(u32, mpsc::Sender<Vec<u8>>)>,
}

/// Owned by one native job. The weak handles cannot keep an old engine alive.
pub struct Port {
    id: u32,
    upload: bool,
    awaiting_drop: AtomicBool,
    offer: Mutex<Option<Vec<u8>>>,
    receiver: tokio::sync::Mutex<mpsc::Receiver<Vec<u8>>>,
    uplink: Weak<tokio::sync::Mutex<Uplink>>,
    backlog: Arc<Backlog>,
    files: Weak<Mutex<Files>>,
    desktop: Weak<Mutex<super::DesktopState>>,
    display: Weak<Mutex<super::DisplayState>>,
}

impl Files {
    pub(super) fn reset_drag(&mut self) {
        self.offer = None;
    }

    pub(super) fn open(
        shared: &Shared,
        backlog: &Arc<Backlog>,
        id: u32,
        upload: bool,
        clipboard: bool,
    ) -> Option<Port> {
        let files = &shared.files;
        let mut state = files.lock().unwrap();
        if id == 0 || state.active.as_ref().is_some_and(|(_, tx)| !tx.is_closed()) {
            return None;
        }
        let offer = if upload || clipboard {
            None
        } else {
            Some(state.offer.take()?)
        };
        let (tx, rx) = mpsc::channel(32);
        state.active = Some((id, tx));
        Some(Port {
            id,
            upload,
            awaiting_drop: AtomicBool::new(false),
            offer: Mutex::new(offer),
            receiver: tokio::sync::Mutex::new(rx),
            uplink: Arc::downgrade(&shared.uplink),
            desktop: Arc::downgrade(&shared.desktop),
            display: Arc::downgrade(&shared.display),
            backlog: Arc::clone(backlog),
            files: Arc::downgrade(files),
        })
    }
}

impl Port {
    pub fn take_offer(&self) -> Option<Vec<u8>> {
        self.offer.lock().unwrap().take()
    }

    /// Position the Mac's native drop helper at the point where Explorer
    /// released the drag. No file bytes go out until the Mac replies.
    pub async fn drop_at(&self, x: f64, y: f64, raw: u32, data: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.upload
                && (0.0..1.0).contains(&x)
                && (0.0..1.0).contains(&y)
                && raw > 0
                && raw <= 65536
                && !data.is_empty()
                && data.len() <= 65536,
            "invalid drop"
        );
        let desktop = self
            .desktop
            .upgrade()
            .ok_or_else(|| anyhow::anyhow!("desktop closed"))?;
        let display = self
            .display
            .upgrade()
            .ok_or_else(|| anyhow::anyhow!("display closed"))?;
        let (x, y) = {
            let d = desktop.lock().unwrap();
            anyhow::ensure!(!d.covered, "desktop is covered");
            let ((w, h), _) = d.shown();
            let pos = ((x * f64::from(w)) as i32, (y * f64::from(h)) as i32);
            match &d.composed {
                Some(c) => c
                    .to_framebuffer(pos.0, pos.1)
                    .ok_or_else(|| anyhow::anyhow!("outside a display"))?,
                None => pos,
            }
        };
        let (x, y) = display.lock().unwrap().apple_pointer(x, y);
        let (x, y) = {
            let d = desktop.lock().unwrap();
            d.hp_span_point(d.view.active, x, y)
        };
        let at = (u16::try_from(x)?, u16::try_from(y)?);
        let mut msg = pointer_event(0, at).to_vec();
        msg.extend_from_slice(&[0x20, 0, 0, 0]);
        msg.extend_from_slice(&self.id.to_be_bytes());
        msg.extend_from_slice(&raw.to_be_bytes());
        msg.extend_from_slice(&(data.len() as u32).to_be_bytes());
        msg.extend_from_slice(data);
        // The native helper posts its own initial press.
        msg.extend_from_slice(&pointer_event(0, at));
        self.awaiting_drop.store(true, Ordering::Release);
        self.queue(&msg).await
    }

    pub fn close(&self) {
        if let Some(files) = self.files.upgrade() {
            let mut state = files.lock().unwrap();
            if state.active.as_ref().is_some_and(|(id, _)| *id == self.id) {
                state.active = None;
            }
        }
    }

    pub async fn receive(&self) -> Option<Vec<u8>> {
        self.receiver.lock().await.recv().await
    }

    /// The caller supplies only the FileCopy command and its body. Frame it
    /// here, with this job's ID. Throttle outside the shared writer lock.
    pub async fn write(&self, command: u16, data: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(
            data.len() <= MAX_COPY - 8
                && matches!(
                    (self.upload, command),
                    (true, 2 | 100..=104) | (false, 1 | 3 | 4 | 200 | 300) | (_, 5)
                ),
            "invalid file command"
        );
        // Before StartFileReceive, the remote drag helper owns this gesture.
        // An empty DropEvent cancels it even if Finder never returned a path.
        if command == 5 && self.awaiting_drop.swap(false, Ordering::AcqRel) {
            let mut cancel = [0u8; 16];
            cancel[0] = 0x20;
            cancel[4..8].copy_from_slice(&self.id.to_be_bytes());
            return self.queue(&cancel).await;
        }
        if command == 2 {
            self.awaiting_drop.store(false, Ordering::Release);
        }
        let mut msg = vec![0x22, 0];
        msg.extend_from_slice(&((data.len() + 8) as u32).to_be_bytes());
        msg.extend_from_slice(&1u16.to_be_bytes());
        msg.extend_from_slice(&command.to_be_bytes());
        msg.extend_from_slice(&self.id.to_be_bytes());
        msg.extend_from_slice(data);
        self.queue(&msg).await
    }

    async fn queue(&self, msg: &[u8]) -> anyhow::Result<()> {
        tokio::time::timeout(Duration::from_secs(15), self.backlog.room(256 * 1024)).await?;
        let current = self.files.upgrade().is_some_and(|files| {
            files
                .lock()
                .unwrap()
                .active
                .as_ref()
                .is_some_and(|(id, _)| *id == self.id)
        });
        anyhow::ensure!(current, "file copy ended");
        let uplink = self
            .uplink
            .upgrade()
            .ok_or_else(|| anyhow::anyhow!("desktop closed"))?;
        send(&uplink, msg).await
    }
}

/// Consume exactly one message, even when transfers are disabled, the job
/// has gone away, or a drag stays entirely within Finder.
pub(super) async fn read<R: AsyncRead + Unpin>(
    reader: &mut R,
    kind: u8,
    files: &Mutex<Files>,
) -> anyhow::Result<()> {
    let (head, cap) = match kind {
        0x20 => (16, MAX_DRAG),
        0x1e => (12, 4096),
        0x22 => (6, MAX_COPY),
        _ => unreachable!(),
    };
    let mut frame = vec![0; head];
    frame[0] = kind;
    reader.read_exact(&mut frame[1..]).await?;
    let len = u32::from_be_bytes(frame[head - 4..].try_into().unwrap()) as usize;
    if kind == 0x20 {
        files.lock().unwrap().reset_drag();
    }
    if kind != 0x20 && (len > cap || (kind == 0x22 && len < 8)) {
        // Do not report success after discarding a malformed file message.
        files.lock().unwrap().active = None;
    }
    if len > cap || len == 0 {
        return discard(reader, len as u64).await;
    }
    frame.resize(head + len, 0);
    reader.read_exact(&mut frame[head..]).await?;
    let mut state = files.lock().unwrap();
    if kind == 0x20 {
        state.offer = Some(frame);
    } else if let Some((id, tx)) = &state.active {
        let offset = if kind == 0x22 { 10 } else { 4 };
        // The sender may outpace a slow disk. Never let that stall the
        // framebuffer, and never silently lose a block in a successful copy.
        if frame.get(offset..offset + 4) == Some(&id.to_be_bytes()) && tx.try_send(frame).is_err() {
            state.active = None;
        }
    }
    Ok(())
}
