//! Reassemble HEVC and H.264 pictures and prepare them for passthrough.
//! This part of the stream has no socket, timer or display ownership.

use super::{Codec, RtpHeader, STRIPS, strip_rows};

mod parameters;
use parameters::h264_parameter_sets;
pub use parameters::{StreamParams, parse_h264_sps, parse_sps};

/// Every strip's bit.
const ALL_STRIPS: u8 = (1 << STRIPS) - 1;

// ---------------------------------------------------------------------------
// HEVC over RTP (RFC 7798), and H.264 (RFC 6184)
// ---------------------------------------------------------------------------

/// The NAL unit type of a two-byte HEVC NAL header's first byte.
fn nal_type(first: u8) -> u8 {
    (first >> 1) & 0x3f
}

/// RFC 7798's aggregation packet and fragmentation unit.
const NAL_AP: u8 = 48;
const NAL_FU: u8 = 49;

/// RFC 6184's aggregation packet and fragmentation unit without decoding order
/// numbers, and the unit a Mac sends its H.264's parameter sets in
/// ([`h264_parameter_sets`]).
const H264_STAP_A: u8 = 24;
const H264_FU_A: u8 = 28;
const H264_DESCRIPTION: u8 = 18;

/// H.264's NAL unit types for an IDR picture's slice and the two parameter sets.
const H264_IDR: u8 = 5;
const H264_SPS: u8 = 7;
const H264_PPS: u8 = 8;

/// The NAL unit type of an H.264 NAL header.
fn h264_nal_type(first: u8) -> u8 {
    first & 0x1f
}

impl Codec {
    /// Whether a NAL unit is a slice of a picture a decoder can start at: HEVC's
    /// IRAP pictures (16–23), H.264's IDR.
    fn starts(self, nal: &[u8]) -> bool {
        match self {
            Self::Hevc => (16..=23).contains(&nal_type(nal[0])),
            Self::H264 => h264_nal_type(nal[0]) == H264_IDR,
        }
    }

    /// Whether a NAL unit is a parameter set, which come ahead of such a picture.
    fn parameters(self, nal: &[u8]) -> bool {
        match self {
            Self::Hevc => (32..=34).contains(&nal_type(nal[0])),
            Self::H264 => matches!(h264_nal_type(nal[0]), H264_SPS | H264_PPS),
        }
    }

    /// Whether an access unit is a picture a decoder can start at.
    fn is_keyframe(self, unit: &AccessUnit) -> bool {
        unit.iter().any(|nal| self.starts(nal))
    }

    /// What a sequence parameter set among `unit`'s NAL units says, if it holds
    /// one this side can read.
    fn params(self, unit: &AccessUnit) -> Option<StreamParams> {
        let params = match self {
            Self::Hevc => parse_sps(unit.iter().rfind(|nal| nal_type(nal[0]) == NAL_SPS)?),
            Self::H264 => {
                parse_h264_sps(unit.iter().rfind(|nal| h264_nal_type(nal[0]) == H264_SPS)?)
            }
        };
        if params.is_none() {
            log::warn!(
                "vnc: the Mac's {} carried a sequence parameter set this side cannot read",
                self.name()
            );
        }
        params
    }

    /// The codec as a sentence names it.
    pub fn name(self) -> &'static str {
        match self {
            Self::Hevc => "HEVC",
            Self::H264 => "H.264",
        }
    }
}

/// One picture's NAL units, in order, without start codes.
pub type AccessUnit = Vec<Vec<u8>>;

/// What one packet did to the stream.
#[derive(Debug, PartialEq, Eq)]
pub enum Depacketized {
    /// Nothing complete yet.
    Pending,
    /// A whole access unit, decodable from what came before it.
    Unit(AccessUnit),
    /// Packets were lost: everything up to the next picture the stream can go on
    /// from is dropped, and the sender should be asked for one —
    /// [`Depacketizer::resumes_at_refresh`] says which kind.
    Lost,
}

