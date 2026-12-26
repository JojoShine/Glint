use super::{
    encoder::{Encoder, RATE},
    failed, PlatformError,
};
use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    SampleFormat, Stream,
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Default)]
struct Mix {
    frames: VecDeque<[f32; 2]>,
    written: u64,
    error: Option<String>,
}

fn samples(elapsed: Duration) -> u64 {
    (elapsed.as_secs_f64() * RATE as f64) as u64
}

impl Mix {
    // Loopback may stop delivering packets during silence. Keep gaps on the same
    // clock as the video rather than joining unrelated parts of the recording.
    fn add<T: cpal::Sample>(
        &mut self,
        data: &[T],
        channels: usize,
        rate: u32,
        now: u64,
        next: &mut u64,
    ) where
        f32: cpal::FromSample<T>,
    {
        let count = data.len() / channels;
        let len = (count as f64 * RATE as f64 / rate as f64).round() as usize;
        let start = now.saturating_sub(len as u64);
        if next.abs_diff(start) > RATE as u64 / 25 {
            *next = start;
        }
        *next = (*next).max(self.written);
        let offset = (*next - self.written) as usize;
        if offset + len > RATE as usize * 2 {
            self.error = Some("音频编码速度不足".into());
            return;
        }
        self.frames
            .resize(self.frames.len().max(offset + len), [0.; 2]);
        for i in 0..len {
            let pos = i as f64 * rate as f64 / RATE as f64;
            let index = pos as usize;
            for ch in 0..2 {
                let sample = |n: usize| {
                    data[n.min(count - 1) * channels + ch.min(channels - 1)].to_sample::<f32>()
                };
                let a = sample(index);
                self.frames[offset + i][ch] += a + (sample(index + 1) - a) * pos.fract() as f32;
            }
        }
        *next += len as u64;
    }

    fn drain(&mut self, end: u64) -> Vec<u8> {
        let mut pcm = Vec::with_capacity((end - self.written) as usize * 4);
        for _ in self.written..end {
            for v in self.frames.pop_front().unwrap_or_default() {
                pcm.extend_from_slice(&((v.clamp(-1., 1.) * 32767.) as i16).to_le_bytes());
            }
        }
        self.written = end;
        pcm
    }
}

pub struct Audio {
    streams: Vec<Stream>,
    mix: Arc<Mutex<Mix>>,
}

impl Audio {
    pub fn start(system: bool, mic: bool, clock: Instant) -> Result<Self, PlatformError> {
        let mut audio = Audio {
            streams: vec![],
            mix: Default::default(),
        };
        let host = cpal::default_host();
        if system {
            // WASAPI opens an input stream on the render device in loopback mode.
            if let Some(device) = host.default_output_device() {
                let cfg = device.default_output_config().map_err(failed)?;
                audio.open(device, cfg, clock)?;
            } else if !mic {
                return Err(failed("找不到系统音频输出设备，请关闭系统音频后重试"));
            }
        }
        if mic {
            let device = host
                .default_input_device()
                .ok_or_else(|| failed("未找到麦克风，请检查输入设备和麦克风隐私设置"))?;
            let cfg = device.default_input_config().map_err(failed)?;
            audio.open(device, cfg, clock).map_err(|e| {
                failed(format!(
                    "无法开启麦克风，请检查桌面应用的麦克风访问权限。{e}"
                ))
            })?;
        }
        Ok(audio)
    }

    fn open(
        &mut self,
        device: cpal::Device,
        cfg: cpal::SupportedStreamConfig,
        clock: Instant,
    ) -> Result<(), PlatformError> {
        let channels = cfg.channels() as usize;
        let rate = cfg.sample_rate().0;
        let mix = self.mix.clone();
        let errors = self.mix.clone();
        let mut next = 0;
        let stream = device
            .build_input_stream_raw(
                &cfg.config(),
                cfg.sample_format(),
                move |data, _| {
                    let now = samples(clock.elapsed());
                    let mut mix = mix.lock().unwrap();
                    macro_rules! push {
                        ($ty:ty) => {
                            mix.add(
                                data.as_slice::<$ty>().unwrap(),
                                channels,
                                rate,
                                now,
                                &mut next,
                            )
                        };
                    }
                    match data.sample_format() {
                        SampleFormat::F32 => push!(f32),
                        SampleFormat::I16 => push!(i16),
                        SampleFormat::I32 => push!(i32),
                        SampleFormat::U8 => push!(u8),
                        SampleFormat::I64 => push!(i64),
                        _ => mix.error = Some("不支持的音频采样格式".into()),
                    }
                },
                move |e| errors.lock().unwrap().error = Some(e.to_string()),
                None,
            )
            .map_err(failed)?;
        stream.play().map_err(failed)?;
        self.streams.push(stream);
        Ok(())
    }

    pub fn flush(&self, encoder: &Encoder, elapsed: Duration) -> Result<(), PlatformError> {
        if self.streams.is_empty() {
            return Ok(());
        }
        let mut mix = self.mix.lock().unwrap();
        if let Some(error) = mix.error.take() {
            return Err(failed(error));
        }
        let start = mix.written;
        let end = samples(elapsed);
        if end <= start {
            return Ok(());
        }
        let pcm = mix.drain(end);
        drop(mix);
        encoder.audio(&pcm, start)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixes_mono_and_stereo_resamples_and_keeps_silence() {
        let mut mix = Mix::default();
        mix.add(&[0.5f32; 240], 1, 24000, 480, &mut 0);
        mix.add(&[0.25f32; 960], 2, 48000, 480, &mut 0);
        let pcm = mix.drain(960);
        assert_eq!(pcm.len(), 3840);
        assert!(pcm[..1920]
            .as_chunks::<2>()
            .0
            .iter()
            .all(|s| i16::from_le_bytes(*s) == 24575));
        assert!(pcm[1920..].iter().all(|b| *b == 0));
    }
}
