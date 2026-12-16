//! Create and retire a protocol thread and its matching frame pump together.
//! Each engine thread, including RDP's worker and wlshare's second connection,
//! and the pump hold a receiver until they exit. Wait on senders copied out of
//! the slot so the pumps can still lock the slot as they exit.

use std::sync::Arc;

use log::{info, warn};
use tokio::sync::{mpsc, watch};

use super::{
    ENGINE_EXIT_GRACE, EngineSlot, FRAME_BUFFER, HeldInput, Selected, SessionManager, State,
    Uplinks,
};
use crate::audio::AudioBridge;
use crate::camera::CameraBridge;
use crate::config::{Choices, Decoders, Protocol, RenderPlan, TargetConfig};
use crate::feedback::LinkFeedback;
use crate::mic::MicBridge;
use crate::protocol::{ClientMsg, HostDisplay, ServerMsg};
use crate::{rdp, vnc};

/// Slot-wide state handed to an engine thread. The lifetime guard stays on
/// the thread even if a lost display makes its frame pump return early.
pub(super) struct EngineContext {
    feedback: Arc<LinkFeedback>,
    pub(super) lifetime: watch::Receiver<()>,
}

/// Spawns a protocol engine. Injectable so the manager's unit tests can run
/// against a scripted fake instead of a real RDP/VNC connect.
///
/// The [`AudioBridge`] is `Some` only for a session that carries sound, and each of
/// the [`Uplinks`] only for a target that opted in (see [`spawn_engine`]).
///
pub(super) type EngineSpawner = Box<
    dyn Fn(
            TargetConfig,
            Choices,
            RenderPlan,
            Option<HostDisplay>,
            mpsc::UnboundedReceiver<ClientMsg>,
            mpsc::Sender<ServerMsg>,
            Option<Arc<AudioBridge>>,
            Uplinks,
            EngineContext,
        ) + Send
        + Sync,
>;

impl State {
    /// End the running engine, and with it any audio, reporting whether there was
    /// one. Every path that stops an engine goes through here.
    pub(super) fn take_engine(&mut self) -> bool {
        self.stop_audio();
        // A display in a tab of its own is the engine's, and goes with it.
        self.show_tabs(Vec::new());
        // The camera socket ends with the engine, where the audio socket survives to
        // be re-armed: enabling it is per-session and explicit, so whatever desktop
        // comes next starts with the camera off. First, so the unplug reaches the
        // engine still in the slot.
        self.evict_camera();
        self.evict_mic();
        match self.engine.take() {
            Some(mut engine) => {
                // Queued ahead of the close, so the engine acts on them before it
                // sees its input end.
                engine.release_held();
                // Handshakes do not read input until the desktop opens.
                // Wake them too, even before the thread first polls the receiver.
                engine.ended.send_replace(());
                // Dropping the slot closes the engine's input channel.
                self.ending.retain(|exit| !exit.is_closed());
                self.ending.push(engine.ended);
                true
            }
            None => false,
        }
    }
}

impl SessionManager {
    /// One shared deadline for every outstanding engine, including any that
    /// outlasted a previous connect's grace. Never hold the slot lock here.
    #[cfg(any(feature = "desktop", test))]
    pub(crate) async fn await_engine_exit(&self) -> Result<(), tokio::time::error::Elapsed> {
        let ending = self.state.lock().unwrap().ending.clone();
        tokio::time::timeout(ENGINE_EXIT_GRACE, async {
            for exit in ending {
                exit.closed().await;
            }
        })
        .await
    }

    /// The picker waits only for the engine it is replacing. An older engine
    /// which already exhausted its grace cannot delay every subsequent start.
    pub(super) async fn wait_before_start(&self) {
        let ending = self.state.lock().unwrap().ending.last().cloned();
        if let Some(exit) = ending
            && tokio::time::timeout(ENGINE_EXIT_GRACE, exit.closed())
                .await
                .is_err()
        {
            warn!(
                "session: the previous engine has not ended after {}s",
                ENGINE_EXIT_GRACE.as_secs()
            );
        }
    }