/// One picture's packets, put back together: the reassembly under both
/// [`Depacketizer`] and [`Strips`], which each decide what a whole picture is
/// worth where it stands in its stream.
///
/// A picture ends at the packet with the marker bit, or where the timestamp moves
/// on. A gap in the sequence numbers damages the picture it fell in.
#[derive(Default)]
struct Reassembler {
    codec: Codec,
    /// Whether the HEVC's payloads carry decoding order numbers, as a stream in
    /// strips does, and not as RFC 7798 lays them out: an aggregation packet has
    /// the one number, with none between its units, and every fragment of a unit
    /// has it, not the first alone.
    donl: bool,
    next_sequence: Option<u16>,
    timestamp: Option<u32>,
    unit: AccessUnit,
    fragment: Option<Vec<u8>>,
    /// The current picture lost a packet.
    damaged: bool,
    /// The current picture carries the Mac's refresh mark.
    refresh: bool,
    /// The current picture's decoding order number, which each of its packets
    /// carries.
    don: Option<u16>,
}

/// What one packet did to the picture in flight.
struct Pushed {
    /// Packets before this one never came.
    lost: bool,
    /// The picture the packet ended, if every packet of it came.
    whole: Option<Whole>,
}

/// A picture every packet of which came.
struct Whole {
    unit: AccessUnit,
    refresh: bool,
    don: Option<u16>,
}

impl Reassembler {
    /// For a stream in `codec` whose pictures come whole.
    fn of(codec: Codec) -> Self {
        Self {
            codec,
            ..Self::default()
        }
    }

    /// For the HEVC whose pictures are strips, each numbered.
    fn numbered() -> Self {
        Self {
            codec: Codec::Hevc,
            donl: true,
            ..Self::default()
        }
    }

    /// Take one packet. `None` for a duplicate, or a late one whose picture has
    /// gone.
    fn push(&mut self, header: &RtpHeader, payload: &[u8]) -> Option<Pushed> {
        let mut lost = false;
        if let Some(expected) = self.next_sequence {
            let ahead = header.sequence.wrapping_sub(expected);
            if ahead >= 0x8000 {
                return None;
            }
            lost = ahead != 0;
        }
        self.next_sequence = Some(header.sequence.wrapping_add(1));
        if self.timestamp.is_some_and(|ts| ts != header.timestamp)
            && (self.damaged || !self.unit.is_empty())
        {
            // The previous picture's last packet (the marked one) never came.
            self.damaged = true;
            self.finish();
        }
        self.damaged |= lost;
        self.timestamp = Some(header.timestamp);
        self.refresh |= header.refresh;
        self.parse(payload);
        let whole = if header.marker { self.finish() } else { None };
        Some(Pushed { lost, whole })
    }

    fn parse(&mut self, payload: &[u8]) {
        match self.codec {
            Codec::Hevc => self.parse_hevc(payload),
            Codec::H264 => self.parse_h264(payload),
        }
    }

    fn parse_h264(&mut self, payload: &[u8]) {
        let Some(&first) = payload.first() else {
            self.damaged = true;
            return;
        };
        match h264_nal_type(first) {
            H264_STAP_A => {
                // Each unit behind its size.
                let mut rest = &payload[1..];
                while rest.len() >= 2 {
                    let size = usize::from(u16::from_be_bytes([rest[0], rest[1]]));
                    if size == 0 || rest.len() < 2 + size {
                        self.damaged = true;
                        return;
                    }
                    self.take_h264(rest[2..2 + size].to_vec());
                    rest = &rest[2 + size..];
                }
            }
            H264_FU_A => {
                let Some(rest) = payload.get(2..) else {
                    self.damaged = true;
                    return;
                };
                let fu = payload[1];
                let (start, end) = (fu & 0x80 != 0, fu & 0x40 != 0);
                if start {
                    let mut nal = vec![(first & 0xe0) | (fu & 0x1f)];
                    nal.extend_from_slice(rest);
                    self.fragment = Some(nal);
                } else if let Some(nal) = self.fragment.as_mut() {
                    nal.extend_from_slice(rest);
                } else {
                    self.damaged = true;
                    return;
                }
                if end && let Some(nal) = self.fragment.take() {
                    self.take_h264(nal);
                }
            }
            _ => self.take_h264(payload.to_vec()),
        }
    }

