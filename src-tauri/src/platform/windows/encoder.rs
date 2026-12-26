use super::{failed, PlatformError};
use ::windows::{
    core::{Result as WinResult, HSTRING},
    Win32::{Media::MediaFoundation::*, System::Com::*},
};
use image::RgbaImage;
use yuv::{BufferStoreMut, YuvBiPlanarImageMut, YuvConversionMode, YuvRange, YuvStandardMatrix};

pub const RATE: u32 = 48_000;
pub const TICKS: i64 = 10_000_000; // Media Foundation timestamps are in 100 ns units.

struct Runtime;

impl Runtime {
    fn start() -> WinResult<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_FULL) {
                CoUninitialize();
                return Err(e);
            }
        }
        Ok(Self)
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

pub struct Encoder {
    writer: IMFSinkWriter,
    video: Option<u32>,
    audio: Option<u32>,
    nv12: Vec<u8>,
    _runtime: Runtime,
}

fn video_type(w: u32, h: u32, fps: u32, encoded: bool) -> WinResult<IMFMediaType> {
    unsafe {
        let ty = MFCreateMediaType()?;
        ty.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        ty.SetUINT64(&MF_MT_FRAME_SIZE, (w as u64) << 32 | h as u64)?;
        ty.SetUINT64(&MF_MT_FRAME_RATE, (fps as u64) << 32 | 1)?;
        ty.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, 1 << 32 | 1)?;
        ty.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        if encoded {
            ty.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
            ty.SetUINT32(&MF_MT_AVG_BITRATE, (w * h * 5).clamp(1_000_000, 40_000_000))?;
        } else {
            ty.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
            ty.SetUINT32(&MF_MT_DEFAULT_STRIDE, w)?;
        }
        Ok(ty)
    }
}

fn audio_type(encoded: bool) -> WinResult<IMFMediaType> {
    unsafe {
        let ty = MFCreateMediaType()?;
        ty.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        ty.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, RATE)?;
        ty.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
        ty.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
        if encoded {
            ty.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_AAC)?;
            ty.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 16_000)?;
        } else {
            ty.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)?;
            ty.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 4)?;
            ty.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, RATE * 4)?;
        }
        Ok(ty)
    }
}

