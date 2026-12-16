//! Route input while its coordinates still refer to the displayed layout.
//! The session loop handles backpressure and drains queued motion before
//! applying a display selection.

use log::{debug, info};
use tokio::sync::mpsc;
#[cfg(feature = "wlshare")]
use wlshare_proto::outputs;

use crate::config::RenderPlan;
use crate::encode::VideoSink;
use crate::protocol::{ClientMsg, DisplayInfo, GesturePhase, ServerMsg, render_density};
use crate::session::DisplayFeed;
use crate::vnc_apple;

use super::{
    BESIDE_DISPLAY, Beside, BesidePlan, ResizeAsk, Shared, hp_select, hp_tab_shown, request_resize,
    tab_repaint, update_request,
};
#[cfg(feature = "wlshare")]
use super::{DisplayState, send_all};

pub(super) struct DisplayOptions {
    pub(super) macos: bool,
    pub(super) apple: bool,
    pub(super) virtual_display: bool,
    pub(super) resize: bool,
    pub(super) beside: Option<(BesidePlan, RenderPlan)>,
}

/// A wlshare tab has its own connection. A High Performance tab shares the
/// session connection and sends positions in its own display's pixels.
pub(super) struct DisplayInput {
    options: DisplayOptions,
    beside: Option<Beside>,
    last_id: u64,
    ended: mpsc::UnboundedSender<u64>,
    pointer: Pointer,
}

impl DisplayInput {
    pub(super) fn new(options: DisplayOptions) -> (Self, mpsc::UnboundedReceiver<u64>) {
        let (ended, events) = mpsc::unbounded_channel();
        (
            Self {
                options,
                beside: None,
                last_id: 0,
                ended,
                pointer: Pointer::default(),
            },
            events,
        )
    }

    /// If wlshare closed the second connection, unlist and relist the tab so
    /// its socket can open anew. A former connection may end after its successor starts.
    pub(super) async fn ended(
        &mut self,
        shared: &Shared,
        id: u64,
        sink: &VideoSink,
    ) -> anyhow::Result<()> {
        if self.beside.as_ref().is_some_and(|beside| beside.id == id) {
            self.beside = None;
            let listed = shared.display.lock().unwrap().displays_msg();
            if let Some(ServerMsg::Displays { active, displays }) = listed {
                info!("vnc: display {BESIDE_DISPLAY}'s connection ended; letting its tab go");
                let unlisted = displays
                    .iter()
                    .cloned()
                    .map(|d| DisplayInfo { tab: None, ..d })
                    .collect();
                sink.msg(ServerMsg::Displays {
                    active,
                    displays: unlisted,
                })
                .await?;
                sink.msg(ServerMsg::Displays { active, displays }).await?;
            }
        }
        Ok(())
    }

    /// Return the input for this connection, if the tab did not consume it.
    pub(super) async fn route(
        &mut self,
        shared: &Shared,
        input: ClientMsg,
    ) -> anyhow::Result<Option<ClientMsg>> {
        let (input, leg) = match input {
            ClientMsg::DisplayShown { display, feed } => {
                self.shown(shared, display, feed).await;
                return Ok(None);
            }
            ClientMsg::OnDisplay { display, input } if self.options.beside.is_some() => {
                self.forward_to_beside(display, *input);
                return Ok(None);
            }
            ClientMsg::OnDisplay { display, input } => {
                let Some(routed) = self.route_tab(shared, display, *input).await? else {
                    return Ok(None);
                };
                routed
            }
            input => (input, None),
        };
        Ok(self.pointer.map(shared, input, leg, self.beside.is_some()))
    }

    async fn shown(&mut self, shared: &Shared, display: u32, feed: Option<DisplayFeed>) {
        let Some((start, plan)) = &self.options.beside else {
            hp_tab_shown(shared, display, feed, self.options.macos).await;
            return;
        };
        // The previous connection goes first: wlshare shows the output to one connection.
        self.beside = None;
        let listed = shared.display.lock().unwrap().wlshare_tab();
        if let Some(feed) = feed
            && listed
            && display == BESIDE_DISPLAY
        {
            info!("vnc: showing display {display} in a tab of its own, on a connection of its own");
            self.last_id += 1;
            self.beside = Some(start.start(self.last_id, display, feed, *plan, self.ended.clone()));
        }
    }

