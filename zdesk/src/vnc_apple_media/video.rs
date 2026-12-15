//! Reassemble HEVC and H.264 pictures and prepare them for passthrough.
//! This part of the stream has no socket, timer or display ownership.

use super::{Codec, RtpHeader, STRIPS, strip_rows};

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

/// The parameter sets a Mac's H.264 carries, each as the NAL unit a decoder
/// takes: it sends none as NAL units of their own, and at each keyframe a unit of
/// type 18 instead, four bytes and then an MP4 `avc1` sample description whose
/// `avcC` box holds them (ISO/IEC 14496-15 5.3.3.1). The sequence parameter set
/// is written out saying its pictures come in decoding order
/// ([`h264_in_decoding_order`]); the pictures are the Mac's, untouched.
fn h264_parameter_sets(description: &[u8]) -> Option<Vec<Vec<u8>>> {
    let at = description.windows(4).position(|name| name == b"avcC")?;
    let record = description.get(at + 4..)?;
    let mut sets = Vec::new();
    // The version, profile, compatibility, level and length size, then the
    // sequence parameter sets behind a count in five bits and the picture
    // parameter sets behind one in eight, each set behind its length.
    let mut at = 5;
    for mask in [0x1f, 0xff] {
        let count = record.get(at)? & mask;
        at += 1;
        for _ in 0..count {
            let size = usize::from(u16::from_be_bytes([*record.get(at)?, *record.get(at + 1)?]));
            let set = record.get(at + 2..at + 2 + size)?;
            if set.is_empty() {
                return None;
            }
            sets.push(match h264_nal_type(set[0]) {
                H264_SPS => h264_in_decoding_order(set).unwrap_or_else(|| set.to_vec()),
                _ => set.to_vec(),
            });
            at += 2 + size;
        }
    }
    (!sets.is_empty()).then_some(sets)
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

/// What a sequence parameter set says about the pictures after it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StreamParams {
    /// The cropped picture: the coded size less the conformance window.
    pub size: (u16, u16),
    /// The configuration string, `hev1` for parameter sets in band, per ISO/IEC
    /// 14496-15 Annex E: `hev1.4.10.L150.BE.8` for the Mac's 4:4:4 stream. Of
    /// its H.264, `avc1` and the profile, constraints and level, as RFC 6381
    /// writes them: `avc1.640028` for a 1600×1000 display.
    pub decode: String,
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

/// Bits out of an RBSP, most significant first.
struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn bit(&mut self) -> Option<u32> {
        let byte = self.data.get(self.at / 8)?;
        let bit = (byte >> (7 - self.at % 8)) & 1;
        self.at += 1;
        Some(u32::from(bit))
    }

    fn bits(&mut self, n: u32) -> Option<u64> {
        (0..n).try_fold(0u64, |value, _| Some((value << 1) | u64::from(self.bit()?)))
    }

    fn skip(&mut self, n: usize) -> Option<()> {
        self.at += n;
        (self.at <= self.data.len() * 8).then_some(())
    }

    /// `ue(v)`: unsigned Exp-Golomb.
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        u32::try_from((1u64 << zeros) - 1 + self.bits(zeros)?).ok()
    }

    /// `se(v)`: signed Exp-Golomb, the codes alternating from +1.
    fn se(&mut self) -> Option<i64> {
        let code = i64::from(self.ue()?);
        Some(if code % 2 == 1 {
            (code + 1) / 2
        } else {
            -(code / 2)
        })
    }
}

/// A NAL unit's payload with its emulation-prevention bytes taken out.
fn rbsp(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len());
    let mut zeros = 0;
    for &byte in payload {
        if zeros >= 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        zeros = if byte == 0 { zeros + 1 } else { 0 };
        out.push(byte);
    }
    out
}

