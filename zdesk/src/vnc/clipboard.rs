//! Remote clipboard updates over RFB, Extended Clipboard and Apple's
//! pasteboard. The read loop owns the message boundary. Only a pasteboard
//! fetch can hold up framebuffer polling while waiting for another message.

use log::{debug, info, warn};
use tokio::io::{AsyncRead, AsyncReadExt as _};
use tokio::time::Instant;

use crate::encode::VideoSink;
use crate::protocol::{ClipboardSnapshot, MAX_CLIPBOARD_BYTES, ServerMsg};
use crate::{vnc_apple_clipboard, vnc_clipboard};

use super::{
    APPLE_CLIPBOARD_IDLE_GAP, Shared, cut_text_extended, discard, latin1_to_string, send,
    update_request,
};

/// A closed browser link is a normal end to this reader. Wire errors propagate.
pub(super) enum ClipboardRead {
    Continue,
    BrowserGone,
}

pub(super) struct ClipboardReader<'a> {
    shared: &'a Shared,
    sink: &'a VideoSink,
    // Present exactly while an incremental pixel request is deferred.
    resume_at: Option<Instant>,
}

impl<'a> ClipboardReader<'a> {
    pub(super) fn new(shared: &'a Shared, sink: &'a VideoSink) -> Self {
        Self {
            shared,
            sink,
            resume_at: None,
        }
    }

    pub(super) fn pause_polling(&mut self) {
        self.resume_at = Some(Instant::now() + APPLE_CLIPBOARD_IDLE_GAP);
    }

    /// A busy stream can take arbitrarily long to drain. Only an idle gap
    /// declares the native fetch unanswered.
    pub(super) fn message_started(&mut self) {
        if self.resume_at.is_some() {
            self.pause_polling();
        }
    }

    pub(super) async fn idle(&self) {
        match self.resume_at {
            Some(deadline) => tokio::time::sleep_until(deadline).await,
            None => std::future::pending().await,
        }
    }

    pub(super) async fn resume_after_idle(&mut self, incremental: bool) -> anyhow::Result<()> {
        {
            let mut state = self.shared.clipboard.lock().unwrap();
            state.apple_fetch_pending = false;
            state.apple_fetch_again = false;
            state.file_refresh = None;
            state.file_change = 0;
            // A late reply is an unsolicited push. Do not let it answer a
            // read the panel had not yet made.
            state.apple_requests = 0;
        }
        self.resume_at = None;
        let size = self.shared.desktop.lock().unwrap().poll_size();
        debug!("vnc: Apple pasteboard fetch left unanswered; resuming framebuffer polling");
        send(&self.shared.uplink, &update_request(incremental, size)).await
    }

    /// A change that raced a fetch earns one more fetch before polling resumes.
    /// Always consume the complete payload before settling the fetch.
    async fn finish_fetch(&mut self) -> anyhow::Result<bool> {
        let (requested, fetch_again) = self.shared.clipboard.lock().unwrap().finish_apple_fetch();
        if let Some(session_id) = fetch_again {
            send(&self.shared.uplink, &vnc_apple_clipboard::fetch(session_id)).await?;
        } else if self.resume_at.take().is_some() {
            let size = self.shared.desktop.lock().unwrap().poll_size();
            send(&self.shared.uplink, &update_request(true, size)).await?;
        }
        Ok(requested)
    }

    /// The cache answers a browser that attached after the push. Record the
    /// snapshot before sending it, even when the browser link has just closed.
    fn text(&self, text: String) -> ClipboardSnapshot {
        let mut state = self.shared.clipboard.lock().unwrap();
        let snapshot = ClipboardSnapshot::changed(text, state.remote.as_ref());
        state.remote = Some(snapshot.clone());
        snapshot
    }

    fn oversized(&self, bytes: u64) -> ClipboardSnapshot {
        let mut state = self.shared.clipboard.lock().unwrap();
        let snapshot = ClipboardSnapshot::oversized(bytes, state.remote.as_ref());
        state.remote = Some(snapshot.clone());
        snapshot
    }

    async fn emit(&self, snapshot: ClipboardSnapshot, requested: bool) -> ClipboardRead {
        let message = ServerMsg::Clipboard {
            text: snapshot.text,
            changed_at_ms: snapshot.changed_at_ms,
            requested,
            oversized_bytes: snapshot.oversized_bytes,
            unconfirmed: false,
        };
        if self.sink.msg(message).await.is_err() {
            ClipboardRead::BrowserGone
        } else {
            ClipboardRead::Continue
        }
    }

