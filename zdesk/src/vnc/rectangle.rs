//! Decode a single VNC rectangle, or consume its metadata. The framebuffer
//! loop uses the resulting effects to make decisions once per update.

#[cfg(feature = "wlshare")]
use anyhow::Context as _;
use log::debug;
use tokio::io::{AsyncRead, AsyncReadExt as _};
#[cfg(feature = "wlshare")]
use wlshare_proto::{ENCODING_TILES, ENCODING_VIDEO, tiles::TileHeader};

use crate::combined::{Composition, Compositor};
use crate::config::StandardQuality;
use crate::encode::VideoSink;
use crate::shadow::Rect;
use crate::vnc_encodings::{Decoders, Payload};
use crate::{vnc_apple, vnc_apple_media};

use super::{
    Apple, ENCODING_CURSOR, ENCODING_CURSOR_WITH_ALPHA, ENCODING_DESKTOP_SIZE,
    ENCODING_EXTENDED_DESKTOP_SIZE, ENCODING_LAST_RECT, ENCODING_RAW, ENCODING_ZRLE, Shared,
    apply_resize, cover, cursor_msg, discard, encoding_label, read_alpha_cursor, read_cursor,
    read_cursor_image, read_display_layout, read_extended_desktop_size, send, set_encodings,
    stream_stopped, tab_cover, tab_send,
};

/// The most a rectangle of a Mac's Adaptive picture is read as, past which it is
/// refused: the ceiling wlshare's frames have, under the 100,000,000 bytes Apple's
/// viewer allows one.
const MAX_STANDARD_BODY: u32 = 64 << 20;

/// What reading one rectangle did, beyond whatever it painted.
#[derive(Debug, Default, Clone, Copy)]
pub(super) struct RectEffect {
    /// The desktop changed size, so what the browser holds is stale.
    pub(super) resized: bool,
    /// A layout invalidated the framebuffer, so the next poll must be full even
    /// when the layout's backing size did not change.
    pub(super) full_repaint_owed: bool,
    /// Pixel rectangle consumed, whether or not the shadow needed to forward it.
    pub(super) pixels: Option<Rect>,
    /// A `LastRect`: this update ends here, whatever its header's count claimed.
    pub(super) last: bool,
    /// The audio extension's announcement rectangle — the server saying it
    /// can carry the desktop's sound. Acted on after the update rather than in
    /// the rect, so the enable goes out once however the announcement was
    /// framed. See [`crate::vnc_audio`].
    pub(super) audio_announced: bool,
}

impl RectEffect {
    const NOTHING: Self = Self {
        resized: false,
        full_repaint_owed: false,
        pixels: None,
        last: false,
        audio_announced: false,
    };

    #[cfg(feature = "wlshare")]
    const AUDIO_ANNOUNCED: Self = Self {
        audio_announced: true,
        ..Self::NOTHING
    };
    const LAST: Self = Self {
        last: true,
        ..Self::NOTHING
    };

    const FULL_REPAINT: Self = Self {
        resized: false,
        full_repaint_owed: true,
        pixels: None,
        last: false,
        audio_announced: false,
    };

    const fn resized(resized: bool) -> Self {
        Self {
            resized,
            ..Self::NOTHING
        }
    }

    const fn pixels(rect: Rect) -> Self {
        Self {
            pixels: Some(rect),
            ..Self::NOTHING
        }
    }
}