    // The second connection takes its own input unchanged. The picker's
    // choice and the clipboard are the session's.
    fn forward_to_beside(&self, display: u32, input: ClientMsg) {
        if let Some(beside) = self
            .beside
            .as_ref()
            .filter(|beside| beside.display == display)
            && !matches!(
                input,
                ClientMsg::SelectDisplay { .. }
                    | ClientMsg::DisplayShown { .. }
                    | ClientMsg::OnDisplay { .. }
                    | ClientMsg::Clipboard { .. }
                    | ClientMsg::ClipboardRequest
            )
        {
            // A connection that has ended takes nothing.
            let _ = beside.input.send(input);
        }
    }

    async fn route_tab(
        &self,
        shared: &Shared,
        display: u32,
        input: ClientMsg,
    ) -> anyhow::Result<Option<(ClientMsg, Option<usize>)>> {
        let desktop = &shared.desktop;
        let leg = {
            let d = desktop.lock().unwrap();
            d.view.tab_leg(display, d.virtuals.len())
        };
        let open = shared
            .tab
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|tab| tab.display == display);
        let Some(leg) = leg.filter(|_| open) else {
            // Even after the tab is gone the session must release everything
            // its socket left pressed, and end any gesture it started.
            return Ok(matches!(
                input,
                ClientMsg::Key { pressed: false, .. }
                    | ClientMsg::MouseButton { pressed: false, .. }
                    | ClientMsg::Magnify {
                        phase: GesturePhase::Ended,
                        ..
                    }
                    | ClientMsg::Rotate {
                        phase: GesturePhase::Ended,
                        ..
                    }
            )
            .then_some((input, None)));
        };

        let virtual_display = self.options.virtual_display;
        let ask = match input {
            ClientMsg::Refresh => {
                tab_repaint(shared, self.options.macos, self.options.apple).await;
                return Ok(None);
            }
            ClientMsg::Viewport { w, h } => {
                if !self.options.resize || w == 0 || h == 0 {
                    return Ok(None);
                }
                desktop.lock().unwrap().second_points = Some(if virtual_display {
                    vnc_apple::raised_to_minimum((w, h))
                } else {
                    (w, h)
                });
                ResizeAsk::Current
            }
            ClientMsg::HostDisplay(screen) => {
                if !self.options.resize && !virtual_display {
                    return Ok(None);
                }
                desktop.lock().unwrap().second_density = Some(render_density(screen.scale));
                ResizeAsk::Density
            }
            // Only the session window makes choices from the menu.
            ClientMsg::SelectDisplay { .. }
            | ClientMsg::DisplayShown { .. }
            | ClientMsg::OnDisplay { .. } => return Ok(None),
            input => return Ok(Some((input, Some(leg)))),
        };
        request_resize(&shared.uplink, desktop, ask, virtual_display).await?;
        Ok(None)
    }

    /// Called only after earlier motion has left the queue.
    pub(super) async fn select(
        &mut self,
        shared: &Shared,
        id: u32,
        sink: &VideoSink,
    ) -> anyhow::Result<()> {
        let known = shared
            .display
            .lock()
            .unwrap()
            .displays
            .iter()
            .any(|d| d.id == id);
        let hp_two = shared.desktop.lock().unwrap().virtuals.len() > 1;
        if !known {
            // The screen may have been unplugged since the list was sent.
            debug!("vnc: ignoring a selection of unknown display {id}");
            return Ok(());
        }
        if hp_two {
            // Both streams already arrive. Switch between them here.
            return hp_select(shared, id, sink).await;
        }
        if self.options.apple {
            return select_apple(shared, id).await;
        }
        // Only wlshare's outputs extension fills the generic display list.
        #[cfg(feature = "wlshare")]
        self.select_output(shared, id, sink).await?;
        Ok(())
    }

    #[cfg(feature = "wlshare")]
    async fn select_output(
        &mut self,
        shared: &Shared,
        id: u32,
        sink: &VideoSink,
    ) -> anyhow::Result<()> {
        // wlshare answers every selection with its list. Ask for a repaint
        // too: a switch to a same-sized output carries no resize rectangle.
        //
        // *All Displays* is this gateway's entry: the first
        // output here and the second in a tab of its own, on a
        // connection of its own. So wlshare is asked only for
        // the first, and not even that when the canvas is on it
        // already, where the list is answered from here. Any
        // other choice ends the second connection before the
        // output it shows is asked for.
        let (ask, answer) = {
            let mut state = shared.display.lock().unwrap();
            state.wlshare_all = id == DisplayState::COMBINED;
            state.wlshare_picked = !state.wlshare_all;
            let ask = if state.wlshare_all {
                state
                    .wlshare_outputs
                    .first()
                    .map(|first| first.id)
                    .filter(|first| *first != state.wlshare_shared)
            } else {
                Some(id)
            };
            let answer = if ask.is_none() && state.wlshare_list() {
                state.displays_msg()
            } else {
                None
            };
            (ask, answer)
        };
        if id != DisplayState::COMBINED {
            self.beside = None;
        }
        if let Some(msg) = answer {
            sink.msg(msg).await?;
        }
        if let Some(id) = ask {
            debug!("vnc: asking the server for output {id}");
            let size = shared.desktop.lock().unwrap().size;
            send_all(
                &shared.uplink,
                &[
                    outputs::select_output(id).to_vec(),
                    update_request(false, size).to_vec(),
                ],
            )
            .await?;
        }
        Ok(())
    }
}

