//! One FramebufferUpdate from the first rectangle through the next poll.
//! Decoder history, negotiated picture mode and pending repaint coverage live
//! for the connection. Per-update effects expire at the frame boundary.

use std::time::Duration;

use log::{debug, info};
use tokio::io::{AsyncRead, AsyncReadExt as _};

use crate::encode::VideoSink;
use crate::shadow::Rect;
use crate::vnc_encodings::Decoders;

#[cfg(feature = "wlshare")]
use super::answer_audio;
use super::rectangle::read_rect;
use super::{
    Apple, HP_HOLD_REQUEST, Shared, enable_continuous_updates, hp_send_due, offer_media, send,
    set_encodings, stream_carries, update_request,
};

pub(super) struct Framebuffer {
    decoders: Decoders,
    cycle: UpdateCycle,
    full_repaint: Option<FullRepaint>,
    audio_state: Audio,
    // The active wlshare picture listing follows the size of the framebuffer.
    picture_listed: bool,
}

struct Update {
    resized: bool,
    full_repaint_owed: bool,
    audio_announced: bool,
    painted: bool,
}

/// The message loop owns the clipboard timeout. Only a deferred request
/// starts it; a regular update leaves any existing wait in place.
pub(super) enum Polling {
    Unchanged,
    AwaitClipboard,
}

impl Framebuffer {
    pub(super) fn new(shared: &Shared) -> Self {
        let picture_listed = shared
            .passthrough
            .as_ref()
            .is_some_and(|lists| lists.lists(shared.desktop.lock().unwrap().size));
        Self {
            decoders: Decoders::default(),
            cycle: UpdateCycle::new(),
            full_repaint: None,
            audio_state: if shared.audio.is_some() {
                Audio::Asked
            } else {
                Audio::Off
            },
            picture_listed,
        }
    }

    #[cfg(feature = "wlshare")]
    pub(super) fn accepts_audio(&self) -> bool {
        self.audio_state != Audio::Off
    }

    pub(super) fn incremental_allowed(&self) -> bool {
        self.full_repaint.is_none()
    }

    pub(super) async fn read_update<R: AsyncRead + Unpin>(
        &mut self,
        reader: &mut R,
        shared: &Shared,
        apple: &mut Option<Apple>,
        sink: &VideoSink,
        poll: bool,
        continuous: bool,
    ) -> anyhow::Result<Polling> {
        let update = self.read_rectangles(reader, shared, apple, sink).await?;
        let size = self.present(shared, sink, &update).await?;
        // A resized continuous stream needs a new region before any further poll.
        if continuous && update.resized {
            send(&shared.uplink, &enable_continuous_updates(true, size)).await?;
        }
        let polling = self
            .request_next(
                shared,
                apple.as_ref(),
                sink,
                &update,
                size,
                poll && !continuous,
            )
            .await?;
        self.cycle.finished();
        Ok(polling)
    }

    async fn read_rectangles<R: AsyncRead + Unpin>(
        &mut self,
        reader: &mut R,
        shared: &Shared,
        apple: &mut Option<Apple>,
        sink: &VideoSink,
    ) -> anyhow::Result<Update> {
        self.cycle.arrived();
        reader.read_u8().await?; // padding
        {
            let mut d = shared.desktop.lock().unwrap();
            d.first_update();
            d.in_update = true;
        }
        // `0xffff` here means "as many as it takes, ended by a LastRect" —
        // an update a server starts sending before it knows how long it
        // will be. macOS uses it for the metadata burst, so on the Apple
        // dialect this is the normal form rather than a curiosity. The count
        // still bounds the loop, so a server that promises a LastRect and
        // never sends one is stopped by the same code either way.
        let rects = reader.read_u16().await?;
        let mut resized = false;
        let mut full_repaint_owed = false;
        let mut audio_announced = false;
        let mut painted = false;
        for _ in 0..rects {
            let effect = read_rect(reader, shared, apple, &mut self.decoders, sink).await?;
            resized |= effect.resized;
            full_repaint_owed |= effect.full_repaint_owed;
            audio_announced |= effect.audio_announced;
            painted |= effect.pixels.is_some();
            self.cycle.rect(effect.pixels);
            if let (Some(repaint), Some(rect)) = (&mut self.full_repaint, effect.pixels) {
                repaint.accept(rect);
            }
            if effect.last {
                break;
            }
        }

        Ok(Update {
            resized,
            full_repaint_owed,
            audio_announced,
            painted,
        })
    }