    pub(super) async fn read_cut_text<R: AsyncRead + Unpin>(
        &self,
        reader: &mut R,
    ) -> anyhow::Result<ClipboardRead> {
        let mut padding = [0u8; 3];
        reader.read_exact(&mut padding).await?;
        // A negative length marks an Extended Clipboard action.
        let signed = reader.read_i32().await?;
        let len = u64::from(signed.unsigned_abs());
        if len > MAX_CLIPBOARD_BYTES as u64 {
            // Consume the entire body to preserve framing. Report its size
            // instead of a partial copy that would look like the whole thing.
            discard(reader, len).await?;
            debug!(
                "vnc: remote clipboard is {len} bytes, over the {MAX_CLIPBOARD_BYTES} byte limit"
            );
            return Ok(self.emit(self.oversized(len), false).await);
        }
        let mut bytes = vec![0u8; len as usize];
        reader.read_exact(&mut bytes).await?;
        if signed < 0 {
            return self.extended_cut_text(&bytes).await;
        }

        let text = latin1_to_string(&bytes);
        debug!("vnc: remote clipboard updated, {} bytes", bytes.len());
        Ok(self.emit(self.text(text), false).await)
    }

    async fn extended_cut_text(&self, body: &[u8]) -> anyhow::Result<ClipboardRead> {
        let Shared {
            clipboard, uplink, ..
        } = self.shared;
        let message = match vnc_clipboard::parse(body) {
            Ok(message) => message,
            Err(e) => {
                // One malformed clipboard message is not worth the session. The
                // stream stayed in sync (the length told us how much to consume),
                // so the next copy can still work.
                warn!("vnc: unreadable extended clipboard message: {e:#}");
                return Ok(ClipboardRead::Continue);
            }
        };

        match message {
            // The server's opening move. Record what it can do, then answer with
            // ours — until this arrives the engine assumes latin-1.
            vnc_clipboard::Incoming::Caps(caps) => {
                debug!(
                    "vnc: extended clipboard available (actions {:#x}, formats {:#x})",
                    caps.actions, caps.formats
                );
                clipboard.lock().unwrap().server = Some(caps);
                send(uplink, &cut_text_extended(&vnc_clipboard::caps())).await?;
            }
            // The remote copied something. Ask for it, so the browser gets it
            // without anyone pressing Fetch.
            vnc_clipboard::Incoming::Notify(formats) => {
                if formats & vnc_clipboard::FORMAT_TEXT != 0 {
                    let request = vnc_clipboard::request(vnc_clipboard::FORMAT_TEXT);
                    send(uplink, &cut_text_extended(&request)).await?;
                } else {
                    // An image or file copy, or `formats == 0` for a clipboard
                    // that was cleared. Either way the remote no longer holds the
                    // text we cached, so drop it — a later Fetch answering with it
                    // would be reporting a clipboard that has moved on.
                    //
                    // Not forwarded as an empty push: the browser would clear an
                    // open panel over what may be a screenshot copy. Leaving the
                    // panel as it is until something asks is the quieter half of
                    // the same truth, and Fetch now answers correctly.
                    debug!("vnc: remote copied a format the browser cannot hold");
                    let mut state = clipboard.lock().unwrap();
                    state.remote = Some(ClipboardSnapshot::changed(
                        String::new(),
                        state.remote.as_ref(),
                    ));
                }
            }
            // The answer to that request, or — when there is too much of it to
            // carry — the size it would have been. Both are clipboard activity the
            // panel reports; only one of them has text in it.
            vnc_clipboard::Incoming::Provide(Some(text)) => {
                debug!(
                    "vnc: remote clipboard updated, {} bytes (utf-8)",
                    text.len()
                );
                return Ok(self.emit(self.text(text), false).await);
            }
            vnc_clipboard::Incoming::Provide(None) => {}
            // Refused, and reported as the size it was: the panel says so instead of
            // showing the first 512 KiB as though it were the whole clipboard.
            vnc_clipboard::Incoming::Oversized(bytes) => {
                debug!(
                    "vnc: remote clipboard is {bytes} bytes, over the {MAX_CLIPBOARD_BYTES} byte limit"
                );
                return Ok(self.emit(self.oversized(bytes), false).await);
            }
            // The server wants what the browser has. This is the deferred half of
            // a browser copy: we advertised with a notify, it asks here.
            vnc_clipboard::Incoming::Request(formats) => {
                let text = clipboard.lock().unwrap().local.clone();
                if let Some(text) = text
                    && formats & vnc_clipboard::FORMAT_TEXT != 0
                {
                    debug!("vnc: handing {} bytes to the remote's paste", text.len());
                    let provide = vnc_clipboard::provide(&text)?;
                    send(uplink, &cut_text_extended(&provide)).await?;
                }
            }
            // "What do you have?" — answered with a notify either way, since
            // silence would leave the server waiting.
            vnc_clipboard::Incoming::Peek => {
                let formats = match clipboard.lock().unwrap().local {
                    Some(_) => vnc_clipboard::FORMAT_TEXT,
                    None => 0,
                };
                send(uplink, &cut_text_extended(&vnc_clipboard::notify(formats))).await?;
            }
            vnc_clipboard::Incoming::Unknown(action) => {
                debug!("vnc: ignoring extended clipboard action {action:#x}");
            }
        }
        Ok(ClipboardRead::Continue)
    }

