use super::super::tests::unhex;
use super::*;

fn header(sequence: u16, timestamp: u32, marker: bool) -> RtpHeader {
    RtpHeader {
        payload_type: 100,
        marker,
        sequence,
        timestamp,
        ssrc: 9,
        refresh: false,
        payload: (0, 0),
    }
}

const VPS: &[u8] = &[0x40, 0x01, 0xaa];
const SPS: &[u8] = &[0x42, 0x01, 0xbb];
const IDR: &[u8] = &[0x28, 0x01, 1, 2, 3, 4, 5, 6];
const TRAIL: &[u8] = &[0x02, 0x01, 7, 8];

fn aggregation(nals: &[&[u8]]) -> Vec<u8> {
    let mut ap = vec![NAL_AP << 1, 0x01];
    for nal in nals {
        ap.extend_from_slice(&(nal.len() as u16).to_be_bytes());
        ap.extend_from_slice(nal);
    }
    ap
}

fn fragments(nal: &[u8], pieces: usize) -> Vec<Vec<u8>> {
    let body = &nal[2..];
    let size = body.len().div_ceil(pieces);
    let chunks: Vec<&[u8]> = body.chunks(size).collect();
    let last = chunks.len() - 1;
    chunks
        .iter()
        .enumerate()
        .map(|(i, chunk)| {
            let mut fu = vec![(NAL_FU << 1) | (nal[0] & 0x81), nal[1]];
            fu.push(u8::from(i == 0) << 7 | u8::from(i == last) << 6 | nal_type(nal[0]));
            fu.extend_from_slice(chunk);
            fu
        })
        .collect()
}

/// A display out of view has its packets passed over, for as long as it is,
/// and is asked for an IDR as it comes back: on a still screen the next
/// packet is that IDR's first, and the whole of it has to be taken.
#[test]
fn a_stream_passed_over_takes_the_idr_that_starts_at_the_next_packet() {
    let mut d = Depacketizer::default();
    assert_eq!(
        d.push(&header(10, 0, false), &aggregation(&[VPS, SPS])),
        Depacketized::Pending
    );
    assert!(matches!(
        d.push(&header(11, 0, true), IDR),
        Depacketized::Unit(_)
    ));
    // 40,000 packets out of view, which a sequence number left where it was
    // would read as behind.
    let on = 11u16.wrapping_add(40_000);
    for passed in 1..=40_000u16 {
        d.skip(&header(11u16.wrapping_add(passed), 400, passed == 40_000));
    }
    assert_eq!(
        d.push(&header(on + 1, 800, false), &aggregation(&[VPS, SPS])),
        Depacketized::Pending
    );
    assert_eq!(
        d.push(&header(on + 2, 800, true), IDR),
        Depacketized::Unit(vec![VPS.to_vec(), SPS.to_vec(), IDR.to_vec()])
    );
}

/// Back in view in the middle of a picture: its tail is no start, though an
/// IDR's tail holds slices a decoder could be handed.
#[test]
fn a_stream_passed_over_mid_picture_starts_at_the_next_whole_one() {
    let mut d = Depacketizer::default();
    d.skip(&header(10, 0, false));
    assert_eq!(d.push(&header(11, 0, true), IDR), Depacketized::Lost);
    assert_eq!(d.push(&header(12, 400, true), TRAIL), Depacketized::Lost);
    assert!(!d.resumes_at_refresh(), "its pictures were given up");
    // The picture passed over never ended with a marked packet: the next
    // timestamp is a new picture all the same.
    d.skip(&header(13, 800, false));
    assert_eq!(
        d.push(&header(14, 1200, false), &aggregation(&[VPS, SPS])),
        Depacketized::Pending
    );
    assert!(matches!(
        d.push(&header(15, 1200, true), IDR),
        Depacketized::Unit(_)
    ));
}