    /// Add a whole H.264 NAL unit to the picture: itself, or of the Mac's unit
    /// that describes the stream, the parameter sets in it.
    fn take_h264(&mut self, nal: Vec<u8>) {
        // A unit with no header is none: everything after reads its first byte.
        let Some(&first) = nal.first() else {
            self.damaged = true;
            return;
        };
        if h264_nal_type(first) != H264_DESCRIPTION {
            self.unit.push(nal);
            return;
        }
        match h264_parameter_sets(&nal) {
            Some(sets) => self.unit.extend(sets),
            None => {
                log::debug!(
                    "vnc: the Mac's H.264 carried a description of {} bytes this side cannot read",
                    nal.len()
                );
                self.damaged = true;
            }
        }
    }

    fn parse_hevc(&mut self, payload: &[u8]) {
        // The number sits after the payload header, and in a fragment after the
        // fragment header that follows it.
        let numbered = if self.donl { 2 } else { 0 };
        if payload.len() < 2 {
            self.damaged = true;
            return;
        }
        let kind = nal_type(payload[0]);
        let body = if kind == NAL_FU { 3 } else { 2 };
        let Some(rest) = payload.get(body + numbered..) else {
            self.damaged = true;
            return;
        };
        if self.donl {
            self.don
                .get_or_insert(u16::from_be_bytes([payload[body], payload[body + 1]]));
        }
        match kind {
            NAL_AP => {
                let mut rest = rest;
                while rest.len() >= 2 {
                    let size = usize::from(u16::from_be_bytes([rest[0], rest[1]]));
                    if size < 2 || rest.len() < 2 + size {
                        self.damaged = true;
                        return;
                    }
                    self.unit.push(rest[2..2 + size].to_vec());
                    rest = &rest[2 + size..];
                }
            }
            NAL_FU => {
                let fu = payload[2];
                let (start, end, kind) = (fu & 0x80 != 0, fu & 0x40 != 0, fu & 0x3f);
                if start {
                    let mut nal = vec![(payload[0] & 0x81) | (kind << 1), payload[1]];
                    nal.extend_from_slice(rest);
                    self.fragment = Some(nal);
                } else if let Some(nal) = self.fragment.as_mut() {
                    nal.extend_from_slice(rest);
                } else {
                    self.damaged = true;
                    return;
                }
                if end && let Some(nal) = self.fragment.take() {
                    self.unit.push(nal);
                }
            }
            _ => {
                let mut nal = payload[..2].to_vec();
                nal.extend_from_slice(rest);
                self.unit.push(nal);
            }
        }
    }

    /// Pass over a packet, keeping in step with the stream: the sequence number
    /// and the picture in flight are known when its packets are wanted again, so
    /// the first one pushed is neither read as a duplicate nor taken for the
    /// start of a picture it is the middle of. Whether the packet was one to
    /// pass over, and not a duplicate or a late one.
    fn skip(&mut self, header: &RtpHeader) -> bool {
        if self
            .next_sequence
            .is_some_and(|expected| header.sequence.wrapping_sub(expected) >= 0x8000)
        {
            return false;
        }
        *self = Self {
            codec: self.codec,
            donl: self.donl,
            next_sequence: Some(header.sequence.wrapping_add(1)),
            timestamp: Some(header.timestamp),
            damaged: !header.marker,
            ..Self::default()
        };
        true
    }