    async fn present(
        &mut self,
        shared: &Shared,
        sink: &VideoSink,
        update: &Update,
    ) -> anyhow::Result<(u16, u16)> {
        let Shared {
            uplink,
            desktop,
            media,
            passthrough,
            ..
        } = shared;
        let Update {
            resized,
            audio_announced,
            painted,
            ..
        } = *update;
        // The extension's announcement and the answer to it: the format
        // this client wants and the switch that starts the stream. Sent
        // here rather than from the rectangle so it goes out once
        // whatever the update was made of, and after the update rather
        // than before, so a server sending pixels in the same one is not
        // answered mid-message.
        if audio_announced && self.audio_state != Audio::Announced {
            self.audio_state = Audio::Announced;
            #[cfg(feature = "wlshare")]
            answer_audio(
                uplink,
                &shared.audio_announced,
                shared.audio.as_deref(),
                shared.audio_rate,
            )
            .await?;
        } else if self.audio_state == Audio::Asked && painted {
            // The announcement comes in an update of its own before any
            // pixels, so pixels without one would be a wlshare out of
            // that order. The desktop is unaffected; only the sound is
            // not there.
            self.audio_state = Audio::Unanswered;
            info!("vnc: the server carries no audio; the session runs without sound");
        }
        // One FramebufferUpdate is one frame's worth of damage, however many
        // rectangles it was described in — the cleanest frame boundary either
        // protocol offers, and where a video stream is told to encode what it
        // has. After the loop rather than inside it, so a `LastRect` breaking
        // out still reaches it.
        self.cycle.read();
        sink.frame().await?;
        // A tab that went while its display was waited on leaves the
        // canvas's stream carrying the picture.
        if media.is_some() {
            stream_carries(shared).await?;
        }
        self.cycle.framed();
        // wlshare's video is a picture of the whole desktop, which past the
        // ceiling is not video: off the list there, so wlshare does not code
        // a stream nothing sends, and back on the list within it,
        // where wlshare starts its stream again at a keyframe.
        if let Some(lists) = passthrough {
            let size = desktop.lock().unwrap().size;
            let wanted = lists.lists(size);
            if wanted != self.picture_listed {
                self.picture_listed = wanted;
                send(uplink, &set_encodings(lists.listed(size))).await?;
            }
        }
        let size = {
            let mut d = desktop.lock().unwrap();
            d.in_update = false;
            if resized {
                // The full update a resize earns below repaints whatever a
                // scale report cleared — see [`read_output_scale`].
                d.repaint_owed = false;
            }
            d.framebuffer()
        };

        Ok(size)
    }

    async fn request_next(
        &mut self,
        shared: &Shared,
        apple: Option<&Apple>,
        sink: &VideoSink,
        update: &Update,
        size: (u16, u16),
        poll: bool,
    ) -> anyhow::Result<Polling> {
        let Shared {
            uplink,
            desktop,
            display,
            media,
            hp_wake,
            passthrough,
            ..
        } = shared;
        let Update {
            resized,
            full_repaint_owed,
            ..
        } = *update;
        // A High Performance resize goes out here, at the end of an update,
        // because this is where no full-size pixel request is outstanding;
        // polling then holds to one pixel until the answering layout — see
        // [`HP_HOLD_REQUEST`].
        //
        // Nor while a media-stream offer is out: the Mac is starting a capture
        // of the display the change would replace. The answer ends an update
        // too, and the change goes out at that one.
        let hp_holding = if apple.is_some_and(|a| a.virtual_display) {
            if hp_send_due(uplink, desktop, media.as_ref(), &shared.tab).await? {
                hp_wake.notify_one();
            }
            offer_media(uplink, desktop, media.as_ref()).await?;
            desktop.lock().unwrap().holds_region()
        } else {
            false
        };
        // With the server pushing, asking for an *incremental* update is the
        // one thing that has to stop — it is the round trip per frame this
        // removes. Non-incremental requests are unaffected and still go where
        // they went: this gateway needs a full repaint that no amount of
        // waiting for damage will produce, on a reattach or a resize.
        if hp_holding {
            send(uplink, &update_request(true, HP_HOLD_REQUEST)).await?;
            return Ok(Polling::Unchanged);
        } else if full_repaint_owed {
            // Layout metadata and empty updates can arrive before the
            // pixels this request earns. Hold the polling loop until the
            // actual display regions have arrived or the bounded request
            // budget is exhausted, so an incremental request cannot
            // immediately replace this full one on macOS.
            // No more than the request covers.
            let asked = u64::from(size.0) * u64::from(size.1);
            let expected = display.lock().unwrap().repaint_pixels.min(asked);
            self.full_repaint = Some(FullRepaint::new(expected));
            send(uplink, &update_request(false, size)).await?;
            return Ok(Polling::Unchanged);
        } else if let Some(repaint) = &mut self.full_repaint {
            repaint.finish_update();
            if !repaint.complete() {
                send(uplink, &update_request(false, size)).await?;
                return Ok(Polling::Unchanged);
            }
            self.full_repaint = None;
        } else if resized {
            // A passed wlshare stream restarts at the new size with a keyframe
            // of the whole desktop. Asking for a full repaint would duplicate
            // that frame. Every other resized source gets a full request.
            let incremental = passthrough.is_some() && sink.passing();
            send(uplink, &update_request(incremental, size)).await?;
            return Ok(Polling::Unchanged);
        }
        if poll {
            if apple.is_some() && shared.clipboard.lock().unwrap().apple_fetch_pending {
                return Ok(Polling::AwaitClipboard);
            }
            send(uplink, &update_request(true, size)).await?;
        }
        Ok(Polling::Unchanged)
    }
}