/// The picture size and configuration string a sequence parameter set NAL unit
/// (its two-byte header included) describes (H.265 7.3.2.2).
pub fn parse_sps(nal: &[u8]) -> Option<StreamParams> {
    let data = rbsp(nal.get(2..)?);
    let mut r = Bits { data: &data, at: 0 };
    r.skip(4)?; // sps_video_parameter_set_id
    let sub_layers = r.bits(3)? as usize; // sps_max_sub_layers_minus1
    r.skip(1)?; // sps_temporal_id_nesting_flag
    // profile_tier_level(1, sps_max_sub_layers_minus1)
    let space = r.bits(2)?;
    let tier = r.bit()?;
    let profile = r.bits(5)?;
    let compatibility = (0..32).try_fold(0u32, |flags, j| Some(flags | (r.bit()? << j)))?;
    let constraints: Vec<u8> = (0..6)
        .map(|_| r.bits(8).map(|b| b as u8))
        .collect::<Option<_>>()?;
    let level = r.bits(8)?;
    let present: Vec<(u32, u32)> = (0..sub_layers)
        .map(|_| Some((r.bit()?, r.bit()?)))
        .collect::<Option<_>>()?;
    if sub_layers > 0 {
        r.skip(2 * (8 - sub_layers))?;
    }
    for (profile_present, level_present) in present {
        r.skip(88 * profile_present as usize + 8 * level_present as usize)?;
    }
    r.ue()?; // sps_seq_parameter_set_id
    let chroma_format = r.ue()?;
    let separate_planes = chroma_format == 3 && r.bit()? == 1;
    let width = r.ue()?;
    let height = r.ue()?;
    let (mut crop_w, mut crop_h) = (0, 0);
    if r.bit()? == 1 {
        let (left, right, top, bottom) = (r.ue()?, r.ue()?, r.ue()?, r.ue()?);
        // SubWidthC and SubHeightC: 2 where chroma is halved on that axis.
        let (sub_w, sub_h) = match (chroma_format, separate_planes) {
            (1, _) => (2, 2),
            (2, _) => (2, 1),
            _ => (1, 1),
        };
        crop_w = sub_w * left.checked_add(right)?;
        crop_h = sub_h * top.checked_add(bottom)?;
    }
    let size = (
        u16::try_from(width.checked_sub(crop_w)?).ok()?,
        u16::try_from(height.checked_sub(crop_h)?).ok()?,
    );
    let space = ["", "A", "B", "C"][space as usize];
    let tier = if tier == 1 { 'H' } else { 'L' };
    let kept = constraints
        .iter()
        .rposition(|&b| b != 0)
        .map_or(0, |last| last + 1);
    let constraints: String = constraints[..kept]
        .iter()
        .map(|b| format!(".{b:X}"))
        .collect();
    let decode = format!("hev1.{space}{profile}.{compatibility:X}.{tier}{level}{constraints}");
    Some(StreamParams { size, decode })
}

/// What an H.264 sequence parameter set says ahead of its VUI.
struct H264Sequence {
    /// The cropped picture.
    size: (u16, u16),
    max_num_ref_frames: u32,
}

/// Read an H.264 sequence parameter set's RBSP from after its level as far as
/// its VUI, which `r` is left at (H.264 7.3.2.1.1).
fn h264_sequence(profile: u8, r: &mut Bits<'_>) -> Option<H264Sequence> {
    r.ue()?; // seq_parameter_set_id
    let mut chroma_format = 1;
    let mut separate_planes = false;
    if matches!(
        profile,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        chroma_format = r.ue()?;
        separate_planes = chroma_format == 3 && r.bit()? == 1;
        r.ue()?; // bit_depth_luma_minus8
        r.ue()?; // bit_depth_chroma_minus8
        r.skip(1)?; // qpprime_y_zero_transform_bypass_flag
        if r.bit()? == 1 {
            // seq_scaling_matrix_present_flag: each list present is read to its end.
            for list in 0..if chroma_format == 3 { 12 } else { 8 } {
                if r.bit()? == 0 {
                    continue;
                }
                let (mut last, mut next) = (8i64, 8i64);
                for _ in 0..if list < 6 { 16 } else { 64 } {
                    if next != 0 {
                        next = (last + r.se()?).rem_euclid(256);
                    }
                    if next != 0 {
                        last = next;
                    }
                }
            }
        }
    }
    r.ue()?; // log2_max_frame_num_minus4
    match r.ue()? {
        0 => {
            r.ue()?; // log2_max_pic_order_cnt_lsb_minus4
        }
        1 => {
            r.skip(1)?; // delta_pic_order_always_zero_flag
            r.se()?; // offset_for_non_ref_pic
            r.se()?; // offset_for_top_to_bottom_field
            for _ in 0..r.ue()? {
                r.se()?; // offset_for_ref_frame
            }
        }
        _ => {}
    }
    let max_num_ref_frames = r.ue()?;
    r.skip(1)?; // gaps_in_frame_num_value_allowed_flag
    let width = r.ue()?.checked_add(1)?.checked_mul(16)?;
    let map_units = r.ue()?.checked_add(1)?;
    let frames_only = r.bit()?;
    if frames_only == 0 {
        r.skip(1)?; // mb_adaptive_frame_field_flag
    }
    let height = map_units.checked_mul(16 * (2 - frames_only))?;
    r.skip(1)?; // direct_8x8_inference_flag
    let (mut crop_w, mut crop_h) = (0, 0);
    if r.bit()? == 1 {
        let (left, right, top, bottom) = (r.ue()?, r.ue()?, r.ue()?, r.ue()?);
        // CropUnitX and CropUnitY: the chroma's subsampling on each axis, and
        // on the vertical one a field's two rows.
        let (sub_w, sub_h) = match (chroma_format, separate_planes) {
            (1, _) => (2, 2),
            (2, _) => (2, 1),
            _ => (1, 1),
        };
        crop_w = sub_w * left.checked_add(right)?;
        crop_h = sub_h * (2 - frames_only) * top.checked_add(bottom)?;
    }
    let size = (
        u16::try_from(width.checked_sub(crop_w)?).ok()?,
        u16::try_from(height.checked_sub(crop_h)?).ok()?,
    );
    Some(H264Sequence {
        size,
        max_num_ref_frames,
    })
}