    /// Close the current picture: it, if it is whole.
    fn finish(&mut self) -> Option<Whole> {
        let unit = std::mem::take(&mut self.unit);
        let damaged = std::mem::take(&mut self.damaged) || self.fragment.take().is_some();
        let refresh = std::mem::take(&mut self.refresh);
        let don = self.don.take();
        (!damaged && !unit.is_empty()).then_some(Whole { unit, refresh, don })
    }
}

/// Access units out of a run of RTP payloads, of a stream that sends each
/// picture whole: RFC 7798 without decoding order numbers, or RFC 6184.
///
/// A gap in the sequence numbers drops the picture it fell in and everything
/// after it until a picture a decoder can start at or, of the HEVC, one the Mac
/// marks as a refresh arrives, because every other picture predicts from one
/// that was lost. The H.264 goes on from an IDR alone: its pictures are not
/// acknowledged, so the Mac has none to predict a refresh from.
#[derive(Default)]
pub struct Depacketizer {
    codec: Codec,
    ssrc: Option<u32>,
    packets: Reassembler,
    /// Whether the stream is decodable from here: a random-access picture has
    /// arrived since the last loss.
    synced: bool,
    /// Out of step by lost packets alone, with every picture before them handed
    /// on: a refresh picture predicts from one of those, so the stream goes on
    /// from it. Not after [`Self::resync`], which gave pictures up.
    resumable: bool,
}

impl Depacketizer {
    /// For a stream in `codec`.
    pub fn new(codec: Codec) -> Self {
        Self {
            codec,
            packets: Reassembler::of(codec),
            ..Self::default()
        }
    }

    /// Start over at a new stream, after an offer, which starts with an IDR of
    /// its own.
    fn begin(&mut self, ssrc: u32) {
        *self = Self {
            ssrc: Some(ssrc),
            ..Self::new(self.codec)
        };
    }

    pub fn push(&mut self, header: &RtpHeader, payload: &[u8]) -> Depacketized {
        if self.ssrc != Some(header.ssrc) {
            self.begin(header.ssrc);
        }
        let Some(pushed) = self.packets.push(header, payload) else {
            return Depacketized::Pending;
        };
        let mut out = Depacketized::Pending;
        if pushed.lost {
            self.resumable |= self.synced && self.codec == Codec::Hevc;
            self.synced = false;
            out = Depacketized::Lost;
        }
        if header.marker {
            if let Some(unit) = pushed.whole.and_then(|whole| self.judge(whole)) {
                return Depacketized::Unit(unit);
            }
            if !self.synced {
                out = Depacketized::Lost;
            }
        }
        out
    }

    /// Drop everything up to the next random-access picture: a unit this side
    /// could not keep was lost to every picture that predicts from it.
    pub fn resync(&mut self) {
        self.synced = false;
        self.resumable = false;
    }

    /// Whether a refresh picture is enough to go on from, where the stream is
    /// out of step: the pictures handed on are all still there to predict from.
    pub fn resumes_at_refresh(&self) -> bool {
        !self.synced && self.resumable
    }

    /// Pass over a packet nobody is shown ([`Reassembler::skip`]). Its pictures
    /// are given up, as by [`Self::resync`].
    pub fn skip(&mut self, header: &RtpHeader) {
        if self.ssrc != Some(header.ssrc) {
            self.begin(header.ssrc);
        }
        if self.packets.skip(header) {
            self.resync();
        }
    }

    /// A whole picture, if the stream is decodable at it.
    fn judge(&mut self, whole: Whole) -> Option<AccessUnit> {
        if !self.synced
            && (whole.refresh && self.resumable
                || whole
                    .unit
                    .iter()
                    .any(|nal| self.codec.starts(nal) || self.codec.parameters(nal)))
        {
            self.synced = true;
            self.resumable = false;
        }
        self.synced.then_some(whole.unit)
    }
}

