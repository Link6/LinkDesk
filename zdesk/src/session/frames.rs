//! Choose a destination synchronously under the session lock. The pump owns
//! the asynchronous display wait and all sends that can apply backpressure.

use std::sync::Arc;

use log::{info, warn};
use tokio::sync::{mpsc, watch};

use super::{AttachEvent, DISPLAY_ATTACH_GRACE, FIRST_DISPLAY, SessionManager, State};
use crate::protocol::ServerMsg;

type PickerNotice = (mpsc::Sender<AttachEvent>, ServerMsg);

/// Where the pump sends one engine message.
enum Route {
    Send(mpsc::Sender<AttachEvent>),
    /// Hold it for the first display's socket ([`DISPLAY_ATTACH_GRACE`]).
    Wait,
    Drop,
    /// Ended: a picture that cannot be repainted lost this message, and the
    /// attached client is told.
    Lost(Option<PickerNotice>),
}

impl State {
    fn current_engine(&self, generation: u64) -> bool {
        self.engine
            .as_ref()
            .is_some_and(|e| e.generation == generation)
    }

    fn end_for_picker(&mut self) -> Option<PickerNotice> {
        self.take_engine();
        self.clear_selection();
        self.client
            .as_ref()
            .map(|c| (c.event_tx.clone(), self.picker()))
    }

    fn route_frame(&mut self, msg: &ServerMsg, generation: u64, waited: bool) -> Route {
        if !self.current_engine(generation) {
            return Route::Drop;
        }
        if msg.is_display() {
            return match self.displays.get(&FIRST_DISPLAY) {
                Some(slot) => Route::Send(slot.event_tx.clone()),
                None if self.client.is_some() && self.display_wait && !waited => Route::Wait,
                // A picture drawn against what the page holds cannot be
                // repainted. Without the display socket the session ends.
                None if self.client.is_some()
                    && self.engine.as_ref().is_some_and(|e| !e.plan.resumes()) =>
                {
                    Route::Lost(self.end_for_picker())
                }
                None => {
                    self.repaint_owed = true;
                    Route::Drop
                }
            };
        }

        if let ServerMsg::Displays { displays, .. } = msg {
            self.show_tabs(displays.iter().filter_map(|display| display.tab).collect());
        }
        // A remote copy goes to each tab of its own as well, since
        // whichever page has focus is the one the browser lets write
        // its clipboard. A fetch's answer is the panel's, and the
        // panel is on the session's page. Left in the tab's slot
        // rather than awaited here: a tab's queue waits on that tab's
        // paint, and the first display's picture must not wait
        // behind it.
        if matches!(
            msg,
            ServerMsg::Clipboard {
                requested: false,
                ..
            }
        ) {
            for clipboard in self
                .displays
                .values()
                .filter_map(|slot| slot.clipboard.as_ref())
            {
                clipboard.send_replace(Some(msg.clone()));
            }
        }
        // Detached: dropped, the engine owns the framebuffer.
        self.client
            .as_ref()
            .map_or(Route::Drop, |c| Route::Send(c.event_tx.clone()))
    }
}

impl SessionManager {
    /// Forward one engine's frames to whichever browser is attached, dropping
    /// them while detached. Ends when the engine dies, returning the slot to the
    /// picker (keeping the WebSocket) so the browser can pick again.
    ///
    /// The pump's lifetime includes draining the engine's last frames.
    pub(super) async fn pump(
        mgr: Arc<Self>,
        mut frame_rx: mpsc::Receiver<ServerMsg>,
        generation: u64,
        _lifetime: watch::Receiver<()>,
    ) {
        let mut attached = mgr.display_attached.subscribe();
        while let Some(msg) = frame_rx.recv().await {
            let mut waited = false;
            let route = loop {
                let route = {
                    let mut st = mgr.state.lock().unwrap();
                    // Under the lock, so an attach after this is a change the wait sees.
                    attached.borrow_and_update();
                    st.route_frame(&msg, generation, waited)
                };
                if !matches!(route, Route::Wait) {
                    break route;
                }
                waited = true;
                if tokio::time::timeout(DISPLAY_ATTACH_GRACE, attached.changed())
                    .await
                    .is_err()
                {
                    // A retired pump can outlive its page. Its timeout
                    // cannot consume the next engine's display grace.
                    let mut st = mgr.state.lock().unwrap();
                    if !st.current_engine(generation) {
                        continue;
                    }
                    st.display_wait = false;
                    drop(st);
                    warn!(
                        "session: no display socket attached within {}s; the picture is dropped until one does",
                        DISPLAY_ATTACH_GRACE.as_secs()
                    );
                }
            };
            let event_tx = match route {
                Route::Send(event_tx) => event_tx,
                Route::Lost(client) => {
                    Self::picture_lost(client).await;
                    return;
                }
                Route::Wait | Route::Drop => continue,
            };
            let display = msg.is_display();
            if event_tx
                .send(AttachEvent::Msg(msg.stamped(generation)))
                .await
                .is_ok()
                || !display
            {
                continue;
            }
            // The display socket went away mid-frame; it detaches itself. A picture
            // that resumes is repainted for the next one, so the frame is dropped
            // like the detached case. One drawn against what the page holds has
            // lost a piece no repaint brings back, so with the page still
            // attached its session ends.
            let lost = {
                let mut st = mgr.state.lock().unwrap();
                let ends = st.client.is_some()
                    && st.engine.as_ref().is_some_and(|engine| {
                        engine.generation == generation && !engine.plan.resumes()
                    });
                ends.then(|| st.end_for_picker())
            };
            if let Some(client) = lost {
                Self::picture_lost(client).await;
                return;
            }
        }
        info!("session: engine ended");
        // If this is still the current engine (not a disconnect that already
        // replaced/cleared it), return the slot to the picker: clear the engine
        // and selection and tell the browser, but keep it attached — a fatal
        // engine `Error` reached it just before this, and now it lands on the
        // picker rather than a dropped socket.
        let event_tx = {
            let mut st = mgr.state.lock().unwrap();
            if !st.current_engine(generation) {
                return;
            }
            st.end_for_picker()
        };
        if let Some((event_tx, picker)) = event_tx {
            let _ = event_tx.send(AttachEvent::Msg(picker)).await;
        }
    }

    /// A picture that cannot be repainted lost a message on its way to the page,
    /// and its session has ended: the attached client, if any, is told and lands
    /// on the picker.
    async fn picture_lost(client: Option<PickerNotice>) {
        warn!("session: the passed picture could not reach a display socket; the session ends");
        if let Some((client, picker)) = client {
            let message =
                "The picture could not reach this page, and a passed stream cannot be repainted: start the session again."
                    .to_owned();
            let _ = client
                .send(AttachEvent::Msg(ServerMsg::Error { message }))
                .await;
            let _ = client.send(AttachEvent::Msg(picker)).await;
        }
    }
}