/// The picture size and configuration string an H.264 sequence parameter set
/// NAL unit (its one-byte header included) describes.
pub fn parse_h264_sps(nal: &[u8]) -> Option<StreamParams> {
    let data = rbsp(nal.get(1..)?);
    let (profile, constraints, level) = (*data.first()?, *data.get(1)?, *data.get(2)?);
    let sequence = h264_sequence(
        profile,
        &mut Bits {
            data: &data,
            at: 24,
        },
    )?;
    Some(StreamParams {
        size: sequence.size,
        decode: format!("avc1.{profile:02X}{constraints:02X}{level:02X}"),
    })
}

/// Bits into an RBSP, most significant first.
#[derive(Default)]
struct BitWriter {
    data: Vec<u8>,
    bits: usize,
}

impl BitWriter {
    fn bit(&mut self, bit: u32) {
        if self.bits.is_multiple_of(8) {
            self.data.push(0);
        }
        if bit != 0 {
            *self.data.last_mut().expect("a byte was just pushed") |= 0x80 >> (self.bits % 8);
        }
        self.bits += 1;
    }

    /// `ue(v)`: unsigned Exp-Golomb.
    fn ue(&mut self, value: u32) {
        let code = u64::from(value) + 1;
        let length = 64 - code.leading_zeros();
        for _ in 1..length {
            self.bit(0);
        }
        for at in (0..length).rev() {
            self.bit((code >> at) as u32 & 1);
        }
    }
}

/// `sps`, an H.264 sequence parameter set NAL unit of the Mac's, saying what the
/// Mac leaves unsaid: that its pictures come out in the order they are decoded.
/// `None` for one that says so itself, has no VUI to say it in, or that this side
/// cannot read, which is then passed as it came.
///
/// The Mac's set has a VUI without the bitstream restriction, and a decoder told
/// nothing may hold as many pictures back as its buffer has room for before it
/// shows the first (H.264 E.2.1 infers `max_num_reorder_frames` as the buffer's
/// size): sixteen pictures, which on a screen that goes still never come. The stream has no picture to reorder: each one's order count is its
/// place in the decoding order. So the set is written with the restriction, its
/// other fields at the values their absence stood for, as WebRTC writes one for
/// the same reason.
fn h264_in_decoding_order(sps: &[u8]) -> Option<Vec<u8>> {
    let data = rbsp(sps.get(1..)?);
    let mut r = Bits {
        data: &data,
        at: 24,
    };
    let sequence = h264_sequence(*data.first()?, &mut r)?;
    // vui_parameters (H.264 E.1.1), as far as its last flag.
    if r.bit()? == 0 {
        return None;
    }
    if r.bit()? == 1 && r.bits(8)? == 255 {
        r.skip(32)?; // sar_width, sar_height
    }
    if r.bit()? == 1 {
        r.skip(1)?; // overscan_appropriate_flag
    }
    if r.bit()? == 1 {
        r.skip(4)?; // video_format, video_full_range_flag
        if r.bit()? == 1 {
            r.skip(24)?; // colour_primaries, transfer_characteristics, matrix_coefficients
        }
    }
    if r.bit()? == 1 {
        r.ue()?; // chroma_sample_loc_type_top_field
        r.ue()?; // chroma_sample_loc_type_bottom_field
    }
    if r.bit()? == 1 {
        r.skip(65)?; // num_units_in_tick, time_scale, fixed_frame_rate_flag
    }
    // Either set of HRD parameters is one this side does not read past.
    if r.bit()? == 1 || r.bit()? == 1 {
        return None;
    }
    r.skip(1)?; // pic_struct_present_flag
    let restriction = r.at;
    if r.bit()? == 1 {
        return None;
    }
    let mut w = BitWriter::default();
    let mut copied = Bits { data: &data, at: 0 };
    for _ in 0..restriction {
        w.bit(copied.bit()?);
    }
    w.bit(1); // bitstream_restriction_flag
    w.bit(1); // motion_vectors_over_pic_boundaries_flag
    w.ue(2); // max_bytes_per_pic_denom
    w.ue(1); // max_bits_per_mb_denom
    w.ue(16); // log2_max_mv_length_horizontal
    w.ue(16); // log2_max_mv_length_vertical
    w.ue(0); // max_num_reorder_frames
    w.ue(sequence.max_num_ref_frames); // max_dec_frame_buffering
    w.bit(1); // rbsp_stop_one_bit, and zeros to the byte's end
    // Back under emulation prevention: a 3 ahead of any byte under 4 that two
    // zeros come before.
    let mut out = vec![sps[0]];
    let mut zeros = 0;
    for byte in w.data {
        if zeros >= 2 && byte <= 3 {
            out.push(3);
            zeros = 0;
        }
        zeros = if byte == 0 { zeros + 1 } else { 0 };
        out.push(byte);
    }
    Some(out)
}

#[cfg(test)]
mod tests;