/// Read one FramebufferUpdate rectangle — pixels compared against what the
/// browser holds and forwarded as tiles, or one of the pseudo-encodings that
/// carry a cursor, a size or a display layout instead.
pub(super) async fn read_rect<R: AsyncRead + Unpin>(
    reader: &mut R,
    shared: &Shared,
    apple: &mut Option<Apple>,
    decoders: &mut Decoders,
    sink: &VideoSink,
) -> anyhow::Result<RectEffect> {
    let Shared {
        uplink,
        desktop,
        cursor,
        shadow,
        ..
    } = shared;
    let x = reader.read_u16().await?;
    let y = reader.read_u16().await?;
    let w = reader.read_u16().await?;
    let h = reader.read_u16().await?;
    let encoding = reader.read_i32().await?;
    // How this rectangle's pixels arrive. Decided here so the bounds check and the
    // tile path stay one path for both.
    let payload;
    match encoding {
        ENCODING_RAW => payload = Payload::Raw,
        ENCODING_ZRLE => payload = Payload::Zrle,
        // Cursor: the rect header carries the hotspot (x, y) and the shape
        // size, never a framebuffer position — so it skips the bounds check
        // and tile path below entirely.
        ENCODING_CURSOR => {
            read_cursor(reader, cursor, (x, y, w, h), sink).await?;
            return Ok(RectEffect::NOTHING);
        }
        // The same, with the header's hotspot and size and an alpha channel.
        ENCODING_CURSOR_WITH_ALPHA => {
            read_alpha_cursor(reader, cursor, (x, y, w, h), sink).await?;
            return Ok(RectEffect::NOTHING);
        }
        // No payload at all: the rectangle's presence is the whole message.
        ENCODING_LAST_RECT => return Ok(RectEffect::LAST),
        // DesktopSize: the rect itself is the announcement; no payload.
        //
        // Non-Apple RFB only. A Mac sends it only to a viewer that did not list
        // `DisplayInfo`, which [`vnc_apple::ENCODINGS`] does, and it carries no
        // density: applied with Apple metadata it would overwrite a scale learned
        // from a display layout with `UNSCALED`. The layout carries the same size and
        // the density with it, and one arrives with every geometry change.
        ENCODING_DESKTOP_SIZE => {
            if apple.is_some() {
                debug!("vnc: ignoring a DesktopSize rect; the display layout is authoritative");
                return Ok(RectEffect::NOTHING);
            }
            let scale = desktop.lock().unwrap().generic_scale();
            return apply_resize(desktop, shadow, (w, h), scale, sink)
                .await
                .map(RectEffect::resized);
        }
        ENCODING_EXTENDED_DESKTOP_SIZE if apple.is_none() => {
            return read_extended_desktop_size(reader, uplink, desktop, shadow, (x, y, w, h), sink)
                .await
                .map(RectEffect::resized);
        }
        vnc_apple::ENCODING_CURSOR_IMAGE if apple.is_some() => {
            read_cursor_image(reader, apple, cursor, (x, y), (w, h), sink).await?;
            // A display shown in a tab of its own is told the same shape.
            if shared.tab.lock().unwrap().is_some()
                && let Some(msg) = cursor_msg(cursor)
            {
                tab_send(&shared.tab, shared.media.as_ref(), vec![msg]).await;
            }
            return Ok(RectEffect::NOTHING);
        }
        vnc_apple::ENCODING_DISPLAY_LAYOUT if apple.is_some() => {
            let virtual_display = apple.as_ref().is_some_and(|a| a.virtual_display);
            read_display_layout(reader, shared, virtual_display, sink).await?;
            // Finish consuming this FramebufferUpdate before asking for the full
            // repaint. If the layout handler asks here, the poll loop queues its
            // normal incremental request directly behind it. macOS keeps only the
            // later request, so a freshly cleared framebuffer receives damage
            // rectangles instead of its full contents.
            return Ok(RectEffect::FULL_REPAINT);
        }
        // Where the pointer is, which the rect header carries and nothing else does.
        // Advertised, and ignored because a client draws the pointer where it last
        // put it.
        vnc_apple::ENCODING_CURSOR_POS if apple.is_some() => return Ok(RectEffect::NOTHING),
        // The Mac's keyboard, which this gateway does not act on. Both frame
        // themselves the same way — a `u16` saying how much follows — and reading
        // that length is the whole point: the RFB stream above the record layer has
        // no framing of its own, so walking past by the wrong number of bytes desyncs
        // everything after it.
        vnc_apple::ENCODING_VENDOR_KEYSYMS | vnc_apple::ENCODING_KEYBOARD_SOURCE
            if apple.is_some() =>
        {
            let len = reader.read_u16().await?;
            discard(reader, u64::from(len)).await?;
            return Ok(RectEffect::NOTHING);
        }
        // `DisplayInfo`, the older display list: `u16` width and height, a `u32` of
        // flags, a `u16` count, then 0x1c bytes per screen. It carries no density,
        // and a Mac sends it only to a viewer that did not list the layout, so it is
        // advertised — the layout needs it listed — and stepped over.
        vnc_apple::ENCODING_DISPLAY_INFO if apple.is_some() => {
            let mut head = [0u8; 10];
            reader.read_exact(&mut head).await?;
            let count = u64::from(u16::from_be_bytes([head[8], head[9]]));
            discard(reader, count * 0x1c).await?;
            return Ok(RectEffect::NOTHING);
        }
        // wlshare's audio announcement: an empty rectangle of the
        // pseudo-encoding this session listed, and the only way an RFB 3.8 server
        // ever says it can carry sound ([`vnc_audio`]). It has no body —
        // the announcement is the rectangle — so there is nothing to read past.
        // Only a session that asked can see one: the encoding was advertised
        // nowhere else, and an unadvertised encoding still falls through to the
        // refusal below.
        #[cfg(feature = "wlshare")]
        wlshare_proto::ENCODING_AUDIO if shared.audio.is_some() => {
            return Ok(RectEffect::AUDIO_ANNOUNCED);
        }
        // A rekey after the preface. The Mac rotates only when the viewer asks
        // with `SetEncryption` command 1, which this client never sends after the
        // handshake, and it switches both of its ciphers the instant it sends the
        // rekey. Records this side has already framed under the old key — the
        // writer encrypts as it queues — would then fail the Mac's check, so an
        // unrequested rotation cannot be followed safely. Named and closed.
        vnc_apple::ENCODING_REKEY if apple.is_some() => {
            anyhow::bail!("the server re-keyed mid-session, which this client never requests")
        }
        // The Mac's media-stream messages ([`vnc_apple_media`]): a `u16` saying how
        // much follows, then the message — its ports, which the next offer waits
        // for, or its answer. A refusal ends the session, as it ends Apple's
        // viewer's. Ports named again are a stream the Mac took down on its own:
        // the browser is told the screen is not available until the next offer
        // delivers, here, since the change behind it may keep the size and bring
        // no layout that says so, and the region is armed again as polling now
        // asks for it.
        vnc_apple_media::ENCODING_MEDIA_STREAM if shared.media.is_some() => {
            return read_media_reply(reader, shared, sink).await;
        }
        // A rectangle of the Mac's Adaptive picture, its 8×8 tiles: a `u32` saying
        // how much follows, then its body, passed to the browser as it came, for
        // the page to decode on what the rectangles before it drew. Never dropped:
        // the next is drawn on this one.
        vnc_apple::ENCODING_ADAPTIVE
            if desktop.lock().unwrap().standard == Some(StandardQuality::Adaptive) =>
        {
            return read_adaptive(reader, shared, (x, y, w, h), sink).await;
        }
        // The Mac's Full quality, plain RFB zlib, which a Standard session not
        // passing Adaptive is asked for and inflates here, on one screen at a time
        // or on Combined Display, to be coded as the tiles like any VNC server's
        // picture.
        vnc_apple::ENCODING_ZLIB
            if desktop.lock().unwrap().standard == Some(StandardQuality::Full) =>
        {
            payload = Payload::Zlib
        }
        // A frame of wlshare's video, which is the whole desktop: passed to the browser
        // untouched, or dropped while the desktop is past the ceiling, until the list
        // the read loop sends without the encoding brings the desktop again as ZRLE.
        #[cfg(feature = "wlshare")]
        ENCODING_VIDEO
            if shared
                .passthrough
                .as_ref()
                .is_some_and(|l| l.picture(ENCODING_VIDEO)) =>
        {
            return read_video(reader, shared, (x, y, w, h), sink).await;
        }
        // A rectangle of wlshare's tiles: a WebP of it, a frame of a moving region's
        // stream over it, that stream's end, a copy of what the browser holds
        // elsewhere, a planar bitmap in the still stream or a
        // median predictor's residuals, each passed to the browser untouched.
        // Past the ceiling, those wlshare sent of the resized desktop before the list
        // without them reached it are dropped while the picture is held, as the video's
        // are, and refused in a session that sized the remote; the list it answers
        // brings the whole desktop again as ZRLE.
        #[cfg(feature = "wlshare")]
        ENCODING_TILES
            if shared
                .passthrough
                .as_ref()
                .is_some_and(|l| l.picture(ENCODING_TILES)) =>
        {
            return read_tiles(reader, shared, (x, y, w, h), sink).await;
        }
        other => {
            let label = encoding_label(other);
            anyhow::bail!("server sent encoding {label}, which was not advertised")
        }
    }

    // The Mac sends one codec of the list, which in a session passing its Adaptive
    // picture is Apple's tiles: there is nothing here to decode ZRLE or Raw into.
    if desktop.lock().unwrap().standard == Some(StandardQuality::Adaptive) {
        anyhow::bail!(
            "the Mac sent {}, where a session that passes the Mac's Adaptive picture is sent {} alone",
            encoding_label(encoding),
            encoding_label(vnc_apple::ENCODING_ADAPTIVE)
        );
    }
    let size = desktop.lock().unwrap().framebuffer();
    // Bounds-check before allocating: a rect outside the announced desktop is
    // a protocol violation (and would let a bad length drive the allocation).
    check_bounds((x, y, w, h), size)?;
    // Read the payload before deciding a rectangle of no pixels has nothing to do.
    // ZRLE frames itself with a length word, which it sends whatever its geometry
    // says, and the RFB stream
    // has no framing of its own above the record layer, so stepping past by the
    // wrong number of bytes desyncs everything after it.
    //
    // A session with a media stream shows none of the Mac's rectangles
    // ([`super::DesktopState::media_stream`]) for as long as it lasts, though the Mac
    // still answers the one-pixel polls, pushes a whole screen on its own at a
    // login, and sends the display between streams. They are stepped over, not
    // decoded, and reach no encoder.
    if desktop.lock().unwrap().media_stream {
        decoders.step_over(reader, payload, w, h).await?;
        return Ok(Rect::from_size(x, y, w, h).map_or(RectEffect::NOTHING, RectEffect::pixels));
    }
    let rgb = decoders.decode(reader, payload, w, h).await?;
    let Some(rect) = Rect::from_size(x, y, w, h) else {
        return Ok(RectEffect::NOTHING);
    };

    // What of this rect the browser does not already have. A server that
    // re-sends unchanged pixels — and they do, on a cursor crossing a window
    // boundary or a client asking for a full update — stops costing the browser
    // link anything here.
    let changed = shadow.lock().unwrap().changed(rect, &rgb);
    if let Some((changed, pixels)) = changed {
        let composing = {
            let d = desktop.lock().unwrap();
            d.composed.clone().map(|composition| (composition, d.size))
        };
        match (composing, apple.as_mut()) {
            (Some((composition, framebuffer)), Some(apple)) => {
                compose(apple, composition, framebuffer, changed, &pixels, sink).await?;
            }
            _ => sink.damage(changed, &pixels).await?,
        }
    }
    Ok(RectEffect::pixels(rect))
}