impl Encoder {
    pub fn new(path: &str, video: Option<(u32, u32, u32)>, audio: bool) -> WinResult<Self> {
        let runtime = Runtime::start()?;
        unsafe {
            let mut attrs = None;
            MFCreateAttributes(&mut attrs, 2)?;
            let attrs = attrs.unwrap();
            attrs.SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4)?;
            attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
            let writer = MFCreateSinkWriterFromURL(&HSTRING::from(path), None, &attrs)?;
            let mut encoder = Self {
                writer,
                audio: None,
                video: None,
                nv12: Vec::new(),
                _runtime: runtime,
            };
            if let Some((w, h, fps)) = video {
                let id = encoder.writer.AddStream(&video_type(w, h, fps, true)?)?;
                encoder
                    .writer
                    .SetInputMediaType(id, &video_type(w, h, fps, false)?, None)?;
                encoder.video = Some(id);
                encoder.nv12.resize(w as usize * h as usize * 3 / 2, 0);
            }
            if audio {
                let id = encoder.writer.AddStream(&audio_type(true)?)?;
                encoder
                    .writer
                    .SetInputMediaType(id, &audio_type(false)?, None)?;
                encoder.audio = Some(id);
            }
            encoder.writer.BeginWriting()?;
            Ok(encoder)
        }
    }

    fn write(&self, stream: u32, bytes: &[u8], time: i64, duration: i64) -> WinResult<()> {
        unsafe {
            let buffer = MFCreateMemoryBuffer(bytes.len() as u32)?;
            let mut ptr = std::ptr::null_mut();
            buffer.Lock(&mut ptr, None, None)?;
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
            buffer.Unlock()?;
            buffer.SetCurrentLength(bytes.len() as u32)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(time)?;
            sample.SetSampleDuration(duration)?;
            self.writer.WriteSample(stream, &sample)
        }
    }

    pub fn frame(
        &mut self,
        frame: &RgbaImage,
        time: i64,
        duration: i64,
    ) -> Result<(), PlatformError> {
        let (width, height) = frame.dimensions();
        let (y, uv) = self.nv12.split_at_mut(width as usize * height as usize);
        let mut planes = YuvBiPlanarImageMut {
            y_plane: BufferStoreMut::Borrowed(y),
            y_stride: width,
            uv_plane: BufferStoreMut::Borrowed(uv),
            uv_stride: width,
            width,
            height,
        };
        yuv::rgba_to_yuv_nv12(
            &mut planes,
            frame,
            width * 4,
            YuvRange::Limited,
            YuvStandardMatrix::Bt709,
            YuvConversionMode::Balanced,
        )
        .map_err(failed)?;
        self.write(self.video.unwrap(), &self.nv12, time, duration)
            .map_err(failed)
    }

    pub fn audio(&self, pcm: &[u8], start: u64) -> Result<(), PlatformError> {
        let ticks = |n: u64| (n * TICKS as u64 / RATE as u64) as i64;
        self.write(
            self.audio.unwrap(),
            pcm,
            ticks(start),
            ticks(start + pcm.len() as u64 / 4) - ticks(start),
        )
        .map_err(failed)
    }

    pub fn finish(self) -> Result<(), PlatformError> {
        unsafe { self.writer.Finalize().map_err(failed) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_h264_and_aac_containers_from_synthetic_samples() {
        let dir = tempfile::tempdir().unwrap();
        for (name, video, audio) in [
            ("静音.mp4", true, false),
            ("录屏.mp4", true, true),
            ("录音.m4a", false, true),
        ] {
            let path = dir.path().join(name);
            let mut encoder = Encoder::new(
                path.to_str().unwrap(),
                video.then_some((322, 242, 30)),
                audio,
            )
            .unwrap();
            for i in 0..15 {
                if video {
                    let frame =
                        RgbaImage::from_pixel(322, 242, image::Rgba([i as u8 * 10, 80, 40, 255]));
                    encoder.frame(&frame, i * TICKS / 30, TICKS / 30).unwrap();
                }
                if audio {
                    encoder.audio(&[0; 6400], i as u64 * 1600).unwrap();
                }
            }
            encoder.finish().unwrap();
            let _runtime = Runtime::start().unwrap();
            unsafe {
                let reader =
                    MFCreateSourceReaderFromURL(&HSTRING::from(path.as_os_str()), None).unwrap();
                for (stream, expected, subtype) in [
                    (
                        MF_SOURCE_READER_FIRST_VIDEO_STREAM,
                        video,
                        MFVideoFormat_H264,
                    ),
                    (
                        MF_SOURCE_READER_FIRST_AUDIO_STREAM,
                        audio,
                        MFAudioFormat_AAC,
                    ),
                ] {
                    let id = stream.0 as u32;
                    let ty = reader.GetCurrentMediaType(id);
                    assert_eq!(ty.is_ok(), expected, "{name} stream {id}");
                    if !expected {
                        continue;
                    }
                    let ty = ty.unwrap();
                    assert_eq!(ty.GetGUID(&MF_MT_SUBTYPE).unwrap(), subtype);
                    if subtype == MFVideoFormat_H264 {
                        assert_eq!(
                            ty.GetUINT64(&MF_MT_FRAME_SIZE).unwrap(),
                            (322u64 << 32) | 242
                        );
                    }
                    let mut sample = None;
                    let mut flags = 0;
                    // Synchronous reads require flags, and a stream tick may precede the first packet.
                    for _ in 0..8 {
                        reader
                            .ReadSample(id, 0, None, Some(&mut flags), None, Some(&mut sample))
                            .unwrap();
                        if sample.is_some() || flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                            break;
                        }
                    }
                    assert!(
                        sample
                            .expect("no encoded samples")
                            .GetTotalLength()
                            .unwrap()
                            > 0
                    );
                }
            }
        }
    }
}
