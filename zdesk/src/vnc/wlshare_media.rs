//! Server messages on wlshare's audio, camera and microphone extensions.
//! The read loop checks which extensions the session requested and consumes
//! the message type. Each handler then reads exactly one body.

use anyhow::Context as _;
use log::{info, warn};
use tokio::io::{AsyncRead, AsyncReadExt as _};
use wlshare_proto::audio::{self, AudioParseError, ServerAudio};
use wlshare_proto::camera::{self, ServerCamera};
use wlshare_proto::microphone::{self, ServerMicrophone};

use crate::audio::AudioBridge;
use crate::camera::CameraSignal;
use crate::mic::MicSignal;
use crate::{vnc_audio, vnc_camera, vnc_mic};

use super::{SharedUplink, discard, send_camera_decided, send_microphone_decided};

/// The announcement belongs to a framebuffer update. Begin and End delimit
/// the stream on the connection, independent of the update boundaries.
pub(super) struct AudioStream<'a> {
    bridge: Option<&'a AudioBridge>,
    streaming: bool,
}

impl<'a> AudioStream<'a> {
    pub(super) fn new(bridge: Option<&'a AudioBridge>) -> Self {
        Self {
            bridge,
            streaming: false,
        }
    }

    pub(super) async fn read_switch<R: AsyncRead + Unpin>(
        &mut self,
        reader: &mut R,
    ) -> anyhow::Result<()> {
        let mut msg = [audio::MSG_QEMU; audio::AUDIO_SWITCH_LEN];
        reader.read_exact(&mut msg[1..]).await?;
        // A submessage this client cannot measure is fatal rather than
        // skipped: the QEMU submessages share no length field, so one it
        // does not know leaves the stream at an offset nothing recovers
        // from.
        let (operation, _) = audio::parse_server(&msg)
            .context("wlshare's audio message")?
            .expect("read whole");
        match operation {
            ServerAudio::Begin => {
                info!("vnc: the server started the desktop's audio stream");
                self.streaming = true;
                if let Some(bridge) = self.bridge {
                    bridge.publish_format(vnc_audio::SOURCE_FORMAT);
                }
            }
            ServerAudio::End => {
                info!("vnc: the server stopped the desktop's audio stream");
                self.streaming = false;
                if let Some(bridge) = self.bridge {
                    bridge.clear_format();
                }
            }
        }
        Ok(())
    }

    /// Preserve the server's Opus packet or FLAC frame. A rejected length
    /// still has to be consumed to find the next message.
    pub(super) async fn read_frame<R: AsyncRead + Unpin>(
        &self,
        reader: &mut R,
    ) -> anyhow::Result<()> {
        let mut header = [audio::MSG_AUDIO_FRAME; audio::AUDIO_FRAME_HEADER_LEN];
        reader.read_exact(&mut header[1..]).await?;
        match audio::frame_len(&header) {
            Err(AudioParseError::FrameTooLong(length)) => {
                discard(reader, length as u64).await?;
                warn!(
                    "vnc: dropped a {length}-byte audio frame, over the {} byte limit",
                    audio::MAX_AUDIO_FRAME
                );
            }
            Err(e) => return Err(e.into()),
            Ok(length) => {
                let mut frame = vec![0u8; length];
                reader.read_exact(&mut frame).await?;
                if !self.streaming {
                    warn!("vnc: dropped an audio frame sent outside a stream");
                // A packet's length is a `u16` on the audio socket
                // ([`crate::protocol::audio`]), sixteen times a frame of
                // this format at its largest.
                } else if frame.is_empty() || frame.len() > usize::from(u16::MAX) {
                    warn!("vnc: dropped a {length}-byte audio frame, which is not one to pass");
                } else if let Some(bridge) = self.bridge {
                    bridge.unit(frame);
                }
            }
        }
        Ok(())
    }
}

pub(super) async fn read_camera<R: AsyncRead + Unpin>(
    reader: &mut R,
    uplink: &SharedUplink,
    link: &vnc_camera::Link,
) -> anyhow::Result<()> {
    // An operation this client does not know is fatal: the messages
    // share no length field, so one that cannot be measured leaves the
    // stream at an offset nothing recovers from.
    let mut msg = [camera::MSG_CAMERA; camera::CAMERA_FORMAT_LEN];
    reader
        .read_exact(&mut msg[1..camera::CAMERA_BARE_LEN])
        .await?;
    let len = camera::server_len(msg.first_chunk().expect("the header"))
        .context("wlshare's camera message")?;
    reader
        .read_exact(&mut msg[camera::CAMERA_BARE_LEN..len])
        .await?;
    let (signal, _) = camera::parse_server(&msg[..len])?.expect("read whole");
    match signal {
        ServerCamera::Available => {
            send_camera_decided(uplink, link, vnc_camera::Device::announce).await?;
        }
        ServerCamera::Start(format) => {
            info!(
                "vnc: an application on the desktop opened the camera ({}x{})",
                format.width, format.height
            );
            link.bridge
                .signal(CameraSignal::Start(vnc_camera::bridge_format(format)));
        }
        ServerCamera::Stop => {
            info!("vnc: the camera is no longer open on the desktop");
            link.bridge.signal(CameraSignal::Stop);
        }
        ServerCamera::Keyframe => link.bridge.signal(CameraSignal::Keyframe),
    }
    Ok(())
}

pub(super) async fn read_microphone<R: AsyncRead + Unpin>(
    reader: &mut R,
    uplink: &SharedUplink,
    link: &vnc_mic::Link,
) -> anyhow::Result<()> {
    // Measured as the camera's are, and fatal where it cannot be.
    let mut msg = [microphone::MSG_MICROPHONE; microphone::MICROPHONE_START_LEN];
    reader
        .read_exact(&mut msg[1..microphone::MICROPHONE_BARE_LEN])
        .await?;
    let len = microphone::server_len(msg.first_chunk().expect("the header"))
        .context("wlshare's microphone message")?;
    reader
        .read_exact(&mut msg[microphone::MICROPHONE_BARE_LEN..len])
        .await?;
    let (signal, _) = microphone::parse_server(&msg[..len])?.expect("read whole");
    match signal {
        ServerMicrophone::Available => {
            send_microphone_decided(uplink, link, |device| vnc_mic::Decision {
                message: device.announce(),
                closed: false,
            })
            .await?;
        }
        // Told to the bridge under the device's lock, for the reason
        // [`send_microphone_decided`] gives.
        ServerMicrophone::Start(format) => {
            let format = vnc_mic::bridge_format(format);
            let mut device = link.device.lock().unwrap();
            // The bridge sizes its resampler from the rate, so a format it
            // cannot produce is refused before anything opens.
            if let Err(e) = format.producible() {
                warn!(
                    "vnc: the desktop records the microphone in a format the gateway cannot produce: {e:#}"
                );
            } else if device.start() {
                info!(
                    "vnc: an application on the desktop is recording the microphone ({} ch, {} Hz)",
                    format.channels, format.sample_rate
                );
                link.bridge.signal(MicSignal::Open(format));
            }
        }
        ServerMicrophone::Stop => {
            let mut device = link.device.lock().unwrap();
            if device.stop() {
                info!("vnc: nothing on the desktop records the microphone any more");
                link.bridge.signal(MicSignal::Close);
            }
        }
    }
    Ok(())
}