/// Hand the tiles what a changed rectangle of the Mac's framebuffer changes of
/// Combined Display as it is composed here ([`DesktopState::composed`]). The first
/// rectangle of a composition builds what composes it, and paints the gaps between
/// unequal screens, which the Mac sends nothing of.
async fn compose(
    apple: &mut Apple,
    composition: Composition,
    framebuffer: (u16, u16),
    rect: Rect,
    rgb: &[u8],
    sink: &VideoSink,
) -> anyhow::Result<()> {
    if !apple
        .compositor
        .as_ref()
        .is_some_and(|compositor| compositor.draws(&composition, framebuffer))
    {
        for gap in composition.gaps() {
            let fill = crate::combined::GAP.repeat(usize::from(gap.w()) * usize::from(gap.h()));
            sink.damage(gap, &fill).await?;
        }
        apple.compositor = Some(Compositor::new(composition, framebuffer)?);
    }
    let compositor = apple.compositor.as_mut().expect("just built");
    for (area, pixels) in compositor.compose(rect, rgb)? {
        sink.damage(area, &pixels).await?;
    }
    Ok(())
}

async fn read_media_reply<R: AsyncRead + Unpin>(
    reader: &mut R,
    shared: &Shared,
    sink: &VideoSink,
) -> anyhow::Result<RectEffect> {
    let Shared {
        uplink, desktop, ..
    } = shared;
    let len = reader.read_u16().await?;
    let mut body = vec![0u8; usize::from(len)];
    reader.read_exact(&mut body).await?;
    let media = shared.media.as_ref().expect("guarded");
    let replied = media.lock().unwrap().on_reply(&body)?;
    // The list again, as Apple's viewer sends it once each new stream is
    // up: with no offer out, so nothing the Mac frames for it meets an
    // answer. Ahead of any resize the answer releases, which waits for
    // this update's end.
    if replied.answered {
        send(
            uplink,
            &set_encodings(&vnc_apple_media::encodings_preferring_media_stream()),
        )
        .await?;
    }
    if replied.answered && desktop.lock().unwrap().hp.media_answered() {
        debug!("vnc: the media stream is up; the resize held for it may go out");
        shared.hp_wake.notify_one();
    }
    // Offered at this update's end, and the next request waits for the
    // answer.
    if replied.named && desktop.lock().unwrap().hp.ports_named() {
        debug!("vnc: the Mac restarted its media stream for the session-ready request");
    }
    if !replied.down {
        return Ok(RectEffect::NOTHING);
    }
    let (armed, interval) = {
        let mut d = desktop.lock().unwrap();
        stream_stopped(&mut d, &shared.tab);
        (d.poll_size(), d.push_interval_us)
    };
    cover(desktop, sink).await?;
    tab_cover(&shared.tab, Some(media)).await;
    send(uplink, &vnc_apple::auto_framebuffer_update(interval, armed)).await?;
    Ok(RectEffect::FULL_REPAINT)
}