async fn select_apple(shared: &Shared, id: u32) -> anyhow::Result<()> {
    // A screen the Mac listed: its combined view is never one,
    // as a Standard session of one screen at a time lists the
    // screens alone, and one of Combined Display lists none.
    let pick = Some(id);
    debug!("vnc: asking the Mac for display {pick:?}");
    let host_density = shared.desktop.lock().unwrap().host_density;
    // Held from the decision to the send; see `HostDisplay`.
    let mut out = shared.uplink.lock().await;
    let scaling = shared
        .display
        .lock()
        .unwrap()
        .request_apple_scale(pick, host_density);
    // Queue the repaint while the selection is still the
    // message in front of the Mac. Asking only after its
    // answering layout is too late on macOS 26: the layout
    // and resize arrive, but the request then earns only
    // later damage. A client has just cleared its resized
    // framebuffer, so a quiet screen stays black. The Mac
    // accepts the old framebuffer bounds here and applies
    // the request to the screen it is switching to.
    let size = shared.desktop.lock().unwrap().size;
    let mut messages = vec![vnc_apple::set_display_message(pick)];
    if let Some(scale) = scaling {
        debug!("vnc: asking the Mac for {scale}x server scaling");
        messages.push(vnc_apple::set_server_scaling(scale));
    }
    messages.push(update_request(false, size).to_vec());
    for msg in &messages {
        out.send(msg).await?;
    }
    Ok(())
}

/// A pinch or rotation continues wherever the pointer goes if it began
/// on a screen. A new press in a gap is ignored, but a release still goes.
#[derive(Default)]
struct Pointer {
    off_screen: bool,
    magnifying: bool,
    rotating: bool,
}

impl Pointer {
    fn map(
        &mut self,
        shared: &Shared,
        input: ClientMsg,
        on_leg: Option<usize>,
        beside: bool,
    ) -> Option<ClientMsg> {
        let ClientMsg::MouseMove { x, y } = input else {
            return self.admits(&input).then_some(input);
        };
        // The page lets a drag past its edge through while the
        // list names a tab, opened or not: with none open there
        // is no display beside the canvas's to drag onto, and
        // the position stays on it.
        let alone = on_leg.is_none() && !beside && shared.tab.lock().unwrap().is_none();
        let (x, y) = if alone {
            let ((w, h), _) = shared.desktop.lock().unwrap().shown();
            (
                x.clamp(0, i32::from(w.max(1)) - 1),
                y.clamp(0, i32::from(h.max(1)) - 1),
            )
        } else {
            (x, y)
        };
        // Combined Display composed here is a desktop the Mac knows
        // nothing of: a position on it reaches the Mac in its
        // screen's pixels, and between screens not at all, as the
        // page's mosaic and Apple's viewer have it.
        let on_screen = shared
            .desktop
            .lock()
            .unwrap()
            .composed
            .as_ref()
            .map(|c| c.to_framebuffer(x, y));
        self.off_screen = matches!(on_screen, Some(None));
        let (x, y) = match on_screen {
            Some(Some(at)) => at,
            Some(None) => return None,
            None => (x, y),
        };
        let (x, y) = shared.display.lock().unwrap().apple_pointer(x, y);
        let d = shared.desktop.lock().unwrap();
        let (x, y) = d.hp_span_point(on_leg.unwrap_or(d.view.active), x, y);
        Some(ClientMsg::MouseMove { x, y })
    }