/// Access units out of a display's picture sent in [`STRIPS`] strips, which is
/// what the Mac makes of `tilesPerFrame`.
///
/// The display is cut into strips of its whole width, each a sixteenth-rounded
/// quarter of its height, top to bottom, the last running past the display's
/// last row. Each strip of a frame is coded as a picture of its own and sent
/// under an SSRC of its own, the display's plus the strip's number, with the
/// frame's timestamp. A frame carries only the strips that changed.
///
/// The strips are one HEVC stream all the same: they share their parameter sets
/// and one decoding order, which each packet's decoding order number gives, a
/// picture's order count being its place in it. A strip predicts from its own
/// earlier pictures, but the first after a keyframe may predict from another
/// strip's, so one decoder takes them all, in that order. A keyframe is an IDR
/// of the first strip followed by intra pictures of the others.
///
/// A lost packet, or a picture missing from the order, drops everything up to
/// the next such keyframe: the stream has no refresh pictures. Each HEVC strip
/// picture handed on is acknowledged by its decoding order number
/// ([`Assembly::acknowledgement`]), without which the Mac sends every repeat of a
/// still screen the capture hands its encoder.
pub struct Strips {
    /// The display's SSRC, the first strip's.
    base: Option<u32>,
    strips: [Reassembler; STRIPS],
    /// The decoding order number the next picture carries, while the stream is
    /// decodable.
    next: Option<u16>,
    /// The strips whose picture of the last keyframe is still to come, a bit
    /// each: every strip but the first, at its IDR.
    owed: u8,
}

impl Default for Strips {
    fn default() -> Self {
        Self::new()
    }
}

impl Strips {
    pub fn new() -> Self {
        Self {
            base: None,
            strips: std::array::from_fn(|_| Reassembler::numbered()),
            next: None,
            owed: 0,
        }
    }

    /// Take `ssrc` as the stream's or a new stream's, and return the stream's:
    /// the first strip's. A new stream, after an offer, starts with the first
    /// strip's IDR, so an SSRC outside the strips' is one's first.
    pub fn stream(&mut self, ssrc: u32) -> u32 {
        match self.base {
            Some(base) if ssrc.wrapping_sub(base) < STRIPS as u32 => base,
            // That includes the SSRC just below one taken for the first strip's,
            // of a stream first heard at a later strip.
            _ => {
                *self = Self {
                    base: Some(ssrc),
                    ..Self::new()
                };
                ssrc
            }
        }
    }

    /// Which strip `ssrc` carries.
    fn strip(&mut self, ssrc: u32) -> usize {
        ssrc.wrapping_sub(self.stream(ssrc)) as usize
    }

    /// Take one packet, returning with it the strip it belongs to.
    pub fn push(&mut self, header: &RtpHeader, payload: &[u8]) -> (usize, Depacketized) {
        let strip = self.strip(header.ssrc);
        let Some(pushed) = self.strips[strip].push(header, payload) else {
            return (strip, Depacketized::Pending);
        };
        if pushed.lost {
            self.next = None;
        }
        let out = match pushed.whole {
            Some(Whole {
                unit,
                don: Some(don),
                ..
            }) if self.next == Some(don) || strip == 0 && Codec::Hevc.is_keyframe(&unit) => {
                self.next = Some(don.wrapping_add(1));
                if strip == 0 && Codec::Hevc.is_keyframe(&unit) {
                    self.owed = ALL_STRIPS & !1;
                } else {
                    self.owed &= !(1 << strip);
                }
                Depacketized::Unit(unit)
            }
            Some(_) => {
                self.next = None;
                Depacketized::Lost
            }
            None if pushed.lost || header.marker && self.next.is_none() => Depacketized::Lost,
            None => Depacketized::Pending,
        };
        (strip, out)
    }

    /// The decoding order number of the picture [`Self::push`] last yielded,
    /// until the next packet.
    fn yielded(&self) -> Option<u16> {
        self.next.map(|next| next.wrapping_sub(1))
    }

    /// Drop everything up to the next keyframe.
    pub fn resync(&mut self) {
        self.next = None;
    }