/// wlshare's audio extension's state on one connection — see
/// [`crate::vnc_audio`]. Discovered exactly as [`super::Density`] is: a target
/// that asked for sound lists the pseudo-encoding, and what the server does
/// with it decides the rest. Kept by the read loop, which is the only side that
/// speaks the extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Audio {
    /// The target asked for no sound, or this is an Apple dialect: `ard` leaves
    /// the Mac's sound alone, and `ard-high-performance`'s bridge is fed by the
    /// media stream's sound leg.
    Off,
    /// Listed in `SetEncodings`, with nothing announced yet.
    Asked,
    /// The server announced the extension; the format was set and the stream
    /// turned on.
    Announced,
    /// Pixels arrived with no announcement before them, so this server has no
    /// sound to give. Said once — a server that announces late is still taken.
    Unanswered,
}

/// Where the read loop's time goes between one framebuffer update and the next,
/// logged once a second at `debug`: how long passed between the end of one update
/// and the start of the next, how long its rectangles took to read and decode, and
/// how long the video sink held the loop. The first is mostly the server's time to
/// answer, but it also holds whatever the loop did meanwhile: other server
/// messages, a paced video flush, a fence echo. On a polled session the next
/// request leaves only after all three, so the largest of them is what bounds the
/// update rate.
struct UpdateCycle {
    mark: std::time::Instant,
    since: std::time::Instant,
    updates: u32,
    rects: u32,
    pixels: u64,
    waited: Duration,
    waited_most: Duration,
    read: Duration,
    read_most: Duration,
    framed: Duration,
    framed_most: Duration,
}

impl UpdateCycle {
    fn new() -> Self {
        let now = std::time::Instant::now();
        Self {
            mark: now,
            since: now,
            updates: 0,
            rects: 0,
            pixels: 0,
            waited: Duration::ZERO,
            waited_most: Duration::ZERO,
            read: Duration::ZERO,
            read_most: Duration::ZERO,
            framed: Duration::ZERO,
            framed_most: Duration::ZERO,
        }
    }

    fn lap(&mut self) -> Duration {
        let now = std::time::Instant::now();
        let lap = now - self.mark;
        self.mark = now;
        lap
    }

    /// An update's first byte arrived: the time since the last one ended, the
    /// server's wait and the loop's other work together.
    fn arrived(&mut self) {
        let lap = self.lap();
        self.waited += lap;
        self.waited_most = self.waited_most.max(lap);
    }

    fn rect(&mut self, pixels: Option<Rect>) {
        self.rects += 1;
        if let Some(rect) = pixels {
            self.pixels += u64::from(rect.w()) * u64::from(rect.h());
        }
    }

    /// The update's rectangles are all read and decoded.
    fn read(&mut self) {
        let lap = self.lap();
        self.read += lap;
        self.read_most = self.read_most.max(lap);
    }

    /// The video sink has returned.
    fn framed(&mut self) {
        let lap = self.lap();
        self.framed += lap;
        self.framed_most = self.framed_most.max(lap);
    }