/// Apple's first picture: the parameter sets aggregated, the IDR fragmented;
/// then a picture in one packet.
#[test]
fn access_units_come_out_of_aggregates_fragments_and_single_units() {
    let mut d = Depacketizer::default();
    assert_eq!(
        d.push(&header(10, 0, false), &aggregation(&[VPS, SPS])),
        Depacketized::Pending
    );
    let pieces = fragments(IDR, 3);
    assert_eq!(
        d.push(&header(11, 0, false), &pieces[0]),
        Depacketized::Pending
    );
    assert_eq!(
        d.push(&header(12, 0, false), &pieces[1]),
        Depacketized::Pending
    );
    assert_eq!(
        d.push(&header(13, 0, true), &pieces[2]),
        Depacketized::Unit(vec![VPS.to_vec(), SPS.to_vec(), IDR.to_vec()])
    );
    assert_eq!(
        d.push(&header(14, 400, true), TRAIL),
        Depacketized::Unit(vec![TRAIL.to_vec()])
    );
}

/// Nothing is decodable until a random-access picture, and a gap drops
/// everything up to the next one — asking for it on the way.
#[test]
fn a_lost_packet_drops_pictures_until_the_next_idr() {
    let mut d = Depacketizer::default();
    assert_eq!(
        d.push(&header(1, 0, true), TRAIL),
        Depacketized::Lost,
        "joined mid-stream"
    );
    assert_eq!(
        d.push(&header(2, 400, true), IDR),
        Depacketized::Unit(vec![IDR.to_vec()])
    );
    assert_eq!(
        d.push(&header(3, 800, true), TRAIL),
        Depacketized::Unit(vec![TRAIL.to_vec()])
    );
    assert_eq!(
        d.push(&header(5, 1200, true), TRAIL),
        Depacketized::Lost,
        "4 never came"
    );
    assert_eq!(d.push(&header(6, 1600, true), TRAIL), Depacketized::Lost);
    assert_eq!(
        d.push(&header(6, 1600, true), TRAIL),
        Depacketized::Pending,
        "a duplicate"
    );
    assert_eq!(
        d.push(&header(7, 2000, true), IDR),
        Depacketized::Unit(vec![IDR.to_vec()])
    );

    // A fragment lost in the middle of a picture takes the picture with it.
    let pieces = fragments(IDR, 3);
    assert_eq!(
        d.push(&header(8, 2400, false), &pieces[0]),
        Depacketized::Pending
    );
    assert_eq!(
        d.push(&header(10, 2400, true), &pieces[2]),
        Depacketized::Lost
    );
}

#[test]
fn a_new_stream_starts_its_own_picture_count() {
    let mut d = Depacketizer::default();
    assert_eq!(
        d.push(&header(100, 0, true), IDR),
        Depacketized::Unit(vec![IDR.to_vec()])
    );
    let next = RtpHeader {
        ssrc: 10,
        ..header(5000, 0, true)
    };
    assert_eq!(
        d.push(&next, IDR),
        Depacketized::Unit(vec![IDR.to_vec()]),
        "not a gap"
    );
}

/// A payload with the decoding order number a stream in strips carries: after
/// the payload header, and in a fragment after its fragment header.
fn numbered(don: u16, payload: &[u8]) -> Vec<u8> {
    let at = if nal_type(payload[0]) == NAL_FU { 3 } else { 2 };
    [&payload[..at], &don.to_be_bytes()[..], &payload[at..]].concat()
}

fn strip(strip: u32, sequence: u16, timestamp: u32, marker: bool) -> RtpHeader {
    RtpHeader {
        ssrc: 9 + strip,
        ..header(sequence, timestamp, marker)
    }
}