    fn admits(&mut self, input: &ClientMsg) -> bool {
        let (admitted, phase) = match input {
            ClientMsg::Magnify { phase, .. } => (&mut self.magnifying, *phase),
            ClientMsg::Rotate { phase, .. } => (&mut self.rotating, *phase),
            ClientMsg::MouseButton { pressed: true, .. }
            | ClientMsg::Wheel { .. }
            | ClientMsg::Coast { .. }
            | ClientMsg::SmartZoom => return !self.off_screen,
            _ => return true,
        };
        if phase == GesturePhase::Began {
            *admitted = !self.off_screen;
        }
        let goes = *admitted;
        if phase == GesturePhase::Ended {
            *admitted = false;
        }
        goes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::MouseButton;

    #[test]
    fn crossing_a_gap_never_splits_a_gesture_or_loses_a_release() {
        let mut pointer = Pointer::default();
        let pinch = |phase| ClientMsg::Magnify { by: 0.0, phase };
        let turn = |phase| ClientMsg::Rotate { by: 0.0, phase };
        let button = |pressed| ClientMsg::MouseButton {
            button: MouseButton::Left,
            pressed,
            clicks: 1,
        };
        assert!(pointer.admits(&pinch(GesturePhase::Began)));
        pointer.off_screen = true;
        assert!(!pointer.admits(&button(true)));
        assert!(pointer.admits(&button(false)));
        assert!(!pointer.admits(&ClientMsg::SmartZoom));
        assert!(!pointer.admits(&turn(GesturePhase::Began)));
        assert!(pointer.admits(&pinch(GesturePhase::Changed)));
        assert!(pointer.admits(&pinch(GesturePhase::Ended)));
        pointer.off_screen = false;
        assert!(!pointer.admits(&turn(GesturePhase::Changed)));
        assert!(!pointer.admits(&turn(GesturePhase::Ended)));
        assert!(!pointer.admits(&pinch(GesturePhase::Ended)));
        assert!(pointer.admits(&button(true)));
    }

    #[test]
    fn wlshare_tab_receives_its_own_input_unchanged_but_no_session_commands() {
        let (mut displays, _ended) = DisplayInput::new(DisplayOptions {
            macos: false,
            apple: false,
            virtual_display: false,
            resize: false,
            beside: None,
        });
        let (input, mut rx) = mpsc::unbounded_channel();
        displays.beside = Some(Beside {
            id: 1,
            display: BESIDE_DISPLAY,
            input,
            _tab: tokio::sync::watch::Sender::new(()),
        });
        displays.forward_to_beside(BESIDE_DISPLAY, ClientMsg::ClipboardRequest);
        displays.forward_to_beside(BESIDE_DISPLAY, ClientMsg::SelectDisplay { id: 1 });
        displays.forward_to_beside(BESIDE_DISPLAY + 1, ClientMsg::Refresh);
        displays.forward_to_beside(BESIDE_DISPLAY, ClientMsg::MouseMove { x: -8, y: 12 });
        assert!(matches!(
            rx.try_recv(),
            Ok(ClientMsg::MouseMove { x: -8, y: 12 })
        ));
        assert!(rx.try_recv().is_err());
    }

    #[cfg(feature = "wlshare")]
    #[tokio::test]
    async fn engine_exit_tracks_the_wlshare_worker_until_its_tab_or_engine_cancels() {
        use crate::config::{Choices, ConfigFile, Decoders};
        use crate::feedback::LinkFeedback;
        use std::sync::Arc;
        use tokio::io::AsyncReadExt as _;

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let mut config = ConfigFile::parse_fixture(
            r#"[[targets]]
            name = "second"
            protocol = "vnc"
            subtype = "wlshare"
            host = "127.0.0.1"
            virtual_displays = 2
            "#,
        )
        .unwrap()
        .targets
        .remove(0);
        config.port = listener.local_addr().unwrap().port();
        let choices = Choices::default();
        let plan = config.render_plan(choices, Decoders::ALL);
        let (ended, mut events) = mpsc::unbounded_channel();
        tokio::time::timeout(crate::session::ENGINE_EXIT_GRACE, async {
            for (id, close_tab) in [(1, true), (2, false)] {
                let (engine, guard) = tokio::sync::watch::channel(());
                let start = BesidePlan {
                    config: config.clone(),
                    choices,
                    display: None,
                    lifetime: Some(guard),
                };
                let (frames, _rx) = mpsc::channel(4);
                let feed = DisplayFeed {
                    frames,
                    feedback: Arc::new(LinkFeedback::new()),
                };
                let tab = start.start(id, BESIDE_DISPLAY, feed, plan, ended.clone());
                let (mut peer, _) = listener.accept().await.unwrap();
                // The worker must hold its own guard after the parent returns.
                drop(start);
                assert!(!engine.is_closed());
                if close_tab {
                    drop(tab);
                } else {
                    engine.send_replace(());
                }
                assert_eq!(events.recv().await, Some(id));
                engine.closed().await;
                match peer.read(&mut [0]).await {
                    Ok(count) => assert_eq!(count, 0),
                    Err(error) => assert!(matches!(
                        error.kind(),
                        std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                    )),
                }
            }
        })
        .await
        .expect("a retired display survived its handshake cancellation");
    }
}