async fn read_adaptive<R: AsyncRead + Unpin>(
    reader: &mut R,
    shared: &Shared,
    (x, y, w, h): (u16, u16, u16, u16),
    sink: &VideoSink,
) -> anyhow::Result<RectEffect> {
    let desktop = &shared.desktop;
    let len = reader.read_u32().await?;
    anyhow::ensure!(
        len <= MAX_STANDARD_BODY,
        "the Mac sent a {len}-byte rectangle, past the {MAX_STANDARD_BODY} bytes one is read as"
    );
    let mut body = vec![0u8; len as usize];
    reader.read_exact(&mut body).await?;
    let size = desktop.lock().unwrap().framebuffer();
    check_bounds((x, y, w, h), size)?;
    sink.pass_standard(x, y, w, h, body).await?;
    Ok(Rect::from_size(x, y, w, h).map_or(RectEffect::NOTHING, RectEffect::pixels))
}

#[cfg(feature = "wlshare")]
async fn read_video<R: AsyncRead + Unpin>(
    reader: &mut R,
    shared: &Shared,
    (x, y, w, h): (u16, u16, u16, u16),
    sink: &VideoSink,
) -> anyhow::Result<RectEffect> {
    let desktop = &shared.desktop;
    let mut header = [0u8; wlshare_proto::video::FRAME_HEADER_LEN];
    reader.read_exact(&mut header).await?;
    let (codec, len) = wlshare_proto::video::parse_frame_header(&header)
        .context("the server's video rectangle")?;
    let mut frame = vec![0u8; len];
    reader.read_exact(&mut frame).await?;
    let size = desktop.lock().unwrap().size;
    anyhow::ensure!(
        (x, y, w, h) == (0, 0, size.0, size.1),
        "server sent a video frame of {w}x{h}+{x}+{y}, not the whole {}x{} desktop",
        size.0,
        size.1
    );
    if sink.oversized() {
        debug!("vnc: dropping a {w}x{h} video frame past the video ceiling");
        return Ok(RectEffect::NOTHING);
    }
    // The frame names its codec, which must be one the picture asked for
    // takes: at 4:4:4, three planes of H.264, or HEVC where the list
    // said the browser decodes it.
    use wlshare_proto::video::Codec;
    let picture = shared
        .passthrough
        .as_ref()
        .map_or(wlshare_proto::video::Picture::Yuv420, |l| l.video());
    anyhow::ensure!(
        picture.takes(codec),
        "server sent a video frame in {codec:?}, which the {picture:?} asked for does not take"
    );
    match codec {
        Codec::H264 => sink.pass(w, h, frame).await?,
        Codec::H264Planes => sink.pass_planes(w, h, frame).await?,
        Codec::Hevc => sink.pass_hevc(w, h, frame).await?,
    }
    Ok(Rect::from_size(x, y, w, h).map_or(RectEffect::NOTHING, RectEffect::pixels))
}