/// A keyframe as the Mac sends one in strips, the first strip's parameter
/// sets aggregated under the one number and its IDR in fragments that each
/// carry it; then the strips that changed, each under its own SSRC and
/// sequence numbers, in the one decoding order.
#[test]
fn strips_come_out_in_their_one_decoding_order() {
    let mut s = Strips::default();
    assert_eq!(
        s.push(
            &strip(0, 10, 0, false),
            &numbered(7, &aggregation(&[VPS, SPS]))
        ),
        (0, Depacketized::Pending)
    );
    let pieces = fragments(IDR, 3);
    assert_eq!(
        s.push(&strip(0, 11, 0, false), &numbered(7, &pieces[0])),
        (0, Depacketized::Pending)
    );
    assert_eq!(
        s.push(&strip(0, 12, 0, false), &numbered(7, &pieces[1])),
        (0, Depacketized::Pending)
    );
    assert_eq!(
        s.push(&strip(0, 13, 0, true), &numbered(7, &pieces[2])),
        (
            0,
            Depacketized::Unit(vec![VPS.to_vec(), SPS.to_vec(), IDR.to_vec()])
        )
    );
    let trail = Depacketized::Unit(vec![TRAIL.to_vec()]);
    assert_eq!(
        s.push(&strip(1, 500, 0, true), &numbered(8, TRAIL)),
        (1, trail)
    );
    let trail = || Depacketized::Unit(vec![TRAIL.to_vec()]);
    // A frame carries the strips that changed.
    assert_eq!(
        s.push(&strip(3, 900, 0, true), &numbered(9, TRAIL)),
        (3, trail())
    );
    assert_eq!(
        s.push(&strip(0, 14, 400, true), &numbered(10, TRAIL)),
        (0, trail())
    );
    assert_eq!(s.stream(12), 9, "the display's SSRC is its first strip's");
}

/// The Mac files a picture of one tile under its timestamp, and a strip's,
/// whose frame's pictures share one, under its decoding order number.
#[test]
fn a_picture_is_acknowledged_by_what_the_mac_filed_it_under() {
    let mut whole = Assembly::new(Codec::Hevc, false);
    assert!(matches!(
        whole.push(&header(1, 400, true), IDR).1,
        Depacketized::Unit(_)
    ));
    assert_eq!(whole.acknowledgement(400), 400);

    let mut strips = Assembly::new(Codec::Hevc, true);
    assert!(matches!(
        strips.push(&strip(0, 1, 800, true), &numbered(7, IDR)).1,
        Depacketized::Unit(_)
    ));
    assert_eq!(strips.acknowledgement(800), 7);
    assert!(matches!(
        strips.push(&strip(1, 1, 800, true), &numbered(8, TRAIL)).1,
        Depacketized::Unit(_)
    ));
    assert_eq!(
        strips.acknowledgement(800),
        8,
        "the frame's second strip, under the same timestamp"
    );
}

/// A picture missing from the decoding order is one every strip may predict
/// from, as is a packet lost to one strip: nothing is decodable until the
/// first strip's next IDR.
#[test]
fn a_picture_missing_from_the_order_drops_strips_until_the_first_strips_idr() {
    let mut s = Strips::default();
    let trail = || Depacketized::Unit(vec![TRAIL.to_vec()]);
    let idr = || Depacketized::Unit(vec![IDR.to_vec()]);
    // Joined mid-stream, at a strip taken for the first until an earlier one comes.
    assert_eq!(
        s.push(&strip(1, 1, 0, true), &numbered(3, TRAIL)),
        (0, Depacketized::Lost)
    );
    assert_eq!(
        s.push(&strip(0, 1, 400, true), &numbered(4, IDR)),
        (0, idr())
    );
    assert_eq!(
        s.push(&strip(1, 2, 400, true), &numbered(5, TRAIL)),
        (1, trail())
    );
    assert_eq!(
        s.push(&strip(2, 1, 800, true), &numbered(7, TRAIL)),
        (2, Depacketized::Lost),
        "6 never came"
    );
    assert_eq!(
        s.push(&strip(0, 2, 1200, true), &numbered(8, TRAIL)),
        (0, Depacketized::Lost)
    );
    assert_eq!(
        s.push(&strip(2, 2, 1200, true), &numbered(9, IDR)),
        (2, Depacketized::Lost),
        "not the first strip's"
    );
    assert_eq!(
        s.push(&strip(0, 3, 1600, true), &numbered(10, IDR)),
        (0, idr())
    );
    assert_eq!(
        s.push(&strip(3, 1, 1600, true), &numbered(11, TRAIL)),
        (3, trail())
    );

    // A strip's own sequence numbers show a packet lost before the order does.
    let pieces = fragments(TRAIL, 2);
    assert_eq!(
        s.push(&strip(3, 3, 2000, true), &numbered(12, &pieces[1])),
        (3, Depacketized::Lost)
    );
    assert_eq!(
        s.push(&strip(0, 4, 2400, true), &numbered(13, TRAIL)),
        (0, Depacketized::Lost)
    );
    assert_eq!(
        s.push(&strip(0, 5, 2800, true), &numbered(14, IDR)),
        (0, idr())
    );

    // The keyframe is whole once every other strip's picture of it has come.
    assert!(!s.whole(), "three strips of the keyframe are still to come");
    for (other, sequence) in [(1, 3), (2, 3), (3, 4)] {
        assert!(!s.whole());
        let at = 14 + other as u16;
        assert_eq!(
            s.push(&strip(other, sequence, 2800, true), &numbered(at, TRAIL))
                .1,
            trail()
        );
    }
    assert!(s.whole());
    assert_eq!(
        s.push(&strip(0, 6, 3200, true), &numbered(18, TRAIL)),
        (0, trail())
    );
    assert!(s.whole());
    s.resync();
    assert!(!s.whole());

    // A new stream, after an offer, is another display's worth of SSRCs.
    let next = RtpHeader {
        ssrc: 5000,
        ..header(77, 0, true)
    };
    assert_eq!(s.push(&next, &numbered(0, IDR)), (0, idr()));
    assert_eq!(s.stream(5003), 5000);
}