    /// The update is answered and the next request, if one is owed, is out.
    fn finished(&mut self) {
        self.updates += 1;
        self.mark = std::time::Instant::now();
        let span = self.mark - self.since;
        if span < Duration::from_secs(1) {
            return;
        }
        debug!(
            "vnc: {:.1} updates/s, {} rects, {:.1} Mpx/s; between updates {} ms (longest {}), \
             reading {} ms (longest {}), video sink {} ms (longest {}), over {} ms",
            f64::from(self.updates) / span.as_secs_f64(),
            self.rects,
            self.pixels as f64 / 1e6 / span.as_secs_f64(),
            self.waited.as_millis(),
            self.waited_most.as_millis(),
            self.read.as_millis(),
            self.read_most.as_millis(),
            self.framed.as_millis(),
            self.framed_most.as_millis(),
            span.as_millis(),
        );
        *self = Self::new();
    }
}

/// Coverage of one non-incremental framebuffer request.
///
/// Apple sends a combined desktop as one rectangle per display, sometimes with
/// metadata or damage updates between them. Rectangle union is tracked exactly so
/// overlapping damage cannot masquerade as the full repaint.
///
/// Eight full requests tolerate the metadata and small-damage bursts measured
/// around a display switch without letting a server that never repaints stall the
/// polling loop forever.
pub(super) const FULL_REPAINT_UPDATE_BUDGET: u8 = 8;

#[derive(Debug)]
struct FullRepaint {
    expected_pixels: u64,
    regions: Vec<Rect>,
    updates_left: u8,
    coverage_complete: bool,
}

impl FullRepaint {
    fn new(expected_pixels: u64) -> Self {
        Self {
            expected_pixels,
            regions: Vec::new(),
            updates_left: FULL_REPAINT_UPDATE_BUDGET,
            coverage_complete: expected_pixels == 0,
        }
    }

    fn accept(&mut self, rect: Rect) {
        if self.complete() || self.regions.iter().any(|region| region.contains(&rect)) {
            return;
        }
        self.regions.push(rect);
        self.coverage_complete = union_pixels(&self.regions) >= self.expected_pixels;
    }

    fn finish_update(&mut self) {
        if !self.complete() {
            self.updates_left = self.updates_left.saturating_sub(1);
        }
    }

    fn complete(&self) -> bool {
        self.coverage_complete || self.updates_left == 0
    }
}

/// Area of the union of inclusive rectangles.
fn union_pixels(regions: &[Rect]) -> u64 {
    let mut xs = regions
        .iter()
        .flat_map(|rect| [u32::from(rect.left), u32::from(rect.right) + 1])
        .collect::<Vec<_>>();
    xs.sort_unstable();
    xs.dedup();

    xs.windows(2)
        .map(|x| {
            let mut ys = regions
                .iter()
                .filter(|rect| u32::from(rect.left) < x[1] && u32::from(rect.right) + 1 > x[0])
                .map(|rect| (u32::from(rect.top), u32::from(rect.bottom) + 1))
                .collect::<Vec<_>>();
            ys.sort_unstable();
            let mut height = 0u64;
            let mut merged: Option<(u32, u32)> = None;
            for (top, bottom) in ys {
                match merged {
                    Some((start, end)) if top <= end => merged = Some((start, end.max(bottom))),
                    Some((start, end)) => {
                        height += u64::from(end - start);
                        merged = Some((top, bottom));
                    }
                    None => merged = Some((top, bottom)),
                }
            }
            if let Some((start, end)) = merged {
                height += u64::from(end - start);
            }
            u64::from(x[1] - x[0]) * height
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repaint_coverage_counts_overlaps_once() {
        let a = Rect::from_size(0, 0, 10, 10).unwrap();
        let b = Rect::from_size(5, 0, 10, 10).unwrap();
        assert_eq!(union_pixels(&[a, b]), 150);
    }

    #[test]
    fn full_repaint_drops_contained_and_post_completion_regions() {
        let mut repaint = FullRepaint::new(200);
        let first = Rect::from_size(0, 0, 10, 10).unwrap();
        repaint.accept(first);
        repaint.accept(Rect::from_size(2, 2, 2, 2).unwrap());
        assert_eq!(repaint.regions, vec![first]);

        repaint.accept(Rect::from_size(10, 0, 10, 10).unwrap());
        assert!(repaint.complete());
        repaint.accept(Rect::from_size(20, 0, 10, 10).unwrap());
        assert_eq!(repaint.regions.len(), 2);
    }

    #[test]
    fn full_repaint_zero_and_exhausted_budget_are_complete() {
        let zero = FullRepaint::new(0);
        assert!(zero.complete());

        let mut incomplete = FullRepaint::new(1);
        for _ in 1..FULL_REPAINT_UPDATE_BUDGET {
            incomplete.finish_update();
            assert!(!incomplete.complete());
        }
        incomplete.finish_update();
        assert!(incomplete.complete());
    }
}
