//! Read HEVC and H.264 stream dimensions and decoder configuration. Rewrite
//! only the H.264 sequence metadata that announces decoding order.

use super::{H264_SPS, h264_nal_type};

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

/// The parameter sets a Mac's H.264 carries, each as the NAL unit a decoder
/// takes: it sends none as NAL units of their own, and at each keyframe a unit of
/// type 18 instead, four bytes and then an MP4 `avc1` sample description whose
/// `avcC` box holds them (ISO/IEC 14496-15 5.3.3.1). The sequence parameter set
/// is written out saying its pictures come in decoding order
/// ([`h264_in_decoding_order`]); the pictures are the Mac's, untouched.
pub(super) fn h264_parameter_sets(description: &[u8]) -> Option<Vec<Vec<u8>>> {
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
pub(super) fn h264_in_decoding_order(sps: &[u8]) -> Option<Vec<u8>> {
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
mod tests {
    use super::super::tests::{H264_STRIP_SPS, H264_WHOLE_SPS};
    use super::*;
    use crate::vnc_apple_media::tests::unhex;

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
}