/// After lost packets the pictures handed on are still there to predict
/// from, so the stream goes on at the Mac's refresh picture; after a resync
/// they are not, and only a random-access picture will do.
#[test]
fn a_stream_goes_on_from_a_refresh_picture_after_a_loss_but_not_after_a_resync() {
    let refresh = |sequence, timestamp| RtpHeader {
        refresh: true,
        ..header(sequence, timestamp, true)
    };
    let mut d = Depacketizer::default();
    assert_eq!(
        d.push(&header(10, 0, false), &aggregation(&[VPS, SPS])),
        Depacketized::Pending
    );
    assert!(matches!(
        d.push(&header(11, 0, true), IDR),
        Depacketized::Unit(_)
    ));
    // 12 is lost: 13 predicts from it, and the refresh picture does not.
    assert_eq!(d.push(&header(13, 800, true), TRAIL), Depacketized::Lost);
    assert!(d.resumes_at_refresh());
    assert_eq!(d.push(&header(14, 1200, true), TRAIL), Depacketized::Lost);
    assert_eq!(
        d.push(&refresh(15, 1600), TRAIL),
        Depacketized::Unit(vec![TRAIL.to_vec()])
    );
    assert!(!d.resumes_at_refresh());
    assert_eq!(
        d.push(&header(16, 2000, true), TRAIL),
        Depacketized::Unit(vec![TRAIL.to_vec()])
    );
    // A refresh picture that lost a packet of its own is no start.
    assert_eq!(
        d.push(
            &RtpHeader {
                marker: false,
                ..refresh(18, 2400)
            },
            TRAIL
        ),
        Depacketized::Lost
    );
    assert_eq!(d.push(&header(20, 2400, true), TRAIL), Depacketized::Lost);
    assert!(d.resumes_at_refresh());
    // Whoever was shown the stream gave pictures up: a refresh predicts from
    // one of them.
    d.resync();
    assert!(!d.resumes_at_refresh());
    assert_eq!(d.push(&refresh(21, 2800), TRAIL), Depacketized::Lost);
    assert_eq!(
        d.push(&header(22, 3200, false), &aggregation(&[VPS, SPS])),
        Depacketized::Pending
    );
    assert!(matches!(
        d.push(&header(23, 3200, true), IDR),
        Depacketized::Unit(_)
    ));
}

/// The 64×48 4:4:4 fixture's access units, one per picture.
fn fixture_units() -> Vec<AccessUnit> {
    let stream = include_bytes!("../../../tests/fixtures/hevc-444-64x48.h265");
    let mut nals: Vec<Vec<u8>> = Vec::new();
    let mut rest = &stream[..];
    while let Some(at) = rest.windows(3).position(|w| w == [0, 0, 1]) {
        rest = &rest[at + 3..];
        let end = rest
            .windows(3)
            .position(|w| w == [0, 0, 1])
            .unwrap_or(rest.len());
        let mut nal = rest[..end].to_vec();
        while nal.last() == Some(&0) {
            nal.pop();
        }
        nals.push(nal);
    }
    // One access unit per picture: a VCL unit closes one.
    let mut units: Vec<AccessUnit> = vec![Vec::new()];
    for nal in nals {
        let vcl = nal_type(nal[0]) < 32;
        units.last_mut().unwrap().push(nal);
        if vcl {
            units.push(Vec::new());
        }
    }
    units.retain(|unit| !unit.is_empty());
    units
}