    /// Whether the stream is decodable and every strip of its last keyframe has
    /// come. Until then a strip has nothing to predict from, and its picture's
    /// last packet lost on a still screen leaves no gap to show for it.
    pub fn whole(&self) -> bool {
        self.next.is_some() && self.owed == 0
    }

    /// Pass over a packet nobody is shown ([`Reassembler::skip`]), giving its
    /// pictures up.
    pub fn skip(&mut self, header: &RtpHeader) {
        let strip = self.strip(header.ssrc);
        if self.strips[strip].skip(header) {
            self.resync();
        }
    }
}

/// How a leg's packets become access units, by what its stream was offered:
/// each picture whole, or in strips, which only the HEVC is offered.
pub(super) enum Assembly {
    Whole(Depacketizer),
    Strips(Box<Strips>),
}

impl Assembly {
    pub(super) fn new(codec: Codec, strips: bool) -> Self {
        if strips {
            Self::Strips(Box::default())
        } else {
            Self::Whole(Depacketizer::new(codec))
        }
    }

    /// The SSRC that names the stream `ssrc` is of, or begins: its own, or of a
    /// stream in strips the first strip's.
    pub(super) fn stream(&mut self, ssrc: u32) -> u32 {
        match self {
            Self::Whole(_) => ssrc,
            Self::Strips(strips) => strips.stream(ssrc),
        }
    }

    /// What the Mac filed the unit just yielded, of RTP `timestamp`, under for
    /// its acknowledgement ([`super::rtcp_reference_ack`]): the timestamp in one tile,
    /// and in strips, whose four pictures of a frame share it, the strip
    /// picture's decoding order number.
    pub(super) fn acknowledgement(&self, timestamp: u32) -> u32 {
        match self {
            Self::Whole(_) => timestamp,
            Self::Strips(strips) => strips.yielded().map_or(timestamp, u32::from),
        }
    }

    /// Take one packet, returning with it the strip it belongs to, of a stream
    /// in strips.
    pub(super) fn push(
        &mut self,
        header: &RtpHeader,
        payload: &[u8],
    ) -> (Option<usize>, Depacketized) {
        match self {
            Self::Whole(whole) => (None, whole.push(header, payload)),
            Self::Strips(strips) => {
                let (strip, taken) = strips.push(header, payload);
                (Some(strip), taken)
            }
        }
    }

    pub(super) fn resync(&mut self) {
        match self {
            Self::Whole(whole) => whole.resync(),
            Self::Strips(strips) => strips.resync(),
        }
    }

    pub(super) fn resumes_at_refresh(&self) -> bool {
        match self {
            Self::Whole(whole) => whole.resumes_at_refresh(),
            Self::Strips(_) => false,
        }
    }

    /// Whether a unit just handed on leaves the stream with everything to go on
    /// from: any unit of a picture sent whole, and of one in strips the last of
    /// its keyframe's ([`Strips::whole`]).
    pub(super) fn whole(&self) -> bool {
        match self {
            Self::Whole(_) => true,
            Self::Strips(strips) => strips.whole(),
        }
    }

    pub(super) fn skip(&mut self, header: &RtpHeader) {
        match self {
            Self::Whole(whole) => whole.skip(header),
            Self::Strips(strips) => strips.skip(header),
        }
    }
}

// ---------------------------------------------------------------------------
// Passing the stream through
// ---------------------------------------------------------------------------

/// NAL unit type of an HEVC sequence parameter set.
const NAL_SPS: u8 = 33;

/// The first HEVC sequence parameter set describes the picture named in a refresh.
pub(super) fn refresh_size(unit: &AccessUnit) -> Option<(u16, u16)> {
    let sps = unit.iter().find(|nal| nal_type(nal[0]) == NAL_SPS)?;
    parse_sps(sps).map(|params| params.size)
}