    /// Spawn a fresh engine for `selected` and install it in the slot, returning
    /// the [`ServerMsg::Connected`] status that announces it. The two callers are
    /// [`Self::connect`] (the picker's Start) and [`Self::attach`] (the owner
    /// coming back to a session that has to start over, with the choices it was
    /// started with). Runs under the state lock;
    /// the caller re-arms audio ([`Self::arm_audio`]) once it is released.
    pub(super) fn start_engine(
        self: &Arc<Self>,
        st: &mut State,
        selected: Selected,
        display: Option<HostDisplay>,
        decoders: Decoders,
    ) -> ServerMsg {
        let Selected { target, choices } = &selected;
        // Resolved once, here, and handed to the engine rather than resolved again
        // there: the card and the engine are then the same plan by construction,
        // and cannot disagree about the colour a browser is being sent.
        let plan = target.render_plan(*choices, decoders);
        let render = plan.describe();
        info!("session: connecting to target {:?} ({render})", target.name);
        let (input_tx, input_rx) = mpsc::unbounded_channel();
        let (frame_tx, frame_rx) = mpsc::channel(FRAME_BUFFER);
        st.next_generation += 1;
        let generation = st.next_generation;
        // Audio travels on neither `frame_tx` nor the socket it feeds: that queue is
        // the engine's, and its capacity is what backpressures an engine drawing faster
        // than a browser can paint. Sound belongs to a listener rather than to the
        // engine — it is discarded outright while nobody is subscribed — so it gets a
        // queue of its own, which [`Self::arm_audio`] reads (see [`crate::audio`]), and
        // a socket of its own beyond that.
        let audio = target.sound(*choices).then(|| Arc::new(AudioBridge::new()));
        // The camera bridge is per-engine, like the engine's own audio half, and
        // exists for a session started with the camera offered — and there is no
        // arm/re-arm machinery beside it: the camera socket that would use it does
        // not exist yet, because every engine end closed the previous one and the
        // browser opens one afresh for this session. The microphone's is the same.
        let uplinks = Uplinks {
            camera: choices.camera.then(|| Arc::new(CameraBridge::new())),
            microphone: choices.microphone.then(|| Arc::new(MicBridge::new())),
        };
        let (ended, lifetime) = watch::channel(());
        // A fresh engine's picture has lost nothing yet.
        st.repaint_owed = false;
        st.engine = Some(EngineSlot {
            input_tx,
            generation,
            plan,
            audio: audio.clone(),
            camera: uplinks.camera.clone(),
            microphone: uplinks.microphone.clone(),
            ended,
            held: HeldInput::default(),
            tab_held: std::collections::BTreeMap::new(),
        });
        (self.spawn_engine)(
            target.clone(),
            *choices,
            plan,
            display,
            input_rx,
            frame_tx,
            audio,
            uplinks,
            EngineContext {
                feedback: Arc::clone(&self.feedback),
                lifetime: lifetime.clone(),
            },
        );
        tokio::spawn(Self::pump(Arc::clone(self), frame_rx, generation, lifetime));

        let status = selected.connected(&plan);
        let index = self.targets.iter().position(|t| t.name == target.name);
        st.select(selected, index);
        status
    }
}

/// Spawn the protocol engine for `target` on its own thread.
///
/// The engine runs on a dedicated thread with a current-thread runtime. What that
/// isolates is a session's whole lifetime — decoding a desktop is real CPU work —
/// from the runtime serving HTTP. The RDP engine keeps an OS thread of its own
/// besides (see [`crate::rdp_client`]); the VNC engine needs neither property, but
/// sharing the one spawn path keeps the seam uniform. The engine
/// ends when the remote host disconnects (the session outlives any one browser —
/// see [`SessionManager`]).
///
/// Scalability: this costs one OS thread + one current-thread runtime per
/// engine — fine here, since multi session is permanently out of scope
/// (single user, one active session at a time; see CLAUDE.md).
/// `audio` is `Some` only for a session that carries sound, which the target's
/// type has already confined to the paths that can: RDP's MS-RDPEA and a `wlshare`
/// target's audio extension where sound was chosen, and High Performance's media
/// stream on `ard-high-performance` always. Each of the `uplinks` is `Some` only
/// for a target with its key.
// Nine positional handoffs — the engine's whole input surface — rather than a
// parameter struct that would exist only to be destructured at the one call site.
#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_engine(
    target: TargetConfig,
    choices: Choices,
    plan: RenderPlan,
    display: Option<HostDisplay>,
    input_rx: mpsc::UnboundedReceiver<ClientMsg>,
    frame_tx: mpsc::Sender<ServerMsg>,
    audio: Option<Arc<AudioBridge>>,
    uplinks: Uplinks,
    context: EngineContext,
) {
    std::thread::spawn(move || {
        let EngineContext {
            feedback,
            mut lifetime,
        } = context;
        let rt = match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(rt) => rt,
            Err(e) => {
                warn!("session: failed to build engine runtime: {e}");
                return;
            }
        };
        match target.protocol {
            Protocol::Rdp => rt.block_on(rdp::run_tracked(
                target,
                choices,
                plan,
                display,
                input_rx,
                frame_tx,
                audio,
                uplinks,
                feedback,
                Some(&mut lifetime),
            )),
            Protocol::Vnc => rt.block_on(vnc::run_tracked(
                target,
                choices,
                plan,
                display,
                input_rx,
                frame_tx,
                audio,
                uplinks.camera,
                uplinks.microphone,
                feedback,
                Some(&mut lifetime),
            )),
        }
    });
}