/// The sequence parameter set macwork's stream opened with: 1600×1000, 4:4:4.
const MACWORK_SPS: &str = "420101040800000300be080000030000969000641007e3e2710087722904173f89f85fd0d\
        fa87fd5047eaa09fd55057eaaa0bfd555067eaaaa0dfd5555077eaaaaa0ffd55555021faaaaaa94dc30340402";

/// The configuration string is read from the stream's own parameter sets, as a
/// passed stream's announcement needs: the string WebCodecs decoded macwork's
/// capture with in Chrome and Safari, and the picture's size.
#[test]
fn a_sequence_parameter_set_names_its_configuration_and_size() {
    let sps: Vec<u8> = (0..MACWORK_SPS.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&MACWORK_SPS[i..i + 2], 16).unwrap())
        .collect();
    assert_eq!(
        parse_sps(&sps),
        Some(StreamParams {
            size: (1600, 1000),
            decode: "hev1.4.10.L150.BE.8".to_owned()
        })
    );
    assert_eq!(parse_sps(&sps[..12]), None, "a truncated one says nothing");
}

/// Each unit goes to the browser as Annex B behind the configuration its
/// parameter sets give, the first one a keyframe that carries them.
#[test]
fn access_units_pass_as_annex_b_described_by_their_parameter_sets() {
    let units = fixture_units();
    let mut passer = Passer::default();
    let passed: Vec<PassedUnit> = units
        .iter()
        .map(|unit| passer.pass(unit).unwrap())
        .collect();
    assert_eq!(passed.len(), 3);
    assert!(passed[0].keyframe, "the stream opens on an IDR");
    assert!(!passed[1].keyframe && !passed[2].keyframe);
    for (unit, passed) in units.iter().zip(&passed) {
        assert_eq!(passed.size, (64, 48));
        assert_eq!(passed.decode, "hev1.4.10.L30.9E.8");
        let annex_b: Vec<u8> = unit
            .iter()
            .flat_map(|nal| [&[0, 0, 0, 1][..], nal].concat())
            .collect();
        assert_eq!(passed.data, annex_b);
    }
    // A unit before any parameter set has nothing to be configured by.
    assert_eq!(Passer::default().pass(&units[1]), None);
}

/// A strip is passed under its display's size, with its number and whether
/// it is the first sent of its frame, which the strips of one timestamp are.
#[test]
fn a_strip_passes_as_its_displays_with_its_number_and_where_its_frame_begins() {
    use crate::protocol::Strip;
    let units = fixture_units();
    let display = (64, 180);
    let mut passer = Passer::default();
    let first = passer.pass_strip(&units[0], 0, 900, display).unwrap();
    assert_eq!(
        (first.size, first.strip, first.begins, first.keyframe),
        (
            display,
            Some(Strip {
                index: 0,
                ends: false
            }),
            true,
            true
        )
    );
    assert_eq!(first.data, passer.pass(&units[0]).unwrap().data);
    let same = passer.pass_strip(&units[1], 2, 900, display).unwrap();
    assert_eq!(
        (same.strip, same.begins, same.keyframe),
        (
            Some(Strip {
                index: 2,
                ends: false
            }),
            false,
            false
        )
    );
    let next = passer.pass_strip(&units[2], 2, 3900, display).unwrap();
    assert_eq!(
        (next.strip, next.begins),
        (
            Some(Strip {
                index: 2,
                ends: false
            }),
            true
        )
    );
    // A 48-row picture is no strip of a display of 400 rows.
    assert_eq!(passer.pass_strip(&units[1], 1, 6900, (64, 400)), None);
}