/// An access unit passed to the browser as the Mac sent it: one picture, as the
/// Annex B stream a `VideoDecoder` configured with [`Self::decode`] takes, or
/// one strip of the display, which the page's own decoder puts together.
#[derive(Debug, PartialEq, Eq)]
pub struct PassedUnit {
    /// The display's size: from the stream's parameter sets, or of a display
    /// in strips, whose parameter sets give a strip's, the size offered.
    pub size: (u16, u16),
    /// Which strip of the display the unit is, of a stream in strips. Whether
    /// it ends its frame is known once the read loop takes it
    /// ([`super::PassedUnits::recv`]).
    pub strip: Option<crate::protocol::Strip>,
    /// The first unit of its frame: a whole picture, or the first strip sent of
    /// one.
    pub begins: bool,
    /// The configuration string, from the same.
    pub decode: String,
    /// An IRAP picture, which a decoder can start at.
    pub keyframe: bool,
    pub data: Vec<u8>,
}

/// The access units of a stream, turned into [`PassedUnit`]s: each unit's
/// parameter sets update what the next ones are described with, and a unit before
/// the first is dropped, since nothing could configure a decoder for it.
#[derive(Default)]
pub struct Passer {
    codec: Codec,
    params: Option<StreamParams>,
    /// The timestamp of the last strip passed, which its frame's others share.
    frame: Option<u32>,
}

impl Passer {
    /// For a stream in `codec`.
    pub fn new(codec: Codec) -> Self {
        Self {
            codec,
            ..Self::default()
        }
    }

    pub fn pass(&mut self, unit: &AccessUnit) -> Option<PassedUnit> {
        if let Some(params) = self.codec.params(unit) {
            self.params = Some(params);
        }
        let params = self.params.as_ref()?;
        let mut data = Vec::with_capacity(unit.iter().map(|nal| nal.len() + 4).sum());
        for nal in unit {
            data.extend_from_slice(&[0, 0, 0, 1]);
            data.extend_from_slice(nal);
        }
        Some(PassedUnit {
            size: params.size,
            strip: None,
            begins: true,
            decode: params.decode.clone(),
            keyframe: self.codec.is_keyframe(unit),
            data,
        })
    }
}

impl Passer {
    /// [`Self::pass`] for a unit that is the whole of a display of `display`,
    /// where one is offered. A session passing the H.264 asks for a display with
    /// even sides ([`crate::vnc_apple::VirtualMode::even_sided`]); a Mac that codes
    /// an odd one a column or a row short anyway, macvm's 1280×800 of 1281×801, is
    /// taken as the display's all the same.
    pub(super) fn pass_whole(
        &mut self,
        unit: &AccessUnit,
        display: Option<(u16, u16)>,
    ) -> Option<PassedUnit> {
        let passed = self.pass(unit)?;
        Some(match display {
            Some(display)
                if self.codec == Codec::H264 && passed.size == (display.0 & !1, display.1 & !1) =>
            {
                PassedUnit {
                    size: display,
                    ..passed
                }
            }
            _ => passed,
        })
    }

    /// [`Self::pass`] for a unit that is strip `strip` of a display of
    /// `display`, in the frame of `timestamp`. A picture that is not a strip of
    /// such a display is one from before the display was offered, and is not
    /// passed.
    pub(super) fn pass_strip(
        &mut self,
        unit: &AccessUnit,
        strip: usize,
        timestamp: u32,
        display: (u16, u16),
    ) -> Option<PassedUnit> {
        let passed = self.pass(unit)?;
        if passed.size != (display.0, strip_rows(display.1) as u16) {
            log::debug!(
                "vnc: a {}\u{d7}{} picture is not a strip of the {}\u{d7}{} display offered",
                passed.size.0,
                passed.size.1,
                display.0,
                display.1
            );
            return None;
        }
        let begins = self.frame.replace(timestamp) != Some(timestamp);
        Some(PassedUnit {
            size: display,
            strip: Some(crate::protocol::Strip {
                index: strip as u8,
                ends: false,
            }),
            begins,
            ..passed
        })
    }
}

#[cfg(test)]
mod tests;