    /// Apple status 2 announces a change. Status 3 requests the browser's
    /// latest clipboard. Other values are heartbeat or session notices.
    pub(super) async fn read_apple_status<R: AsyncRead + Unpin>(
        &self,
        reader: &mut R,
    ) -> anyhow::Result<()> {
        let Shared {
            clipboard, uplink, ..
        } = self.shared;
        reader.read_u8().await?; // padding
        let len = reader.read_u16().await?;
        let mut body = vec![0u8; usize::from(len)];
        reader.read_exact(&mut body).await?;
        if body.len() < 4 {
            warn!("vnc: ignoring an Apple status with a {len}-byte body");
            return Ok(());
        }
        let command = u16::from_be_bytes([body[2], body[3]]);
        match command {
            2 => {
                let session_id = {
                    let mut state = clipboard.lock().unwrap();
                    state.file_offers.set(0, None);
                    state.file_change = crate::protocol::unix_time_ms();
                    state.begin_apple_fetch(true)
                };
                if let Some(session_id) = session_id {
                    send(uplink, &vnc_apple_clipboard::fetch(session_id)).await?;
                }
            }
            3 => {
                let local = {
                    let state = clipboard.lock().unwrap();
                    state
                        .local
                        .as_ref()
                        .map(|text| (state.apple_session_id, text.clone()))
                };
                if let Some((session_id, text)) = local {
                    match vnc_apple_clipboard::send(session_id, &text) {
                        Ok(msg) => send(uplink, &msg).await?,
                        Err(e) => {
                            warn!("vnc: could not answer Apple pasteboard request: {e:#}")
                        }
                    }
                }
            }
            17 => {
                info!("vnc: the Mac's user session changed: a login or a logout at the Mac")
            }
            _ => debug!("vnc: Apple status command {command}"),
        }
        Ok(())
    }

    /// The record layer is a byte stream. A payload split across records
    /// is reassembled by `read_exact` without special cases.
    pub(super) async fn read_pasteboard<R: AsyncRead + Unpin>(
        &mut self,
        reader: &mut R,
    ) -> anyhow::Result<ClipboardRead> {
        let mut raw = [0u8; 15];
        reader.read_exact(&mut raw).await?;
        let header = vnc_apple_clipboard::header(&raw);
        self.shared.clipboard.lock().unwrap().apple_session_id = header.session_id;
        let compressed = u64::from(header.compressed);
        let mut receiver = match vnc_apple_clipboard::Receiver::new(header) {
            Ok(receiver) => receiver,
            Err(e) => {
                warn!("vnc: {e:#}");
                discard(reader, compressed).await?;
                let silent = self.shared.clipboard.lock().unwrap().finish_files(None);
                let requested = self.finish_fetch().await?;
                if silent && !requested {
                    return Ok(ClipboardRead::Continue);
                }
                let snapshot = self.oversized(u64::from(header.uncompressed));
                return Ok(self.emit(snapshot, requested).await);
            }
        };

        // The archive can have megabytes of other flavors around a short
        // text. Stop inflating on a fault but always read through the body.
        let mut received = Ok(());
        let mut left = compressed;
        let mut chunk = vec![0u8; 64 * 1024];
        while left > 0 {
            let n = left.min(chunk.len() as u64) as usize;
            reader.read_exact(&mut chunk[..n]).await?;
            left -= n as u64;
            if received.is_ok() {
                received = receiver.feed(&chunk[..n]);
            }
        }
        let incoming = received.and_then(|()| receiver.finish());
        let silent = {
            let mut state = self.shared.clipboard.lock().unwrap();
            let urls = match &incoming {
                Ok(vnc_apple_clipboard::Incoming::Files(urls)) => {
                    if !state.apple_fetch_again {
                        state.remote = Some(ClipboardSnapshot::changed(
                            String::new(),
                            state.remote.as_ref(),
                        ));
                    }
                    Some(urls.as_slice())
                }
                _ => None,
            };
            state.finish_files(urls)
        };
        let requested = self.finish_fetch().await?;
        if silent && !requested {
            return Ok(ClipboardRead::Continue);
        }
        let snapshot = match incoming {
            Ok(vnc_apple_clipboard::Incoming::Files(_)) => None,
            Ok(vnc_apple_clipboard::Incoming::Text(text)) => {
                debug!("vnc: remote Apple clipboard updated, {} bytes", text.len());
                Some(self.text(text))
            }
            Ok(vnc_apple_clipboard::Incoming::Oversized(bytes)) => Some(self.oversized(bytes)),
            Ok(vnc_apple_clipboard::Incoming::NoText) => {
                debug!("vnc: Apple pasteboard carries no text flavor");
                None
            }
            Err(e) => {
                warn!("vnc: unreadable Apple pasteboard: {e:#}");
                None
            }
        };
        let snapshot = match snapshot {
            Some(snapshot) => snapshot,
            None if requested => self
                .shared
                .clipboard
                .lock()
                .unwrap()
                .remote
                .clone()
                .unwrap_or_else(ClipboardSnapshot::unobserved),
            None => return Ok(ClipboardRead::Continue),
        };
        Ok(self.emit(snapshot, requested).await)
    }
}