/// The unit a Mac on macOS 26.6 sent ahead of each keyframe strip of
/// a 1600×1000 display's H.264: type 18, four bytes, then an `avc1` sample
/// description. And the sequence parameter set of the same display in one
/// tile.
const H264_DESCRIPTION_UNIT: &str = "92e6c0a30000009761766331000000000000ffff0000000000000000000002000000020006400100004800000048000000000000000105482e32363400000000000000000000000000000000000000000000000000000018ffff0000002b6176634301640020ffe1001027640020ac1314340640869b8606808101000428ee3cb0fdf8f80000000012636f6c726e636c63000c000d000100000000";
const H264_STRIP_SPS: &str = "27640020ac1314340640869b86068081";
const H264_WHOLE_SPS: &str = "27640028ac1314601901ffe59b86068081";
const H264_PPS: &str = "28ee3cb0";

/// The strip's sequence parameter set as the gateway writes it out.
fn h264_strip_sps() -> Vec<u8> {
    h264_in_decoding_order(&unhex(H264_STRIP_SPS)).unwrap()
}

/// An IDR slice and one of a picture that is none, as far as their headers.
const H264_IDR_SLICE: &[u8] = &[0x25, 0xb8, 0x00, 0x40, 0x00, 0x89, 0xff, 0x7c];
const H264_SLICE: &[u8] = &[0x21, 0xe0, 0x08, 0x00, 0x45, 0x90, 0x92];

/// The Mac's H.264 names its parameter sets in a sample description, and they
/// say a strip's size or the display's, and the configuration string.
#[test]
fn the_macs_h264_describes_itself_in_a_sample_description() {
    let (sps, pps) = (h264_strip_sps(), unhex(H264_PPS));
    assert_eq!(
        h264_parameter_sets(&unhex(H264_DESCRIPTION_UNIT)),
        Some(vec![sps.clone(), pps])
    );
    assert_eq!(
        h264_parameter_sets(&unhex(H264_DESCRIPTION_UNIT)[..120]),
        None,
        "cut short"
    );
    assert_eq!(h264_parameter_sets(b"\x92\xe6\xc0\xa3 no record"), None);
    assert_eq!(
        parse_h264_sps(&sps),
        Some(StreamParams {
            size: (1600, 256),
            decode: "avc1.640020".to_owned()
        }),
        "a quarter of 1000 rows, rounded up to 16"
    );
    assert_eq!(
        parse_h264_sps(&unhex(H264_WHOLE_SPS)),
        Some(StreamParams {
            size: (1600, 1000),
            decode: "avc1.640028".to_owned()
        }),
        "cropped from 1008 rows"
    );
    assert_eq!(parse_h264_sps(&sps[..6]), None);
    assert_eq!(
        parse_h264_sps(&unhex(H264_STRIP_SPS)).map(|params| params.size),
        Some((1600, 256)),
        "as the Mac sent it"
    );
}

/// The Mac's set says nothing of reordering, which leaves a decoder free to
/// hold pictures back, so it is written out with the restriction that says
/// there is none: the same set as far as that flag, then the restriction.
#[test]
fn the_h264_sequence_parameter_set_says_pictures_come_in_decoding_order() {
    let sent = unhex(H264_STRIP_SPS);
    let written = h264_in_decoding_order(&sent).unwrap();
    assert_eq!(written, unhex("27640020ac1314340640869b860680836822118d80"));
    // Everything up to the flag is the Mac's: the last byte it shares holds it.
    assert_eq!(written[..sent.len() - 1], sent[..sent.len() - 1]);
    // Its restriction: no picture reordered, and a buffer of the twelve
    // reference frames the set allows.
    let data = rbsp(&written[1..]);
    let mut r = Bits {
        data: &data,
        at: 24,
    };
    assert_eq!(
        h264_sequence(100, &mut r).map(|sequence| (sequence.size, sequence.max_num_ref_frames)),
        Some(((1600, 256), 12))
    );
    r.skip(1 + 1 + 1 + 1 + 4 + 1 + 24 + 1 + 1 + 1 + 1 + 1)
        .unwrap();
    assert_eq!(r.bit(), Some(1), "bitstream_restriction_flag");
    r.skip(1).unwrap();
    assert_eq!([(); 6].map(|()| r.ue().unwrap()), [2, 1, 16, 16, 0, 12]);
    // One that says so already is left as it is, and so is one cut short.
    assert_eq!(h264_in_decoding_order(&written), None);
    assert_eq!(h264_in_decoding_order(&sent[..9]), None);
    assert_eq!(
        h264_in_decoding_order(&unhex(H264_WHOLE_SPS))
            .and_then(|sps| parse_h264_sps(&sps))
            .map(|params| params.size),
        Some((1600, 1000))
    );
}