#[cfg(feature = "wlshare")]
async fn read_tiles<R: AsyncRead + Unpin>(
    reader: &mut R,
    shared: &Shared,
    (x, y, w, h): (u16, u16, u16, u16),
    sink: &VideoSink,
) -> anyhow::Result<RectEffect> {
    let desktop = &shared.desktop;
    let size = desktop.lock().unwrap().size;
    anyhow::ensure!(
        w > 0
            && h > 0
            && u32::from(x) + u32::from(w) <= u32::from(size.0)
            && u32::from(y) + u32::from(h) <= u32::from(size.1),
        "server sent a tiles rectangle of {w}x{h}+{x}+{y}, not inside the {}x{} desktop",
        size.0,
        size.1
    );
    // The kind says how long the rest of the header is, and an unknown
    // one is fatal: nothing else says where the rectangle ends.
    let mut header = [reader.read_u8().await?; 6];
    let used = TileHeader::len_of(header[0]).context("the server's tiles rectangle")?;
    reader.read_exact(&mut header[1..used]).await?;
    let (header, _) = TileHeader::parse(&header[..used])
        .context("the server's tiles rectangle")?
        .expect("read whole");
    let len = match header {
        TileHeader::Webp { len }
        | TileHeader::Start { len, .. }
        | TileHeader::Frame { len, .. }
        | TileHeader::Still { len }
        | TileHeader::Median { len } => len,
        TileHeader::End { .. }
        | TileHeader::Copy { .. }
        | TileHeader::Cached { .. }
        | TileHeader::Store { .. }
        | TileHeader::Mark { .. } => 0,
    };
    let mut body = vec![0u8; len];
    reader.read_exact(&mut body).await?;
    if sink.oversized() {
        debug!("vnc: dropping a {w}x{h} tiles rectangle past the video ceiling");
        return Ok(RectEffect::NOTHING);
    }
    crate::video::check_picture(size)?;
    match header {
        TileHeader::End { stream } => {
            sink.pass_region_end(stream).await?;
            return Ok(RectEffect::NOTHING);
        }
        // Where a region moves and why wlshare made it one, sent only by a
        // daemon set to (`motion_debug`): none of the picture, which the
        // page outlines it over.
        TileHeader::Mark { stream, why } => {
            let why = match why {
                wlshare_proto::tiles::MarkWhy::Moving => crate::protocol::RegionWhy::Moving,
                wlshare_proto::tiles::MarkWhy::Burst => crate::protocol::RegionWhy::Burst,
            };
            sink.pass_region_mark(stream, (x, y, w, h), why).await?;
            return Ok(RectEffect::NOTHING);
        }
        TileHeader::Webp { .. } => {
            sink.pass_tile(x, y, w, h, crate::tiles::Format::Webp, body)
                .await?
        }
        // The rectangle's pixels as a planar bitmap in the still stream,
        // which the page reads in order.
        TileHeader::Still { .. } => {
            sink.pass_tile(x, y, w, h, crate::tiles::Format::Still, body)
                .await?
        }
        // The rectangle's pixels as a median predictor's residuals, whatever
        // its size inside the desktop: the page decodes it there alone.
        TileHeader::Median { .. } => {
            sink.pass_tile(x, y, w, h, crate::tiles::Format::Median, body)
                .await?
        }
        TileHeader::Start { stream, .. } => {
            sink.pass_region(stream, x, y, w, h, true, body).await?
        }
        TileHeader::Frame { stream, .. } => {
            sink.pass_region(stream, x, y, w, h, false, body).await?
        }
        TileHeader::Copy { x: sx, y: sy } => {
            anyhow::ensure!(
                u32::from(sx) + u32::from(w) <= u32::from(size.0)
                    && u32::from(sy) + u32::from(h) <= u32::from(size.1),
                "server sent a tiles copy of {w}x{h} from {sx},{sy}, not inside the {}x{} desktop",
                size.0,
                size.1
            );
            sink.pass_copy(sx, sy, x, y, w, h).await?
        }
        // A tile kept in the page's cache is one tile on the grid; one drawn
        // from it is one tile, anywhere. The slot the parser held to the cache.
        TileHeader::Cached { slot } | TileHeader::Store { slot } => {
            let store = matches!(header, TileHeader::Store { .. });
            let tile = wlshare_proto::tiles::TILE;
            anyhow::ensure!(
                (w, h) == (tile, tile) && (!store || (x % tile == 0 && y % tile == 0)),
                "server sent a tiles {} of {w}x{h}+{x}+{y}, not one {tile}x{tile} tile{}",
                if store { "store" } else { "cached draw" },
                if store { " on the grid" } else { "" }
            );
            sink.pass_cache(store, slot, x, y).await?
        }
    }
    Ok(Rect::from_size(x, y, w, h).map_or(RectEffect::NOTHING, RectEffect::pixels))
}

fn check_bounds((x, y, w, h): (u16, u16, u16, u16), size: (u16, u16)) -> anyhow::Result<()> {
    anyhow::ensure!(
        u32::from(x) + u32::from(w) <= u32::from(size.0)
            && u32::from(y) + u32::from(h) <= u32::from(size.1),
        "rect {w}x{h}+{x}+{y} exceeds the {}x{} desktop",
        size.0,
        size.1
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check_bounds;

    #[test]
    fn bounds_allow_empty_edges_and_never_wrap_at_the_wire_limit() {
        let size = (u16::MAX, u16::MAX);
        assert!(check_bounds((size.0, size.1, 0, 0), size).is_ok());
        assert!(check_bounds((size.0 - 1, size.1 - 1, 1, 1), size).is_ok());
        assert!(check_bounds((size.0, 0, 1, 1), size).is_err());
        assert!(check_bounds((0, size.1, 1, 1), size).is_err());
    }
}