/// The H.264 in one tile: the description, the IDR in fragments without a
/// number, and pictures a packet each. A lost packet is made good by an IDR
/// alone, since no picture of it was acknowledged for a refresh to predict from.
#[test]
fn h264_sent_whole_goes_on_from_an_idr_alone() {
    let (sent, pps) = (unhex(H264_WHOLE_SPS), unhex(H264_PPS));
    let description = [
        &unhex(H264_DESCRIPTION_UNIT)[..4],
        b"avcC\x01\x64\x00\x28\xff\xe1\x00\x11",
        &sent,
        b"\x01\x00\x04",
        &pps,
    ]
    .concat();
    let sps = h264_in_decoding_order(&sent).unwrap();
    let fragments = |nal: &[u8]| {
        let (first, second) = nal[1..].split_at(nal.len() / 2);
        let kind = nal[0] & 0x1f;
        [
            [&[(nal[0] & 0xe0) | H264_FU_A, 0x80 | kind][..], first].concat(),
            [&[(nal[0] & 0xe0) | H264_FU_A, 0x40 | kind][..], second].concat(),
        ]
    };
    let mut d = Depacketizer::new(Codec::H264);
    let idr = fragments(H264_IDR_SLICE);
    assert_eq!(
        d.push(&header(1, 0, false), &description),
        Depacketized::Pending
    );
    assert_eq!(d.push(&header(2, 0, false), &idr[0]), Depacketized::Pending);
    assert_eq!(
        d.push(&header(3, 0, true), &idr[1]),
        Depacketized::Unit(vec![sps, pps, H264_IDR_SLICE.to_vec()])
    );
    assert_eq!(
        d.push(&header(4, 400, true), H264_SLICE),
        Depacketized::Unit(vec![H264_SLICE.to_vec()])
    );
    // Sequence 5 never came.
    assert_eq!(
        d.push(&header(6, 1200, true), H264_SLICE),
        Depacketized::Lost
    );
    assert!(!d.resumes_at_refresh(), "an IDR is asked for");
    let refresh = RtpHeader {
        refresh: true,
        ..header(7, 1600, true)
    };
    assert_eq!(d.push(&refresh, H264_SLICE), Depacketized::Lost);
    assert_eq!(
        d.push(&header(8, 2000, false), &idr[0]),
        Depacketized::Pending
    );
    assert_eq!(
        d.push(&header(9, 2000, true), &idr[1]),
        Depacketized::Unit(vec![H264_IDR_SLICE.to_vec()])
    );
}

/// One tile of a 1281×801 display, as the Mac sent it: coded 1280×800, and
/// passed as that display's whole picture.
#[test]
fn a_whole_h264_picture_of_an_odd_display_passes_as_its_displays() {
    let sps = unhex("27640020ac13145014419f89899b860680817c");
    let unit = vec![sps, unhex(H264_PPS), H264_IDR_SLICE.to_vec()];
    let mut passer = Passer::new(Codec::H264);
    assert_eq!(passer.pass(&unit).unwrap().size, (1280, 800));
    let whole = passer.pass_whole(&unit, Some((1281, 801))).unwrap();
    assert_eq!((whole.size, whole.strip), ((1281, 801), None));
    assert_eq!(
        passer.pass_whole(&unit, Some((1280, 800))).unwrap().size,
        (1280, 800)
    );
    assert_eq!(
        passer.pass_whole(&unit, Some((1600, 1000))).unwrap().size,
        (1280, 800),
        "another display's"
    );
    assert_eq!(passer.pass_whole(&unit, None).unwrap().size, (1280, 800));
}
